// What CeeSafe's worker binding asks of Edge.js: a worker's env, which is made, run and taken down on the worker's thread,
// and stopped and interrupted from others; the environment that a worker is given. And what the rest of Edge.js asks about
// workers, which is CeeSafe's to answer.
#include <cstdint>
#include <memory>
#include <mutex>
#include <new>
#include <string>
#include <vector>

#include <uv.h>

#include "edge_async_wrap.h"
#include "edge_env_loop.h"
#include "edge_environment.h"
#include "edge_environment_runtime.h"
#include "edge_napi_embedder_hooks.h"
#include "edge_process.h"
#include "edge_process_environment.h"
#include "edge_runtime.h"
#include "edge_worker_control.h"
#include "edge_worker_env.h"
#include "node_api.h"
#include "unofficial_napi.h"

using Variables = std::shared_ptr<EdgeEnvironmentVariables>;

// CeeSafe has this struct too (worker_thread.cee).
struct EdgeCeeWorkerPlan {
  void* worker;
  size_t (*near_heap_limit)(napi_env env, void* worker, size_t limit, size_t initial);
  // The worker's environment; null for the process's.
  const Variables* variables;
  const char* name;
  size_t name_length;
  // Megabytes: of the young and of the old generation, and of the code range. What is not above 0 becomes what it is.
  double* limits;
  void* stack_limit;
  int32_t thread_id;
  bool is_internal;
  bool tracks_unmanaged_fds;
};

struct EdgeCeeWorkerEnv {
  napi_env env = nullptr;
  unofficial_napi_env_owner owner = nullptr;
  uv_loop_t* loop = nullptr;
  std::string error;
};

// The engine's own limits for this machine, in bytes, as the provider sets them.
extern "C" void EdgeCeeHeapDefaults(uint64_t total_memory, uint64_t constrained_memory, uint64_t* limits);
// Has the thread's JavaScript end its stack there.
extern "C" void EdgeCeeStackLimit(void* limit);

// Null when it cannot be made: `reason` says why.
extern "C" EdgeCeeWorkerEnv* EdgeCeeWorkerOpen(const EdgeCeeWorkerPlan* plan, const char** reason) {
  *reason = "Failed to allocate worker event loop";
  auto* loop = new (std::nothrow) uv_loop_t();
  if (loop == nullptr) return nullptr;
  if (const int error = uv_loop_init(loop); error != 0) {
    delete loop;
    *reason = uv_strerror(error);
    return nullptr;
  }
  (void)uv_loop_configure(loop, UV_METRICS_IDLE_TIME);

  unofficial_napi_env_create_options options{};
  EdgeInitializeNapiEnvCreateOptions(&options);
  uint64_t defaults[3] = {0, 0, 0};
  EdgeCeeHeapDefaults(options.total_memory, options.constrained_memory, defaults);
  constexpr double kMb = 1024 * 1024;
  size_t bytes[3] = {0, 0, 0};
  for (int i = 0; i < 3; ++i) {
    if (plan->limits[i] > 0) {
      bytes[i] = static_cast<size_t>(plan->limits[i] * kMb);
    } else {
      plan->limits[i] = static_cast<double>(defaults[i]) / kMb;
    }
  }
  options.max_young_generation_size_in_bytes = bytes[0];
  options.max_old_generation_size_in_bytes = bytes[1];
  options.code_range_size_in_bytes = bytes[2];
  options.stack_limit = plan->stack_limit;

  auto worker = std::make_unique<EdgeCeeWorkerEnv>();
  worker->loop = loop;
  if (unofficial_napi_create_env(8, &options, &worker->env, &worker->owner) != napi_ok || worker->env == nullptr ||
      worker->owner == nullptr) {
    EdgeEnvironmentDestroyReleasedEventLoop(loop);
    *reason = "Failed to create worker env";
    return nullptr;
  }
  EdgeCeeStackLimit(plan->stack_limit);
  EdgeEnvironmentConfig config;
  config.is_main_thread = false;
  config.is_internal_thread = plan->is_internal;
  config.owns_process_state = false;
  config.share_env = plan->variables == nullptr;
  config.tracks_unmanaged_fds = plan->tracks_unmanaged_fds;
  config.thread_id = plan->thread_id;
  config.thread_name = std::string(plan->name, plan->name_length);
  if (plan->variables != nullptr) config.env_vars = *plan->variables;
  config.external_event_loop = loop;
  // The handle that other threads wake the loop by is made here, on its own.
  if (!EdgeAttachEnvironmentForRuntime(worker->env, &config) ||
      EdgeEnvironmentGet(worker->env)->SetImmediateThreadsafe([](napi_env, void*) {}, nullptr, false) != napi_ok) {
    uv_loop_t* released = EdgeEnvironmentReleaseEventLoop(worker->env);
    if (released == nullptr) released = loop;
    (void)unofficial_napi_release_env(worker->owner, released);
    EdgeEnvironmentDestroyReleasedEventLoop(released);
    *reason = "Failed to attach worker env";
    return nullptr;
  }
  (void)unofficial_napi_configure_near_heap_limit_callback(worker->env, plan->near_heap_limit, plan->worker, 0);
  *reason = nullptr;
  return worker.release();
}

