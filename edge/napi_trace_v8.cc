// An extension of the V8 provider's, for CeeSafe's trace events (trace.cee): V8's tracing controller, which its own
// events and Node's both go to, and the store that it puts them in. The store is Node's NodeTraceBuffer: two halves, of
// which one is written out while the other fills, and events that come when both are full are lost. What was written out
// is kept until the next time, as another thread may still be giving one of its events how long it lasted.
#include "node_api.h"

#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include <libplatform/v8-tracing.h>
#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"
#include "unofficial_napi_error_utils.h"
#include "../src/edge_ceesafe_trace.h"

// CeeSafe's, in task_queue.cee.
extern "C" napi_value EdgeCeeRejected(napi_env env, int32_t event, napi_value promise, double* id);
extern "C" void EdgeCeeRejectedOver(napi_env env, double id);

namespace v8::internal {
class V8 {
 public:
  static v8::Platform* GetCurrentPlatform();
};
}  // namespace v8::internal

// An event as trace.cee reads it: the texts are live for the call.
struct EdgeCeeTraceEvent {
  const char* category;
  const char* name;
  const char* scope;
  uint64_t id;
  uint64_t bind_id;
  int64_t at;
  int64_t cpu_at;
  uint64_t lasted;
  uint64_t cpu_lasted;
  const char* names[2];
  uint64_t values[2];
  const char* texts[2];
  size_t lengths[2];
  int32_t process;
  int32_t thread;
  uint32_t flags;
  uint32_t count;
  uint8_t types[2];
  char phase;
};

namespace {

using v8::platform::tracing::TraceBuffer;
using v8::platform::tracing::TraceBufferChunk;
using v8::platform::tracing::TraceConfig;
using v8::platform::tracing::TraceObject;
using v8::platform::tracing::TracingController;

// With no event, a half is over.
using Each = void (*)(void* to, const EdgeCeeTraceEvent* event);

// V8's src/tracing/trace-event-no-perfetto.h, for what its public headers leave out.
constexpr uint8_t kCopiedText = 7;
constexpr uint8_t kConvertable = 8;
constexpr unsigned int kFlagCopy = 1u << 0;
constexpr unsigned int kFlagHasId = 1u << 1;

constexpr size_t kChunks = 1024;

const char* const kCategories[] = {
    "__metadata",
    "node,node.environment",
    "node,node.async_hooks",
    "node,node.bootstrap",
    "node,node.fs,node.fs.sync",
    "node,node.fs,node.fs.async",
    "node,node.fs_dir,node.fs_dir.sync",
    "node,node.fs_dir,node.fs_dir.async",
    "node,node.net,node.net.native",
    "node,node.dns,node.dns.native",
    "node,node.threadpoolwork,node.threadpoolwork.sync",
    "node,node.threadpoolwork,node.threadpoolwork.async",
    "node,node.perf,node.perf.event_loop",
    "node,node.promises,node.promises.rejections",
    "node,node.vm,node.vm.script",
};
constexpr size_t kCategoryCount = sizeof(kCategories) / sizeof(kCategories[0]);

// V8 keeps a category's byte for as long as the process runs.
std::atomic<const uint8_t*> flags[kCategoryCount];

// The platform's, which is V8's default one (NewSingleThreadedDefaultPlatform's); null before and after the platform.
TracingController* Controller() {
  v8::Platform* platform = v8::internal::V8::GetCurrentPlatform();
  return platform != nullptr ? static_cast<TracingController*>(platform->GetTracingController()) : nullptr;
}

const uint8_t* Flag(int32_t which) {
  const uint8_t* flag = flags[which].load(std::memory_order_acquire);
  if (flag == nullptr) {
    TracingController* controller = Controller();
    if (controller == nullptr) return nullptr;
    flag = controller->GetCategoryGroupEnabled(kCategories[which]);
    flags[which].store(flag, std::memory_order_release);
  }
  return flag;
}

class Json : public v8::ConvertableToTraceFormat {
 public:
  Json(const char* text, size_t length) : text_(text, length) {}
  void AppendAsTraceFormat(std::string* out) const override { out->append(text_); }

 private:
  const std::string text_;
};

void Say(TraceObject* object, void* to, Each each) {
  EdgeCeeTraceEvent event{};
  std::array<std::string, 2> converted;
  event.category = TracingController::GetCategoryGroupName(object->category_enabled_flag());
  event.name = object->name();
  event.scope = object->scope();
  event.id = object->id();
  event.bind_id = object->bind_id();
  event.at = object->ts();
  event.cpu_at = object->tts();
  event.lasted = object->duration();
  event.cpu_lasted = object->cpu_duration();
  event.process = object->pid();
  event.thread = object->tid();
  event.flags = object->flags();
  event.count = static_cast<uint32_t>(object->num_args());
  event.phase = object->phase();
  for (uint32_t i = 0; i < event.count && i < 2; ++i) {
    event.names[i] = object->arg_names()[i];
    event.types[i] = object->arg_types()[i];
    event.values[i] = object->arg_values()[i].as_uint;
    if (event.types[i] == kConvertable) {
      if (object->arg_convertables()[i]) object->arg_convertables()[i]->AppendAsTraceFormat(&converted[i]);
      event.texts[i] = converted[i].data();
      event.lengths[i] = converted[i].size();
    } else if (event.types[i] == kCopiedText || event.types[i] == kCopiedText - 1) {
      event.texts[i] = object->arg_values()[i].as_string;
      event.lengths[i] = event.texts[i] != nullptr ? std::strlen(event.texts[i]) : 0;
    }
  }
  each(to, &event);
}

class Store {
 public:
  TraceObject* Add(uint64_t* handle) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (Full(current_)) {
      full_.notify_one();
      if (Full(1 - current_)) {
        *handle = 0;
        return nullptr;
      }
      current_ = 1 - current_;
    }
    Chunks& chunks = halves_[current_].chunks;
    if (chunks.empty() || chunks.back()->IsFull()) chunks.push_back(Blank(++sequence_));
    size_t index = 0;
    TraceObject* object = chunks.back()->AddTraceEvent(&index);
    *handle = ((static_cast<uint64_t>(chunks.back()->seq()) * TraceBufferChunk::kChunkSize + index) << 1) | current_;
    return object;
  }

  // Null for an event that is written out.
  TraceObject* Find(uint64_t handle) {
    std::lock_guard<std::mutex> lock(mutex_);
    const Chunks& chunks = halves_[handle & 1].chunks;
    const uint64_t place = handle >> 1;
    const uint64_t sequence = place / TraceBufferChunk::kChunkSize;
    if (chunks.empty() || sequence < chunks.front()->seq() || sequence > chunks.back()->seq()) return nullptr;
    return chunks[sequence - chunks.front()->seq()]->GetEventAt(place % TraceBufferChunk::kChunkSize);
  }

  void Wait() {
    std::unique_lock<std::mutex> lock(mutex_);
    full_.wait(lock, [this] { return Full(0) || Full(1); });
  }

  // Gives the events of a half and empties it. With `settle`, other threads may still be writing the last of them, as
  // V8 does once it has them from here, and under its own lock: they get a while, and what was written by then is seen
  // here once that lock was held. One that is later still is skipped, or read as Blank left it.
  void Give(size_t half, bool settle, void* to, Each each) {
    Chunks before;
    const Chunks* chunks = nullptr;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      before = std::move(halves_[half].written);
      halves_[half].written = std::move(halves_[half].chunks);
      halves_[half].chunks.clear();
      chunks = &halves_[half].written;
    }
    if (settle) {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
      if (TracingController* controller = Controller()) controller->RemoveTraceStateObserver(nullptr);
    }
    for (const auto& chunk : *chunks) {
      for (size_t i = 0; i < chunk->size(); ++i) {
        TraceObject* object = chunk->GetEventAt(i);
        if (object->name() != nullptr && object->category_enabled_flag() != nullptr) Say(object, to, each);
      }
    }
    each(to, nullptr);
  }

  bool IsFull(size_t half) {
    std::lock_guard<std::mutex> lock(mutex_);
    return Full(half);
  }

 private:
  using Chunks = std::vector<std::unique_ptr<TraceBufferChunk>>;
  struct Half {
    Chunks chunks;
    Chunks written;
  };

  // V8 leaves its events' memory as it was. These have no name until they are written, and nothing that cannot be read.
  static std::unique_ptr<TraceBufferChunk> Blank(uint32_t sequence) {
    auto chunk = std::make_unique<TraceBufferChunk>(sequence);
    const char* names[2] = {"", ""};
    const uint8_t types[2] = {2, 2};
    const uint64_t values[2] = {};
    for (size_t i = 0; i < TraceBufferChunk::kChunkSize; ++i) {
      chunk->GetEventAt(i)->Initialize('X', nullptr, nullptr, nullptr, 0, 0, 2, names, types, values, nullptr, 0, 0, 0);
    }
    return chunk;
  }

  bool Full(size_t half) const {
    const Chunks& chunks = halves_[half].chunks;
    return chunks.size() == kChunks && chunks.back()->IsFull();
  }

  std::mutex mutex_;
  std::condition_variable full_;
  Half halves_[2];
  size_t current_ = 0;
  uint32_t sequence_ = 0;
};