extern "C" napi_env EdgeCeeWorkerNapi(const EdgeCeeWorkerEnv* worker) { return worker->env; }
extern "C" uv_loop_t* EdgeCeeWorkerLoop(const EdgeCeeWorkerEnv* worker) { return worker->loop; }

// Runs the worker to its end: its exit code, and in `error`, which lasts as long as `worker`, what went wrong or null.
extern "C" int32_t EdgeCeeWorkerRun(EdgeCeeWorkerEnv* worker, const char* const* exec_argv, size_t count, const char** error) {
  const std::vector<std::string> arguments(exec_argv, exec_argv + count);
  const int code = EdgeRunWorkerThreadMain(worker->env, arguments, &worker->error);
  *error = worker->error.empty() ? nullptr : worker->error.c_str();
  return code;
}

// Takes the env down, once no other thread can reach it. `stopped` says that it was asked to stop, and `clean` that it
// ended as it should.
extern "C" void EdgeCeeWorkerClose(EdgeCeeWorkerEnv* worker, bool stopped, bool clean) {
  napi_env env = worker->env;
  if (stopped) {
    bool pending = false;
    if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
      napi_value ignored = nullptr;
      (void)napi_get_and_clear_last_exception(env, &ignored);
    }
    (void)unofficial_napi_cancel_terminate_execution(env);
  }
  (void)unofficial_napi_configure_near_heap_limit_callback(env, nullptr, nullptr, 0);
  EdgeWorkerEnvRunCleanupPreserveLoop(env);
  EdgeEnvironmentRunAtExitCallbacks(env);
  if (clean) (void)unofficial_napi_collect_garbage(env);
  uv_loop_t* loop = EdgeWorkerEnvReleaseEventLoop(env);
  if (loop == nullptr) loop = worker->loop;
  EdgeWorkerEnvForget(env);
  (void)unofficial_napi_release_env(worker->owner, loop);
  EdgeWorkerEnvDestroyReleasedEventLoop(loop);
  delete worker;
}

// The two that another thread calls, while the env is there.
extern "C" void EdgeCeeWorkerStop(napi_env env) {
  EdgeWorkerEnvRequestStop(env);
  (void)unofficial_napi_terminate_execution(env);
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) {
    (void)environment->SetImmediateThreadsafe(
        [](napi_env stopping, void*) {
          if (uv_loop_t* loop = EdgeGetEnvLoop(stopping); loop != nullptr) uv_stop(loop);
        },
        nullptr, false);
  }
}

extern "C" bool EdgeCeeWorkerInterrupt(napi_env env, void (*interrupted)(napi_env env, void* data), void* data) {
  auto* environment = EdgeEnvironmentGet(env);
  return environment != nullptr && environment->RequestInterrupt(interrupted, data) == napi_ok;
}