// Never freed: threads use it until the process has ended.
Store& store() {
  static Store* const instance = new Store();
  return *instance;
}

// Where the events go as tracing stops, which is one thread's to do at a time.
void* stop_to = nullptr;
Each stop_each = nullptr;

// The controller's. It asks for a flush as tracing stops, under the lock that events are written under.
class Buffer : public TraceBuffer {
 public:
  TraceObject* AddTraceEvent(uint64_t* handle) override { return store().Add(handle); }
  TraceObject* GetEventByHandle(uint64_t handle) override { return handle != 0 ? store().Find(handle) : nullptr; }
  bool Flush() override {
    if (stop_each != nullptr) {
      for (size_t half = 0; half < 2; ++half) store().Give(half, false, stop_to, stop_each);
    }
    return true;
  }
};

v8::Local<v8::String> Text(v8::Isolate* isolate, const char* text) {
  return v8::String::NewFromUtf8(isolate, text).ToLocalChecked();
}

// Node's PrintCaughtException.
void PrintCaught(napi_env env, const v8::TryCatch& caught) {
  v8::Isolate* isolate = env->isolate;
  const v8::Local<v8::Message> message = caught.Message();
  std::string text;
  if (!message.IsEmpty()) text = unofficial_napi_internal::GetErrorSource(env, message).text + "\n";
  v8::Local<v8::String> detail;
  if (!caught.Exception()->ToDetailString(isolate->GetCurrentContext()).ToLocal(&detail)) detail = v8::String::Empty(isolate);
  v8::String::Utf8Value reason(isolate, detail);
  text += std::string(*reason != nullptr ? *reason : "<toString() threw exception>") + "\n";
  std::fprintf(stderr, "%s\n", text.c_str());
  std::fflush(stderr);
}

// Has CeeSafe say what lib/ has to call, calls it, and says when that is over: what the call throws nobody can catch.
void Rejected(v8::PromiseRejectMessage message) {
  v8::Isolate* isolate = v8::Isolate::GetCurrent();
  v8::HandleScope scope(isolate);
  const napi_agent__* agent = napi_agent__::From(isolate);
  napi_env env = agent != nullptr ? agent->principal_env : nullptr;
  if (env == nullptr) return;
  const v8::PromiseRejectEvent event = message.GetEvent();
  v8::Local<v8::Value> value;
  if (event != v8::kPromiseHandlerAddedAfterReject) value = message.GetValue();
  if (value.IsEmpty()) value = v8::Undefined(isolate);
  v8::Local<v8::Context> context = env->main_context();
  v8::Context::Scope context_scope(context);
  v8::TryCatch caught(isolate);
  double id = -1;
  const napi_value found = EdgeCeeRejected(env, event, JsValueFromV8LocalValue(message.GetPromise()), &id);
  if (found == nullptr || !napi_v8_unwrap_value(found)->IsFunction()) return;
  v8::Local<v8::Value> arguments[] = {v8::Integer::New(isolate, static_cast<int>(event)), message.GetPromise(), value};
  (void)napi_v8_unwrap_value(found).As<v8::Function>()->Call(context, v8::Undefined(isolate), 3, arguments);
  EdgeCeeRejectedOver(env, id);
  if (caught.HasTerminated()) {
    // V8 goes on after this without a look, and forgets it: it is asked again.
    isolate->TerminateExecution();
  } else if (caught.HasCaught()) {
    std::fprintf(stderr, "Exception in PromiseRejectCallback:\n");
    PrintCaught(env, caught);
  }
}

}  // namespace

extern "C" bool EdgeCeeTraceOn(int32_t which) {
  const uint8_t* flag = Flag(which);
  return flag != nullptr && __atomic_load_n(flag, __ATOMIC_RELAXED) != 0;
}