// What V8 says of the env's heap, in the order of Node's worker.getHeapStatistics().
extern "C" bool EdgeCeeHeapStatistics(napi_env env, double* out) {
  unofficial_napi_heap_statistics heap;
  unofficial_napi_heap_statistics_init(&heap);
  if (unofficial_napi_get_heap_statistics(env, &heap) != napi_ok) return false;
  unofficial_napi_heap_statistics_normalize(&heap);
  const double all[] = {
      static_cast<double>(heap.total_heap_size),
      static_cast<double>(heap.total_heap_size_executable),
      static_cast<double>(heap.total_physical_size),
      static_cast<double>(heap.total_available_size),
      static_cast<double>(heap.used_heap_size),
      static_cast<double>(heap.heap_size_limit),
      static_cast<double>(heap.malloced_memory),
      static_cast<double>(heap.peak_malloced_memory),
      static_cast<double>(heap.does_zap_garbage),
      static_cast<double>(heap.number_of_native_contexts),
      static_cast<double>(heap.number_of_detached_contexts),
      static_cast<double>(heap.total_global_handles_size),
      static_cast<double>(heap.used_global_handles_size),
      static_cast<double>(heap.external_memory),
  };
  for (size_t i = 0; i < sizeof(all) / sizeof(all[0]); ++i) out[i] = all[i];
  return true;
}

// A profile of the CPU (0) or of the heap (1): 0 when it runs, 1 when the engine runs too many, 2 when it cannot.
extern "C" int32_t EdgeCeeProfileStart(napi_env env, int32_t kind, void** profile) {
  unofficial_napi_profile_start_result result = unofficial_napi_profile_start_ok;
  unofficial_napi_profile made = nullptr;
  if (unofficial_napi_profile_start(env, kind == 0 ? unofficial_napi_profile_cpu : unofficial_napi_profile_heap, &result,
                                    &made) != napi_ok) {
    return 2;
  }
  if (result == unofficial_napi_profile_start_busy) return 1;
  *profile = made;
  return made != nullptr ? 0 : 2;
}

// The profile's JSON, as a Uint8Array, or null.
extern "C" napi_value EdgeCeeProfileStop(napi_env env, void* profile) {
  napi_value json = nullptr;
  return unofficial_napi_profile_stop(env, static_cast<unofficial_napi_profile>(profile), &json) == napi_ok ? json : nullptr;
}

extern "C" napi_value EdgeCeeHeapSnapshot(napi_env env, bool internals, bool numbers) {
  unofficial_napi_heap_snapshot_options options{};
  options.expose_internals = internals;
  options.expose_numeric_values = numbers;
  napi_value json = nullptr;
  return unofficial_napi_take_heap_snapshot(env, &options, &json) == napi_ok ? json : nullptr;
}

// What the env's thread is: the main one, an internal one, one that owns the process's state, one that tracks file
// descriptors; and its id.
extern "C" void EdgeCeeThreadAbout(napi_env env, int32_t* about) {
  EdgeEnvironmentConfig config;
  (void)EdgeEnvironmentGetConfig(env, &config);
  about[0] = config.is_main_thread;
  about[1] = config.is_internal_thread;
  about[2] = EdgeWorkerEnvOwnsProcessState(env);
  about[3] = EdgeWorkerEnvTracksUnmanagedFds(env);
  about[4] = config.thread_id;
}

extern "C" void EdgeCeeExecArgv(void* to, bool (*each)(void* to, const char* text, size_t length)) {
  for (const std::string& argument : EdgeExecArgv()) {
    if (!each(to, argument.data(), argument.size())) return;
  }
}

// Environments. The env's own: null when it has the process's.
extern "C" Variables* EdgeCeeVariablesOf(napi_env env) {
  auto* environment = EdgeEnvironmentGet(env);
  if (environment == nullptr || environment->shares_environment()) return nullptr;
  Variables variables = environment->env_vars();
  return variables != nullptr ? new Variables(std::move(variables)) : nullptr;
}