// Adds an event, now or at the microsecond `at`; the phases b, e and n have an id. What it answers with is
// EdgeCeeTraceLasted's; 0 when the event is lost.
extern "C" uint64_t EdgeCeeTraceAdd(int32_t which, char phase, const char* name, size_t length, uint64_t id, int64_t at,
                                    const EdgeCeeTraceArgument* arguments, size_t count) {
  const uint8_t* flag = Flag(which);
  TracingController* controller = Controller();
  if (flag == nullptr || controller == nullptr) return 0;
  const std::string called(name, length);
  const char* names[2] = {};
  uint8_t types[2] = {};
  uint64_t values[2] = {};
  std::string texts[2];
  std::unique_ptr<v8::ConvertableToTraceFormat> converted[2];
  if (count > 2) count = 2;
  for (size_t i = 0; i < count; ++i) {
    names[i] = arguments[i].name;
    types[i] = static_cast<uint8_t>(arguments[i].type);
    values[i] = arguments[i].value;
    if (types[i] == kConvertable) {
      converted[i] = std::make_unique<Json>(arguments[i].text, arguments[i].length);
    } else if (types[i] == kCopiedText) {
      texts[i].assign(arguments[i].text, arguments[i].length);
      values[i] = reinterpret_cast<uintptr_t>(texts[i].c_str());
    }
  }
  const unsigned int how = kFlagCopy | (phase == 'b' || phase == 'e' || phase == 'n' ? kFlagHasId : 0u);
  if (at == 0) {
    return controller->AddTraceEvent(phase, flag, called.c_str(), nullptr, id, 0, static_cast<int32_t>(count), names, types,
                                     values, converted, how);
  }
  return controller->AddTraceEventWithTimestamp(phase, flag, called.c_str(), nullptr, id, 0, static_cast<int32_t>(count),
                                                names, types, values, converted, how, at);
}

extern "C" void EdgeCeeTraceLasted(int32_t which, const char* name, uint64_t event) {
  if (TracingController* controller = Controller()) controller->UpdateTraceEventDuration(Flag(which), name, event);
}

// Starts tracing the categories, C strings; false without a platform.
extern "C" bool EdgeCeeTraceStart(const char* const* categories, size_t count) {
  TracingController* controller = Controller();
  if (controller == nullptr) return false;
  static bool ready = false;
  if (!ready) {
    ready = true;
    controller->Initialize(new Buffer());
  }
  auto config = std::make_unique<TraceConfig>();
  config->SetTraceRecordMode(v8::platform::tracing::RECORD_UNTIL_FULL);
  for (size_t i = 0; i < count; ++i) config->AddIncludedCategory(categories[i]);
  controller->StartTracing(config.release());
  return true;
}

// Stops it, and gives what was stored; nothing when it had not been started.
extern "C" void EdgeCeeTraceStop(void* to, void (*each)(void*, const EdgeCeeTraceEvent*)) {
  TracingController* controller = Controller();
  if (controller == nullptr) return;
  stop_to = to;
  stop_each = each;
  controller->StopTracing();
  stop_each = nullptr;
}

// Waits until half of the store is full, which EdgeCeeTraceDrain gives then.
extern "C" void EdgeCeeTraceWait() { store().Wait(); }

extern "C" void EdgeCeeTraceDrain(void* to, void (*each)(void*, const EdgeCeeTraceEvent*)) {
  for (size_t half = 0; half < 2; ++half) {
    if (store().IsFull(half)) store().Give(half, true, to, each);
  }
}

// The threads of V8's pool, which have a name of V8's.
extern "C" void EdgeCeeTracePoolEach(void* to, void (*each)(void* to, int32_t thread)) {
  std::error_code error;
  for (const auto& entry : std::filesystem::directory_iterator("/proc/self/task", error)) {
    std::ifstream file(entry.path() / "comm");
    std::string name;
    std::getline(file, name);
    if (name.rfind("V8 DefaultWorke", 0) == 0) each(to, std::atoi(entry.path().filename().c_str()));
  }
}

// One of the functions that V8 has for the embedder's JavaScript: `trace`, `isTraceCategoryEnabled`, and those of the
// data that goes along with a promise's reactions.
extern "C" napi_value EdgeCeeTraceFunction(napi_env env, const char* name) {
  v8::Isolate* isolate = env->isolate;
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  v8::Local<v8::Value> function;
  if (!context->GetExtrasBindingObject()->Get(context, Text(isolate, name)).ToLocal(&function)) return nullptr;
  return JsValueFromV8LocalValue(function);
}

// The byte that says whether a category is traced, in a Uint8Array.
extern "C" napi_value EdgeCeeTraceFlag(napi_env env, const char* name) {
  TracingController* controller = Controller();
  if (controller == nullptr) return nullptr;
  uint8_t* flag = const_cast<uint8_t*>(controller->GetCategoryGroupEnabled(name));
  auto memory = v8::ArrayBuffer::NewBackingStore(flag, 1, [](void*, size_t, void*) {}, nullptr);
  return JsValueFromV8LocalValue(v8::Uint8Array::New(v8::ArrayBuffer::New(env->isolate, std::move(memory)), 0, 1));
}

extern "C" void EdgeCeePromiseRejections(napi_env env) { env->isolate->SetPromiseRejectCallback(Rejected); }