extern "C" Variables* EdgeCeeVariablesNew() { return new Variables(std::make_shared<EdgeEnvironmentVariables>()); }
extern "C" void EdgeCeeVariablesFree(Variables* variables) { delete variables; }

extern "C" void EdgeCeeVariablesSet(Variables* variables, const char* name, size_t name_length, const char* value,
                                    size_t value_length) {
  if (name_length == 0) return;
  std::lock_guard<std::mutex> lock((*variables)->mutex);
  (*variables)->values[std::string(name, name_length)] = std::string(value, value_length);
}

// A copy, of the process's environment for null.
extern "C" Variables* EdgeCeeVariablesCopy(const Variables* variables) {
  Variables copy = std::make_shared<EdgeEnvironmentVariables>();
  if (variables != nullptr) {
    std::lock_guard<std::mutex> lock((*variables)->mutex);
    copy->values = (*variables)->values;
  } else {
    std::lock_guard<std::mutex> lock(EdgeEnvironmentMutex());
    uv_env_item_t* items = nullptr;
    int count = 0;
    if (uv_os_environ(&items, &count) != 0) return nullptr;
    for (int i = 0; i < count; ++i) {
      if (items[i].name[0] != '\0') copy->values[items[i].name] = items[i].value;
    }
    uv_os_free_environ(items, count);
  }
  return new Variables(std::move(copy));
}

// Gives `found` the value of a variable, if there is one.
extern "C" void EdgeCeeVariablesGet(const Variables* variables, const char* name, void* to,
                                    bool (*found)(void* to, const char* text, size_t length)) {
  std::string value;
  if (variables != nullptr) {
    std::lock_guard<std::mutex> lock((*variables)->mutex);
    auto it = (*variables)->values.find(name);
    if (it == (*variables)->values.end()) return;
    value = it->second;
  } else {
    std::lock_guard<std::mutex> lock(EdgeEnvironmentMutex());
    const char* known = std::getenv(name);
    if (known == nullptr) return;
    value = known;
  }
  (void)found(to, value.data(), value.size());
}

// Each variable of the process, in the order that it has them.
extern "C" void EdgeCeeVariablesEach(void* to, void (*each)(void* to, const char* name, const char* value)) {
  uv_env_item_t* items = nullptr;
  int count = 0;
  {
    std::lock_guard<std::mutex> lock(EdgeEnvironmentMutex());
    if (uv_os_environ(&items, &count) != 0) return;
  }
  for (int i = 0; i < count; ++i) each(to, items[i].name, items[i].value);
  uv_os_free_environ(items, count);
}

// CeeSafe's answers.
extern "C" void EdgeCeeWorkersStop(napi_env env);

void EdgeWorkerStopAllForEnv(napi_env env) { EdgeCeeWorkersStop(env); }

// The env that a thread asked async_wrap.cee for last, or env_loop.cee, and its state there.
struct EdgeCeePlaceOf {
  void* env;
  void* state;
};

extern "C" EdgeCeePlaceOf* EdgeCeeAsyncPlace() {
  static thread_local EdgeCeePlaceOf place{};
  return &place;
}

extern "C" EdgeCeePlaceOf* EdgeCeeLoopPlace() {
  static thread_local EdgeCeePlaceOf place{};
  return &place;
}

// What edge_stream_base.cc asks of async_wrap for streams of its own, of which there are none: CeeSafe's have their async
// resource there.
extern "C" int64_t EdgeAsyncWrapExecutionAsyncId(napi_env env) { return EdgeAsyncWrapCurrentExecutionAsyncId(env); }

extern "C" void EdgeAsyncWrapEmitInit(napi_env, int64_t, int32_t, int64_t, napi_value) {}

extern "C" napi_status EdgeAsyncWrapMakeCallback(napi_env env, int64_t, napi_value, napi_value recv, napi_value callback,
                                                 size_t argc, napi_value* argv, napi_value* result, int flags) {
  return EdgeMakeCallbackWithFlags(env, recv, callback, argc, argv, result, flags);
}
