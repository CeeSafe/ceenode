#!/usr/bin/env python3
"""Edits an Edge.js checkout so that EDGE_CEESAFE_BINDINGS links CeeSafe's bindings. Run once to make the patch."""
import pathlib, re, sys
root = pathlib.Path(sys.argv[1])
def sub(name, old, new):
    p = root / name; s = p.read_text(encoding="utf8")
    assert s.count(old) == 1, (name, s.count(old))
    p.write_text(s.replace(old, new), encoding="utf8")
def guard(name, macro, start, last=None):
    """Puts `#ifndef macro` around the code from `start` to the end of the function that `last` (or `start`) begins."""
    p = root / name; s = p.read_text(encoding="utf8")
    assert s.count(start) == 1 and (last is None or s.count(last) == 1), (name, start)
    a = s.index(start)
    b = s.index("\n}\n", s.index(last) if last else a) + 3
    p.write_text(s[:a] + "#ifndef %s  // CeeSafe's binding\n" % macro + s[a:b] + "#endif  // %s\n" % macro + s[b:],
                 encoding="utf8")
sub("src/edge_os.h", "napi_value EdgeInstallOsBinding(napi_env env);\n",
    '// A C name: edge_os.cc defines it, or CeeSafe does (EDGE_CEESAFE_BINDINGS).\n'
    'extern "C" napi_value EdgeInstallOsBinding(napi_env env);\n')
sub("src/edge_string_decoder.h", "napi_value EdgeInstallStringDecoderBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallStringDecoderBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_encoding.h", "napi_value EdgeInstallEncodingBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallEncodingBinding(napi_env env);  // or CeeSafe\'s\n')
# uv: its binding is in the module loader's file, so the CeeSafe build leaves it out there. The binding takes Node's
# primordials (for its Map) and internalBinding (for the options) through two getters, which get C names.
sub("src/edge_loader_bindings.h", "napi_value EdgeInstallUvBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallUvBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_module_loader.h", "void EdgeSetPerIsolateSymbols(napi_env env, napi_value per_isolate_symbols);\n",
    'extern "C" void EdgeSetPerIsolateSymbols(napi_env env, napi_value per_isolate_symbols);  // C, for CeeSafe\n')
sub("src/edge_module_loader.h", "napi_value EdgeGetPerIsolateSymbols(napi_env env);\n",
    'extern "C" napi_value EdgeGetPerIsolateSymbols(napi_env env);  // C, for CeeSafe\n')
sub("src/edge_util.h", "napi_value EdgeCreatePerIsolateSymbolsObject(napi_env env);\n",
    'extern "C" napi_value EdgeCreatePerIsolateSymbolsObject(napi_env env);  // C, for CeeSafe\n')
sub("src/edge_module_loader.h", "napi_value EdgeGetPerContextExports(napi_env env);\n",
    'extern "C" napi_value EdgeGetPerContextExports(napi_env env);  // C, for CeeSafe\n')
sub("src/edge_module_loader.h", "napi_value EdgeGetInternalBinding(napi_env env);\n",
    'extern "C" napi_value EdgeGetInternalBinding(napi_env env);  // C, for CeeSafe\n')
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_UV", "static bool AddUvErrorMapEntry(")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_UV", "static napi_value UvGetErrorMapCallback(",
      "static napi_value UvErrNameCallback(")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_UV", "static napi_value CreateUvBinding(napi_env env) {")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_UV", "napi_value EdgeInstallUvBinding(napi_env env) {")
sub("src/edge_spawn_sync.h", "napi_value EdgeInstallSpawnSyncBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallSpawnSyncBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_url.h", "napi_value EdgeInstallUrlBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallUrlBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_url.h", "napi_value EdgeInstallUrlPatternBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallUrlPatternBinding(napi_env env);  // or CeeSafe\'s\n')
# buffer: the binding, and Buffer.prototype for Edge.js's N-API and C++, by C names.
sub("src/edge_buffer.h", "napi_value EdgeInstallBufferBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallBufferBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_buffer.h", "napi_value EdgeGetBufferPrototype(napi_env env);\n",
    'extern "C" napi_value EdgeGetBufferPrototype(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_url_pattern.h", "napi_value EdgeInstallUrlPatternBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallUrlPatternBinding(napi_env env);  // or CeeSafe\'s\n')
# The module loader's pathToFileURL is not the binding's: it moves to a file of its own, which both builds compile, and
# edge_url.cc keeps only the binding.
sub("src/edge_url.cc", """namespace edge_url {

std::string PathToFileURLString(std::string_view absolute_path) {
#if defined(_WIN32)
  constexpr bool windows = true;
#else
  constexpr bool windows = false;
#endif
  auto out = ada::parse<ada::url_aggregator>(EncodePathChars(absolute_path, windows), nullptr);
  if (!out) return std::string();
  return std::string(out->get_href());
}

}  // namespace edge_url
""", "")
(root / "src/edge_url_path.cc").write_text("""// edge_url::PathToFileURLString, for the module loader: from edge_url.cc, whose binding CeeSafe has.
#include "edge_url.h"

#include <string>
#include <string_view>

#include "ada.h"

namespace {

constexpr char kHexDigits[] = "0123456789ABCDEF";

bool IsUnreserved(unsigned char c) {
  switch (c) {
    case '\\0':
    case '\\t':
    case '\\n':
    case '\\r':
    case ' ':
    case '"':
    case '#':
    case '%':
    case '?':
    case '[':
    case '\\\\':
    case ']':
    case '^':
    case '|':
    case '~':
      return false;
    default:
      return true;
  }
}

std::string EncodePathChars(std::string_view input, bool windows) {
  std::string encoded = "file://";
  encoded.reserve(input.size() + 7);
  for (unsigned char ch : input) {
    if (windows && ch == '\\\\') {
      encoded.push_back('/');
      continue;
    }
    if (IsUnreserved(ch)) {
      encoded.push_back(static_cast<char>(ch));
      continue;
    }
    encoded.push_back('%');
    encoded.push_back(kHexDigits[(ch >> 4) & 0xF]);
    encoded.push_back(kHexDigits[ch & 0xF]);
  }
  return encoded;
}

}  // namespace

namespace edge_url {

std::string PathToFileURLString(std::string_view absolute_path) {
#if defined(_WIN32)
  constexpr bool windows = true;
#else
  constexpr bool windows = false;
#endif
  auto out = ada::parse<ada::url_aggregator>(EncodePathChars(absolute_path, windows), nullptr);
  if (!out) return std::string();
  return std::string(out->get_href());
}

}  // namespace edge_url
""", encoding="utf8")
sub("src/bindings/CMakeLists.txt", '  "${EDGE_ROOT}/src/edge_url.cc"\n',
    '  "${EDGE_ROOT}/src/edge_url.cc"\n  "${EDGE_ROOT}/src/edge_url_path.cc"\n')
sub("src/edge_signal_wrap.h", "napi_value EdgeInstallSignalWrapBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallSignalWrapBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_process_wrap.h", "napi_value EdgeInstallProcessWrapBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallProcessWrapBinding(napi_env env);  // or CeeSafe\'s\n')
# napi_async_init's trigger, as Node's EmitAsyncInit takes it: the default trigger id while one is set, else the
# execution id. For that the main script runs at execution id 1, as Node's StartExecution runs it, where Edge.js's ran it
# at 0, as if from no context.
sub("src/edge_runtime.cc", '#include "unofficial_napi.h"\n', '#include "unofficial_napi.h"\n#include "edge_async_wrap.h"\n')
sub("src/edge_runtime.cc", """  edge::CallbackScopeDepthGuard entry_callback_scope(EdgeEnvironmentGet(env));
  if (selected_main_builtin_id != nullptr && selected_main_builtin_id[0] != '\\0') {
""", """  edge::CallbackScopeDepthGuard entry_callback_scope(EdgeEnvironmentGet(env));
  // Node's StartExecution: the main script runs in async context {1, 0}.
  napi_value main_resource = nullptr;
  if (napi_create_object(env, &main_resource) == napi_ok && main_resource != nullptr) {
    EdgeAsyncWrapPushContext(env, 1, 0, main_resource);
  }
  if (selected_main_builtin_id != nullptr && selected_main_builtin_id[0] != '\\0') {
""")
sub("src/edge_runtime.cc", """    status = napi_run_script(env, script, &result);
  }
  entry_callback_scope.Close();
""", """    status = napi_run_script(env, script, &result);
  }
  // What an uncaught exception left on the stack of ids is for lib/ to empty, below.
  if (status == napi_ok) (void)EdgeAsyncWrapPopContext(env, 1);
  entry_callback_scope.Close();
""")
sub("src/edge_async_wrap.h", "int64_t EdgeAsyncWrapCurrentExecutionAsyncId(napi_env env);\n",
    "int64_t EdgeAsyncWrapCurrentExecutionAsyncId(napi_env env);\nint64_t EdgeAsyncWrapDefaultTriggerAsyncId(napi_env env);\n")
sub("src/edge_async_wrap.cc", """int64_t EdgeAsyncWrapCurrentExecutionAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return 0;

  constexpr size_t kExecutionAsyncId = 0;
  return static_cast<int64_t>(fields[kExecutionAsyncId]);
}
""", """int64_t EdgeAsyncWrapCurrentExecutionAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return 0;

  constexpr size_t kExecutionAsyncId = 0;
  return static_cast<int64_t>(fields[kExecutionAsyncId]);
}

int64_t EdgeAsyncWrapDefaultTriggerAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return 0;
  constexpr size_t kExecutionAsyncId = 0;
  constexpr size_t kDefaultTriggerAsyncId = 3;
  if (fields[kDefaultTriggerAsyncId] >= 0) return static_cast<int64_t>(fields[kDefaultTriggerAsyncId]);
  return static_cast<int64_t>(fields[kExecutionAsyncId]);
}
""")
sub("src/node_api.cc", "  async_context->trigger_async_id = EdgeAsyncWrapCurrentExecutionAsyncId(env);\n",
    "  async_context->trigger_async_id = EdgeAsyncWrapDefaultTriggerAsyncId(env);\n")
# Edge.js's own test runner kills the children its C++ tracks; with CeeSafe's there is none to kill.
sub("src/edge_process_wrap.h", "void EdgeProcessWrapForceKillTrackedChildren();\n",
    "__attribute__((weak)) void EdgeProcessWrapForceKillTrackedChildren();  // absent with CeeSafe's\n")
sub("tests/runners/test_3_node_dropin_subset_phase02.cc", "    EdgeProcessWrapForceKillTrackedChildren();\n",
    "    if (&EdgeProcessWrapForceKillTrackedChildren != nullptr) EdgeProcessWrapForceKillTrackedChildren();\n")
# process_wrap: a stdio entry's handle is one of Edge.js's streams, whose libuv stream CeeSafe gets by this C name.
sub("src/edge_stream_base.h", "uv_stream_t* EdgeStreamBaseGetLibuvStream(napi_env env, napi_value value);\n",
    'extern "C" uv_stream_t* EdgeStreamBaseGetLibuvStream(napi_env env, napi_value value);\n')
sub("src/edge_stream_base.cc", "uv_stream_t* EdgeStreamBaseGetLibuvStream(napi_env env, napi_value value) {\n",
    'extern "C" uv_stream_t* EdgeStreamBaseGetLibuvStream(napi_env env, napi_value value) {\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitBlockList(napi_env env);\n",
    'extern "C" napi_value InitBlockList(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitBlob(napi_env env);\n",
    'extern "C" napi_value InitBlob(napi_env env);  // or CeeSafe\'s\n')
# blob: Node's stream reads on while the queue is empty, as its reader gives a step with no bytes between parts;
# Edge.js's C++ reader gives none, and its JavaScript stops at an empty queue.
sub("lib/internal/blob.js", "            if (c.desiredSize <= 0) {", "            if (c.desiredSize < 0) {")
sub("src/internal_binding/binding_initializers.h", "napi_value InitSymbols(napi_env env);\n",
    'extern "C" napi_value InitSymbols(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitConfig(napi_env env);\n",
    'extern "C" napi_value InitConfig(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitConstants(napi_env env);\n",
    'extern "C" napi_value InitConstants(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitCredentials(napi_env env);\n",
    'extern "C" napi_value InitCredentials(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitFsEventWrap(napi_env env);\n",
    'extern "C" napi_value InitFsEventWrap(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitFsDir(napi_env env);\n",
    'extern "C" napi_value InitFsDir(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitZlib(napi_env env);\n",
    'extern "C" napi_value InitZlib(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitIcu(napi_env env);\n",
    'extern "C" napi_value InitIcu(napi_env env);  // or CeeSafe\'s\n')
# zlib: zstd's pledged size is an unsigned long long, which CeeSafe's u64 (uint64_t, an unsigned long here) cannot
# declare without a conflict, so CeeSafe calls it through this.
sub("src/edge_runtime.cc", '#include "edge_async_wrap.h"\n', '''#include "edge_async_wrap.h"

struct ZSTD_CCtx_s;
extern "C" size_t ZSTD_CCtx_setPledgedSrcSize(ZSTD_CCtx_s* cctx, unsigned long long size);
// C, for CeeSafe's zlib.
extern "C" size_t EdgeZstdSetPledgedSrcSize(ZSTD_CCtx_s* cctx, uint64_t size) {
  return ZSTD_CCtx_setPledgedSrcSize(cctx, size);
}
''')
# fs: the descriptors that a worker counts get C names.
sub("src/internal_binding/binding_initializers.h", "napi_value InitFs(napi_env env);\n",
    'extern "C" napi_value InitFs(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_worker_env.h", """void EdgeWorkerEnvAddUnmanagedFd(napi_env env, int fd);
void EdgeWorkerEnvRemoveUnmanagedFd(napi_env env, int fd);
""", """extern "C" void EdgeWorkerEnvAddUnmanagedFd(napi_env env, int fd);
extern "C" void EdgeWorkerEnvRemoveUnmanagedFd(napi_env env, int fd);
""")
for name in ("InitAsyncContextFrame", "InitAsyncWrap", "InitHeapUtils", "InitInternalOnlyV8", "InitSerdes", "InitV8"):
    sub("src/internal_binding/binding_initializers.h", f"napi_value {name}(napi_env env);\n",
        f'extern "C" napi_value {name}(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitPerformance(napi_env env);\n",
    'extern "C" napi_value InitPerformance(napi_env env);  // or CeeSafe\'s\n')
# perf_hooks: the runtime marks Node's milestones through a C function, which the C++ binding takes and ignores (it keeps
# its own times).
sub("src/internal_binding/binding_performance.h", """#include "node_api.h"
""", """#include <stdint.h>

#include "node_api.h"

// A milestone of perf_hooks, at `ns` on uv_hrtime's clock: with a null env the process's (1 TIME_ORIGIN, 3 NODE_START,
// 4 V8_START), with one the env's (2 ENVIRONMENT, 5 LOOP_START, 6 LOOP_EXIT). A C name: binding_performance.cc defines
// it, or CeeSafe does (EDGE_CEESAFE_BINDINGS).
extern "C" void EdgePerformanceMark(napi_env env, uint32_t milestone, uint64_t ns);
""")
p = root / "src/internal_binding/binding_performance.cc"
p.write_text(p.read_text(encoding="utf8") + """
// The runtime's milestones are for CeeSafe's binding; this one keeps its own times.
extern "C" void EdgePerformanceMark(napi_env, uint32_t, uint64_t) {}
""", encoding="utf8")
sub("src/edge_process.h", """#if defined(ENABLE_TRACING)
uint64_t EdgeGetProcessStartTimeNanoseconds();
#endif
""", "uint64_t EdgeGetProcessStartTimeNanoseconds();\n")
sub("src/edge_process.cc", """#if defined(ENABLE_TRACING)
uint64_t EdgeGetProcessStartTimeNanoseconds() {
  return g_process_start_time_ns;
}
#endif
""", """uint64_t EdgeGetProcessStartTimeNanoseconds() {
  return g_process_start_time_ns;
}
""")
sub("src/edge_main.cc", """#include "edge_cli.h"

extern "C" char** uv_setup_args(int argc, char** argv);

int main(int argc, char** argv) {
""", """#include "edge_cli.h"
#include "internal_binding/binding_performance.h"

extern "C" char** uv_setup_args(int argc, char** argv);
extern "C" uint64_t uv_hrtime(void);

int main(int argc, char** argv) {
  EdgePerformanceMark(nullptr, 3, uv_hrtime());  // nodeStart
""")
sub("src/edge_cli.cc", '#include "edge_process.h"\n', '#include "edge_process.h"\n#include "internal_binding/binding_performance.h"\n')
sub("src/edge_cli.cc", """    if (error_out != nullptr) {
      *error_out = "Failed to configure JavaScript runtime";
    }
    return 1;
  }
""", """    if (error_out != nullptr) {
      *error_out = "Failed to configure JavaScript runtime";
    }
    return 1;
  }
  // perf_hooks' time origin, the process's first static, and v8Start.
  EdgePerformanceMark(nullptr, 1, EdgeGetProcessStartTimeNanoseconds());
  EdgePerformanceMark(nullptr, 4, uv_hrtime());
""")
sub("src/edge_environment_runtime.cc", '#include "unofficial_napi.h"\n',
    '#include "unofficial_napi.h"\n#include "internal_binding/binding_performance.h"\n\n#include <uv.h>\n')
sub("src/edge_environment_runtime.cc", "  if (!EdgeEnvironmentAttach(env, config)) return false;\n",
    "  if (!EdgeEnvironmentAttach(env, config)) return false;\n  EdgePerformanceMark(env, 2, uv_hrtime());  // environment\n")
sub("src/edge_runtime.cc", '#include "unofficial_napi.h"\n', '#include "unofficial_napi.h"\n#include "internal_binding/binding_performance.h"\n')
sub("src/edge_runtime.cc", """int RunEventLoopUntilQuiescent(napi_env env, std::string* error_out) {
  uv_loop_t* loop = EdgeGetEnvLoop(env);
  if (loop == nullptr) {
    if (error_out != nullptr) {
      *error_out = "Missing env libuv loop";
    }
    return 1;
  }
""", """// perf_hooks' loopStart and loopExit, around the loop as Node's SpinEventLoop marks them.
// Exit() comes where the loop ends, before 'exit'; a return from inside it marks the exit as it goes.
struct LoopMilestones {
  explicit LoopMilestones(napi_env env) : env(env) { EdgePerformanceMark(env, 5, uv_hrtime()); }
  ~LoopMilestones() { Exit(); }
  void Exit() {
    if (env != nullptr) EdgePerformanceMark(env, 6, uv_hrtime());
    env = nullptr;
  }
  napi_env env;
};

int RunEventLoopUntilQuiescent(napi_env env, std::string* error_out) {
  uv_loop_t* loop = EdgeGetEnvLoop(env);
  if (loop == nullptr) {
    if (error_out != nullptr) {
      *error_out = "Missing env libuv loop";
    }
    return 1;
  }
  LoopMilestones milestones(env);
""")
sub("src/edge_runtime.cc", """  if (!IsProcessExiting(env) && !IsEnvironmentExitRequested(env)) {
    (void)ApplyUnsettledTopLevelAwaitExitCodeIfNeeded(env);
""", """  milestones.Exit();
  if (!IsProcessExiting(env) && !IsEnvironmentExitRequested(env)) {
    (void)ApplyUnsettledTopLevelAwaitExitCodeIfNeeded(env);
""")
sub("src/edge_http_parser.h", "napi_value EdgeInstallHttpParserBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallHttpParserBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_cares_wrap.h", """napi_value EdgeInstallCaresWrapBinding(napi_env env);
void EdgeRunCaresWrapEnvCleanup(napi_env env);
""", """extern "C" napi_value EdgeInstallCaresWrapBinding(napi_env env);  // or CeeSafe's
extern "C" void EdgeRunCaresWrapEnvCleanup(napi_env env);  // or CeeSafe's
""")
# cares_wrap: process.getActiveResourcesInfo() lists getaddrinfo's and getnameinfo's requests, through Edge.js's list.
sub("src/edge_active_resource.h", """void* EdgeRegisterActiveRequest(napi_env env,
""", """extern "C" void* EdgeRegisterActiveRequest(napi_env env,  // C, for CeeSafe
""")
sub("src/edge_active_resource.h", "void EdgeUnregisterActiveRequestToken(napi_env env, void* token);\n",
    'extern "C" void EdgeUnregisterActiveRequestToken(napi_env env, void* token);  // C, for CeeSafe\n')
sub("src/edge_udp_wrap.h", """napi_value EdgeInstallUdpWrapBinding(napi_env env);
napi_value EdgeGetUdpWrapConstructor(napi_env env);
uv_handle_t* EdgeUdpWrapGetHandle(napi_env env, napi_value value);
EdgeUdpSendWrap* EdgeUdpWrapUnwrapSendWrap(napi_env env, napi_value value);
""", """extern "C" napi_value EdgeInstallUdpWrapBinding(napi_env env);  // or CeeSafe's
extern "C" napi_value EdgeGetUdpWrapConstructor(napi_env env);  // or CeeSafe's
extern "C" uv_handle_t* EdgeUdpWrapGetHandle(napi_env env, napi_value value);  // or CeeSafe's
// Absent with CeeSafe's: JSUDPWrap, whose listener only this file's UDPWrap was, then has no SendWrap to finish.
__attribute__((weak)) EdgeUdpSendWrap* EdgeUdpWrapUnwrapSendWrap(napi_env env, napi_value value);
""")
sub("src/edge_js_udp_wrap.cc", "  EdgeUdpSendWrap* req_wrap = EdgeUdpWrapUnwrapSendWrap(env, argv[0]);\n",
    "  EdgeUdpSendWrap* req_wrap =\n"
    "      &EdgeUdpWrapUnwrapSendWrap != nullptr ? EdgeUdpWrapUnwrapSendWrap(env, argv[0]) : nullptr;\n")
# udp_wrap: a UDP is listed among the active handles, through Edge.js's list; send() reads --test-udp-no-try-send.
sub("src/edge_active_resource.h", "void* EdgeRegisterActiveHandle(napi_env env,\n",
    'extern "C" void* EdgeRegisterActiveHandle(napi_env env,  // C, for CeeSafe\n')
sub("src/edge_active_resource.h", "void EdgeUnregisterActiveHandle(napi_env env, void* token);\n",
    'extern "C" void EdgeUnregisterActiveHandle(napi_env env, void* token);  // C, for CeeSafe\n')
sub("src/edge_runtime.h", "bool EdgeExecArgvHasFlag(const char* flag);\n",
    'extern "C" bool EdgeExecArgvHasFlag(const char* flag);  // C, for CeeSafe\n')
# udp_wrap: getAsyncId reads a context's async id, and a send's request is made with the socket's id as its default
# trigger, as Node's DefaultTriggerAsyncIdScope makes it.
sub("src/node_api.cc", """napi_status NAPI_CDECL napi_async_destroy(napi_env env,
""", """// A context's async id, for CeeSafe's AsyncWrap methods.
extern "C" double EdgeNapiAsyncContextId(napi_async_context async_context) {
  return async_context != nullptr ? static_cast<double>(async_context->async_id) : -1;
}

napi_status NAPI_CDECL napi_async_destroy(napi_env env,
""")
sub("src/edge_async_wrap.cc", """int64_t EdgeAsyncWrapDefaultTriggerAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return 0;
  constexpr size_t kExecutionAsyncId = 0;
  constexpr size_t kDefaultTriggerAsyncId = 3;
  if (fields[kDefaultTriggerAsyncId] >= 0) return static_cast<int64_t>(fields[kDefaultTriggerAsyncId]);
  return static_cast<int64_t>(fields[kExecutionAsyncId]);
}
""", """int64_t EdgeAsyncWrapDefaultTriggerAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return 0;
  constexpr size_t kExecutionAsyncId = 0;
  constexpr size_t kDefaultTriggerAsyncId = 3;
  if (fields[kDefaultTriggerAsyncId] >= 0) return static_cast<int64_t>(fields[kDefaultTriggerAsyncId]);
  return static_cast<int64_t>(fields[kExecutionAsyncId]);
}

// Sets the default trigger id and gives the one it replaces, which a second call puts back: Node's
// DefaultTriggerAsyncIdScope, for CeeSafe's bindings.
extern "C" double EdgeAsyncWrapSwapDefaultTriggerAsyncId(napi_env env, double id) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return -1;
  constexpr size_t kDefaultTriggerAsyncId = 3;
  double previous = fields[kDefaultTriggerAsyncId];
  fields[kDefaultTriggerAsyncId] = id;
  return previous;
}

// The async id that the next resource takes: a handle has its id before async_hooks is told of it, as Node's
// AsyncWrap, so what a hook asks of the handle is answered with it.
extern "C" double EdgeAsyncWrapUpcomingAsyncId(napi_env env) {
  double* fields = GetAsyncIdFields(env);
  if (fields == nullptr) return -1;
  constexpr size_t kAsyncIdCounter = 2;
  return fields[kAsyncIdCounter] + 1;
}
""")
# http_parser: Node's parser runs its callbacks in an InternalCallbackScope that skips the task queues
# (kSkipTaskQueues), which N-API cannot ask for: this closes a callback scope as napi_close_callback_scope does,
# without the queues.
sub("src/node_api.cc", """void ExitAsyncContextScope(napi_env env,
                           napi_async_context async_context,
                           bool failed) {""", """void ExitAsyncContextScope(napi_env env,
                           napi_async_context async_context,
                           bool failed,
                           bool skip_task_queues = false) {""")
sub("src/node_api.cc", """  if (failed || callback_scope_depth != 0 || HasPendingException(env)) {
    EdgeCallbackTrace(env,""", """  if (failed || skip_task_queues || callback_scope_depth != 0 || HasPendingException(env)) {
    EdgeCallbackTrace(env,""")
sub("src/node_api.cc", """napi_status NAPI_CDECL napi_close_callback_scope(napi_env env, napi_callback_scope scope) {
  if (!CheckEnv(env) || scope == nullptr) return napi_invalid_arg;""", """static napi_status CloseCallbackScope(napi_env env, napi_callback_scope scope, bool skip_task_queues);

napi_status NAPI_CDECL napi_close_callback_scope(napi_env env, napi_callback_scope scope) {
  return CloseCallbackScope(env, scope, false);
}

// C, for CeeSafe's http_parser: Node's InternalCallbackScope::kSkipTaskQueues.
extern "C" napi_status EdgeCloseCallbackScopeSkipTaskQueues(napi_env env, napi_callback_scope scope) {
  return CloseCallbackScope(env, scope, true);
}

static napi_status CloseCallbackScope(napi_env env, napi_callback_scope scope, bool skip_task_queues) {
  if (!CheckEnv(env) || scope == nullptr) return napi_invalid_arg;""")
sub("src/node_api.cc", "    ExitAsyncContextScope(env, scope->async_context, HasPendingException(env));\n",
    "    ExitAsyncContextScope(env, scope->async_context, HasPendingException(env), skip_task_queues);\n")
# N-API: a context's callbacks run in the async context frame (AsyncLocalStorage's store) of the time napi_async_init
# made it, and the caller's is put back as the scope closes: napi_make_callback's and an async work's, as Node's, and a
# callback scope's too, through which CeeSafe's bindings call back as Node's MakeCallback does (Node's
# napi_open_callback_scope runs with no store). Edge.js's kept the caller's.
sub("src/edge_async_wrap.h", "void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id);\n",
    "void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id);\n"
    "void* EdgeAsyncWrapHoldFrame(napi_env env);\n"
    "void EdgeAsyncWrapLetFrameGo(napi_env env, void* frame);\n"
    "napi_value EdgeAsyncWrapEnterContextFrame(napi_env env, void* frame);\n"
    "void EdgeAsyncWrapRestoreContextFrame(napi_env env, napi_value prior);\n")
sub("src/edge_async_wrap.cc", """void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id) {
""", """// The frame that is current, for a resource that begins; EdgeAsyncWrapLetFrameGo gives it back. Null for none.
void* EdgeAsyncWrapHoldFrame(napi_env env) {
  napi_value frame = GetCurrentAsyncContextFrame(env);
  napi_ref ref = nullptr;
  if (frame == nullptr || napi_create_reference(env, frame, 1, &ref) != napi_ok) return nullptr;
  return ref;
}

void EdgeAsyncWrapLetFrameGo(napi_env env, void* frame) {
  if (frame != nullptr) (void)napi_delete_reference(env, static_cast<napi_ref>(frame));
}

// Makes a resource's frame the current one, and gives the one it replaces.
napi_value EdgeAsyncWrapEnterContextFrame(napi_env env, void* frame) {
  napi_value prior = GetCurrentAsyncContextFrame(env);
  napi_value value = nullptr;
  if (frame != nullptr) (void)napi_get_reference_value(env, static_cast<napi_ref>(frame), &value);
  SetCurrentAsyncContextFrame(env, value);
  return prior;
}

void EdgeAsyncWrapRestoreContextFrame(napi_env env, napi_value prior) {
  SetCurrentAsyncContextFrame(env, prior);
}

void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id) {
""")
sub("src/node_api.cc", """  bool externally_managed_resource = false;
  bool destroyed = false;
};""", """  bool externally_managed_resource = false;
  bool destroyed = false;
  void* frame = nullptr;
};""")
sub("src/node_api.cc", "  async_context->externally_managed_resource = externally_managed_resource;\n",
    "  async_context->externally_managed_resource = externally_managed_resource;\n"
    "  async_context->frame = EdgeAsyncWrapHoldFrame(env);\n")
sub("src/node_api.cc", """  ResetReference(env, &async_context->resource_ref);
}
""", """  ResetReference(env, &async_context->resource_ref);
  EdgeAsyncWrapLetFrameGo(env, std::exchange(async_context->frame, nullptr));
}
""")
for left in ("  if (status != napi_ok) {\n    delete async_context;\n    return status;\n  }\n\n  const uint32_t initial",
             "  if (status != napi_ok) {\n    delete async_context;\n    return status;\n  }\n\n  EdgeAsyncWrapEmitInitString(env,"):
    sub("src/node_api.cc", left, left.replace("    delete async_context;\n",
        "    EdgeAsyncWrapLetFrameGo(env, async_context->frame);\n    delete async_context;\n"))
sub("src/node_api.cc", """                           bool skip_task_queues = false) {""", """                           bool skip_task_queues = false,
                           bool restore_frame = false,
                           napi_value prior_frame = nullptr) {""")
sub("src/node_api.cc", """  (void)EdgeAsyncWrapPopContext(env, async_context->async_id);

  size_t callback_scope_depth = 0;""", """  (void)EdgeAsyncWrapPopContext(env, async_context->async_id);
  if (restore_frame) EdgeAsyncWrapRestoreContextFrame(env, prior_frame);

  size_t callback_scope_depth = 0;""")
sub("src/node_api.cc", """    const napi_status scope_status = EnterAsyncContextScope(env, async_context);
    if (scope_status != napi_ok) return scope_status;

    call_status =
        EdgeCallCallbackWithDomain(env, recv, func, argc, const_cast<napi_value*>(argv), result);
    const bool failed = (call_status != napi_ok) || HasPendingException(env);
    ExitAsyncContextScope(env, async_context, failed);""", """    napi_value prior_frame = EdgeAsyncWrapEnterContextFrame(env, async_context->frame);
    const napi_status scope_status = EnterAsyncContextScope(env, async_context);
    if (scope_status != napi_ok) {
      EdgeAsyncWrapRestoreContextFrame(env, prior_frame);
      return scope_status;
    }

    call_status =
        EdgeCallCallbackWithDomain(env, recv, func, argc, const_cast<napi_value*>(argv), result);
    const bool failed = (call_status != napi_ok) || HasPendingException(env);
    ExitAsyncContextScope(env, async_context, failed, false, true, prior_frame);""")
sub("src/node_api.cc", """struct napi_callback_scope__ {
  napi_env env = nullptr;
  napi_async_context async_context = nullptr;
  bool entered = false;
};""", """struct napi_callback_scope__ {
  napi_env env = nullptr;
  napi_async_context async_context = nullptr;
  bool entered = false;
  napi_ref prior_frame = nullptr;
};""")
sub("src/node_api.cc", """  scope->env = env;
  scope->async_context = context;
  const napi_status status = EnterAsyncContextScope(env, context);
  if (status != napi_ok) {
    delete scope;
    return status;
  }""", """  scope->env = env;
  scope->async_context = context;
  napi_value prior_frame = EdgeAsyncWrapEnterContextFrame(env, context->frame);
  const napi_status status = EnterAsyncContextScope(env, context);
  if (status != napi_ok) {
    EdgeAsyncWrapRestoreContextFrame(env, prior_frame);
    delete scope;
    return status;
  }
  if (prior_frame != nullptr) (void)napi_create_reference(env, prior_frame, 1, &scope->prior_frame);""")
sub("src/node_api.cc", """  if (scope->entered) {
    ExitAsyncContextScope(env, scope->async_context, HasPendingException(env), skip_task_queues);
  }""", """  if (scope->entered) {
    napi_value prior_frame = nullptr;
    if (scope->prior_frame != nullptr) {
      (void)napi_get_reference_value(env, scope->prior_frame, &prior_frame);
      (void)napi_delete_reference(env, scope->prior_frame);
      scope->prior_frame = nullptr;
    }
    ExitAsyncContextScope(env, scope->async_context, HasPendingException(env), skip_task_queues, true, prior_frame);
  }""")
sub("src/node_api.cc", """    const napi_status scope_status = EnterAsyncContextScope(work->env, work->async_context);
    const bool scope_entered = (scope_status == napi_ok);
    work->complete(work->env, napi_status_code, work->data);
    if (scope_entered) {
      ExitAsyncContextScope(work->env, work->async_context, HasPendingException(work->env));
    }""", """    napi_value prior_frame = EdgeAsyncWrapEnterContextFrame(work->env, work->async_context->frame);
    const napi_status scope_status = EnterAsyncContextScope(work->env, work->async_context);
    const bool scope_entered = (scope_status == napi_ok);
    if (!scope_entered) EdgeAsyncWrapRestoreContextFrame(work->env, prior_frame);
    work->complete(work->env, napi_status_code, work->data);
    if (scope_entered) {
      ExitAsyncContextScope(work->env, work->async_context, HasPendingException(work->env), false, true, prior_frame);
    }""")
# http_parser: consume() makes the parser a listener of the stream, as Node's StreamBase::PushStreamListener does. Its
# reads go to C, into a read buffer of 64 KiB that the thread's parsers share, as Node's env's do, or into one of their
# own while that is in use; a read error goes on to the listener before it, as Node's PassReadErrorToPreviousListener.
# A closed stream lets its listeners go, and the consumer knows it is no longer consumed. A consumer released during a
# read is freed after it.
p = root / "src/edge_stream_base.cc"
p.write_text(p.read_text(encoding="utf8") + """
namespace {

struct CeeSafeConsumer {
  EdgeStreamListener listener{};
  EdgeStreamBase* base = nullptr;
  void* data = nullptr;
  void (*on_read)(void* data, const char* bytes, size_t length) = nullptr;
  int depth = 0;
  bool released = false;
};

struct CeeSafeReadBuffer {
  char* data = nullptr;
  bool in_use = false;
  ~CeeSafeReadBuffer() { free(data); }
};

thread_local CeeSafeReadBuffer g_ceesafe_read_buffer;
constexpr size_t kCeeSafeReadBufferSize = 64 * 1024;

bool CeeSafeConsumerAlloc(EdgeStreamListener* listener, size_t suggested_size, uv_buf_t* out) {
  CeeSafeReadBuffer& shared = g_ceesafe_read_buffer;
  if (!shared.in_use) {
    if (shared.data == nullptr) shared.data = static_cast<char*>(malloc(kCeeSafeReadBufferSize));
    if (shared.data != nullptr) {
      shared.in_use = true;
      *out = uv_buf_init(shared.data, static_cast<unsigned int>(kCeeSafeReadBufferSize));
      return true;
    }
  }
  char* data = static_cast<char*>(malloc(suggested_size));
  if (data == nullptr) return false;
  *out = uv_buf_init(data, static_cast<unsigned int>(suggested_size));
  return true;
}

void CeeSafeReleaseReadBuffer(char* data) {
  if (data == nullptr) return;
  if (data == g_ceesafe_read_buffer.data) {
    g_ceesafe_read_buffer.in_use = false;
  } else {
    free(data);
  }
}

bool CeeSafeConsumerRead(EdgeStreamListener* listener, ssize_t nread, const uv_buf_t* buf) {
  auto* consumer = static_cast<CeeSafeConsumer*>(listener->data);
  char* data = buf != nullptr ? buf->base : nullptr;
  if (nread < 0) {
    CeeSafeReleaseReadBuffer(data);
    return false;
  }
  if (nread > 0 && data != nullptr && !consumer->released && consumer->on_read != nullptr) {
    consumer->depth++;
    consumer->on_read(consumer->data, data, static_cast<size_t>(nread));
    consumer->depth--;
  }
  CeeSafeReleaseReadBuffer(data);
  if (consumer->depth == 0 && consumer->released) delete consumer;
  return true;
}

// Whether the consumer is in its stream's list still: the stream's own listener is before it there. A stream that goes
// once no JavaScript may run clears that, and tells nobody.
bool CeeSafeConsumerListed(const CeeSafeConsumer* consumer) {
  return consumer->base != nullptr && consumer->listener.previous != nullptr;
}

void CeeSafeConsumerClose(EdgeStreamListener* listener) {
  static_cast<CeeSafeConsumer*>(listener->data)->base = nullptr;
}

}  // namespace

// C, for CeeSafe's http_parser: the stream `handle` gives its reads to `on_read(data, ...)`; null if it is not a stream.
extern "C" void* EdgeStreamConsume(napi_env env,
                                   napi_value handle,
                                   void* data,
                                   void (*on_read)(void* data, const char* bytes, size_t length)) {
  EdgeStreamBase* base = EdgeStreamBaseFromValue(env, handle);
  if (base == nullptr) return nullptr;
  auto* consumer = new (std::nothrow) CeeSafeConsumer();
  if (consumer == nullptr) return nullptr;
  consumer->listener.env = env;
  consumer->listener.on_alloc = CeeSafeConsumerAlloc;
  consumer->listener.on_read = CeeSafeConsumerRead;
  consumer->listener.on_close = CeeSafeConsumerClose;
  consumer->listener.data = consumer;
  consumer->base = base;
  consumer->data = data;
  consumer->on_read = on_read;
  if (!EdgeStreamBasePushListener(base, &consumer->listener)) {
    delete consumer;
    return nullptr;
  }
  return consumer;
}

// Whether the stream still has the consumer: false once it has closed.
extern "C" bool EdgeStreamConsumed(void* token) {
  return token != nullptr && CeeSafeConsumerListed(static_cast<CeeSafeConsumer*>(token));
}

// Takes the consumer off its stream, if that is still open, and frees it, at once or after the read it is in.
extern "C" void EdgeStreamUnconsume(void* token) {
  auto* consumer = static_cast<CeeSafeConsumer*>(token);
  if (consumer == nullptr || consumer->released) return;
  consumer->released = true;
  if (CeeSafeConsumerListed(consumer)) (void)EdgeStreamBaseRemoveListener(consumer->base, &consumer->listener);
  consumer->base = nullptr;
  if (consumer->depth == 0) delete consumer;
}
""", encoding="utf8")
# tty_wrap, pipe_wrap and tcp_wrap: the TTY, Pipe and TCP classes are CeeSafe's, with Node's prototypes, over Edge.js's
# stream base.
# A stream made here has the base, for its list of listeners, and the handle's memory; CeeSafe makes the handle in it,
# and the handle's life is CeeSafe's: its states, its async resource, its place among the active handles and its
# closing. The stream is freed with CeeSafe's state of the handle.
# Three of the base's own answers are made Node's: among the active resources a TTY is "TTYWrap" and a pipe that is a
# server "PipeWrap", as every pipe; and a write of nothing is done at once, with no request.
# And a handle that has closed lets go of its onread and its read buffer, as Node's wrap is gone by then.
# A handle's close callback stays the object's once it has run, under the symbol, as Node leaves it.
sub("src/edge_stream_base.cc", """      base->env, base->async_id, self, self, callback, 0, nullptr, &ignored, kEdgeMakeCallbackNone);
  napi_value undefined = EdgeStreamBaseUndefined(base->env);
  SetPropertyIfPresent(base->env, self, symbol, undefined);
}
""", """      base->env, base->async_id, self, self, callback, 0, nullptr, &ignored, kEdgeMakeCallbackNone);
}
""")
sub("src/edge_stream_base.cc", """  MaybeCallHandleOnClose(base);

  if (!base->destroy_notified) {
""", """  MaybeCallHandleOnClose(base);
  DeleteOnReadRefs(base);

  if (!base->destroy_notified) {
""")
sub("src/edge_stream_base.cc", """  if (type != napi_function) {
    return EdgeStreamBaseUndefined(base->env);
  }

  DeleteRefIfPresent(base->env, &base->onread_ref);
  napi_create_reference(base->env, value, 1, &base->onread_ref);
""", """  if (type != napi_function) {
    return EdgeStreamBaseUndefined(base->env);
  }

  DeleteRefIfPresent(base->env, &base->onread_ref);
  if (base->closed && !base->close_callback_active) return EdgeStreamBaseUndefined(base->env);
  napi_create_reference(base->env, value, 1, &base->onread_ref);
""")
sub("src/edge_stream_base.cc", """    case kEdgeProviderPipeServerWrap:
      return "PipeServerWrap";
""", """    case kEdgeProviderPipeServerWrap:
      return "PipeWrap";
""")
sub("src/edge_stream_base.cc", """    case kEdgeProviderTlsWrap:
      return "TLSWrap";
""", """    case kEdgeProviderTlsWrap:
      return "TLSWrap";
    case kEdgeProviderTtyWrap:
      return "TTYWrap";
""")
# What a tick throws when it runs after an immediate, or a timer, is left pending for the loop to give to the process
# once libuv's step is over. The loop did so after the steps that do not wait, and not after the ones that do: the
# next step then began with the exception pending, and the first callback of it, a read's, ended at once with that
# exception and with nothing done, so what was read was lost.
sub("src/edge_runtime.cc", """          (void)RunUvOnceWithDeadline(loop, remaining_ms);
""", """          (void)RunUvOnceWithDeadline(loop, remaining_ms);
          async_status = HandlePendingExceptionAfterLoopStep(env, error_out);
          if (async_status >= 0) {
            return async_status;
          }
""")
sub("src/edge_runtime.cc", """        (void)RunUvOnceWithDeadline(loop, 1);
""", """        (void)RunUvOnceWithDeadline(loop, 1);
        async_status = HandlePendingExceptionAfterLoopStep(env, error_out);
        if (async_status >= 0) {
          return async_status;
        }
""")
# A request's `error` is set when there is a message for it, as Node's, and is not made undefined otherwise.
sub("src/edge_stream_base.cc", """  napi_value undefined = nullptr;
  if (napi_get_undefined(env, &undefined) == napi_ok && undefined != nullptr) {
    napi_set_named_property(env, req_obj, "error", undefined);
  }
}
""", """}
""")
p = root / "src/edge_stream_base.cc"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + r"""

#include "edge_udp_wrap.h"
#include "unofficial_napi.h"

// CeeSafe's writeBuffer, for a write that Edge.js's C++ makes to one of these streams.
extern "C" int32_t EdgeCeeStreamWriteDirect(napi_env env, napi_value handle, napi_value req, napi_value payload,
                                            bool* waits);
// CeeSafe's reading of the stream whose object is `wrapper`: stops it (0) or starts it (1), with libuv's answer.
extern "C" int32_t EdgeCeeStreamReadFor(napi_env env, napi_value wrapper, int32_t how);
// CeeSafe's shutdown, for one of a consumer of the stream.
extern "C" int32_t EdgeCeeStreamShutdownDirect(napi_env env, napi_value wrapper, napi_value req);

namespace {

// A stream whose JavaScript class is CeeSafe's: with a libuv handle, or without one: a stream in JavaScript (kind 6), a
// file (7), or TLS over another of these (8).
// The base is first, so the stream and its base are one address.
struct CeeSafeStream {
  EdgeStreamBase base{};
  union {
    uv_handle_t handle;
    uv_stream_t stream;
    uv_tty_t tty;
    uv_pipe_t pipe;
    uv_tcp_t tcp;
  } uv;
  int32_t kind = 0;
  // CeeSafe says the handle is made and open, until it has closed.
  bool open = false;
};

constexpr int32_t kCeeSafeStreamInJs = 6;
constexpr int32_t kCeeSafeStreamFile = 7;
constexpr int32_t kCeeSafeStreamHttp2 = 9;
constexpr int32_t kCeeSafeStreamSnapshot = 10;

CeeSafeStream* CeeSafeStreamOf(void* stream) {
  return static_cast<CeeSafeStream*>(stream);
}

CeeSafeStream* CeeSafeStreamOfBase(EdgeStreamBase* base) {
  return base == nullptr ? nullptr
      : reinterpret_cast<CeeSafeStream*>(reinterpret_cast<char*>(base) - offsetof(CeeSafeStream, base));
}

uv_handle_t* CeeSafeStreamGetHandle(EdgeStreamBase* base) {
  auto* stream = CeeSafeStreamOfBase(base);
  return stream != nullptr && stream->open ? &stream->uv.handle : nullptr;
}

uv_stream_t* CeeSafeStreamGetStream(EdgeStreamBase* base) {
  auto* stream = CeeSafeStreamOfBase(base);
  return stream != nullptr && stream->open ? &stream->uv.stream : nullptr;
}

// Reading that Edge.js's C++ starts and stops on a stream it consumes (a stream pipe's calls come so too): CeeSafe's, where a
// stream that reads already is no error to it, as with the C++ handles.
int CeeSafeStreamOpRead(EdgeStreamBase* base, int32_t how) {
  auto* self = CeeSafeStreamOfBase(base);
  if (self == nullptr || base->env == nullptr || base->closing || base->closed) return UV_EINVAL;
  if (!self->open && self->kind < kCeeSafeStreamInJs) return UV_EINVAL;
  edge::HandleScope scope(base->env);
  if (!scope.is_open()) return UV_EINVAL;
  return EdgeCeeStreamReadFor(base->env, EdgeStreamBaseGetWrapper(base), how);
}

int CeeSafeStreamOpReadStart(EdgeStreamBase* base) {
  return CeeSafeStreamOpRead(base, 1);
}

int CeeSafeStreamOpReadStop(EdgeStreamBase* base) {
  return CeeSafeStreamOpRead(base, 0);
}

// A write that a consumer makes to a stream (a stream pipe): CeeSafe's, as the
// handle's own writeBuffer.
int CeeSafeStreamOpWriteBuffer(EdgeStreamBase* base, napi_value req_obj, napi_value payload, bool* async_out) {
  if (async_out != nullptr) *async_out = false;
  if (base == nullptr || base->env == nullptr) return UV_EBADF;
  return EdgeCeeStreamWriteDirect(base->env, EdgeStreamBaseGetWrapper(base), req_obj, payload, async_out);
}

int CeeSafeStreamOpShutdown(EdgeStreamBase* base, napi_value req_obj) {
  if (base == nullptr || base->env == nullptr) return UV_EBADF;
  return EdgeCeeStreamShutdownDirect(base->env, EdgeStreamBaseGetWrapper(base), req_obj);
}

// No close and no destroy: the base does not close these streams, nor free them.
const EdgeStreamBaseOps kCeeSafeStreamOps = {
    CeeSafeStreamGetHandle,
    CeeSafeStreamGetStream,
    nullptr,
    nullptr,
    nullptr,
    CeeSafeStreamOpReadStart,
    CeeSafeStreamOpReadStop,
    CeeSafeStreamOpShutdown,
    CeeSafeStreamOpWriteBuffer,
};

// The libuv handle of a handle's object, to send over a pipe made for IPC; null when the object is no open handle.
uv_stream_t* CeeSafeStreamSendHandle(napi_env env, napi_value value) {
  uv_stream_t* stream = EdgeStreamBaseGetLibuvStream(env, value);
  if (stream != nullptr) return stream;
  return reinterpret_cast<uv_stream_t*>(EdgeUdpWrapGetHandle(env, value));
}

}  // namespace

// Makes a stream for a handle of the kind: 0 a TTY, 1 a pipe, 2 a pipe that is a server, 3 a pipe made for IPC, 4 a TCP
// socket, 5 a TCP server, 6 a stream in JavaScript, 7 a file, 8 TLS, 9 one of an HTTP/2 session. Its handle's memory is zeroed, for CeeSafe to make the
// handle in, and its list of listeners is CeeSafe's to make. The base is set up here
// and not by EdgeStreamBaseInit, which takes an async id: the handle's async resource is CeeSafe's.
extern "C" void* EdgeCeeStreamNew(napi_env env, int32_t kind) {
  if (env == nullptr || kind < 0 || kind > kCeeSafeStreamSnapshot) return nullptr;
  auto* stream = new (std::nothrow) CeeSafeStream();
  if (stream == nullptr) return nullptr;
  std::memset(&stream->uv, 0, sizeof(stream->uv));
  stream->kind = kind;
  EdgeStreamBase* base = &stream->base;
  base->env = env;
  base->ops = &kCeeSafeStreamOps;
  base->provider_type = kind == 0 ? kEdgeProviderTtyWrap
      : kind == 2 ? kEdgeProviderPipeServerWrap
      : kind == 4 ? kEdgeProviderTcpWrap
      : kind == 5 ? kEdgeProviderTcpServerWrap
      : kind == kCeeSafeStreamInJs ? kEdgeProviderJsStream
      : kind == kCeeSafeStreamFile || kind >= kCeeSafeStreamHttp2 ? kEdgeProviderNone
      : kind > kCeeSafeStreamFile ? kEdgeProviderTlsWrap
      : kEdgeProviderPipeWrap;
  return stream;
}

// The stream's list of listeners (0), its own listener, last in the list (1), and its listener for a buffer of the user's
// (2), for CeeSafe, whose they are.
extern "C" void* EdgeCeeStreamPart(void* stream, int32_t part) {
  auto* self = CeeSafeStreamOf(stream);
  if (self == nullptr) return nullptr;
  if (part == 0) return &self->base.listener_state;
  return part == 1 ? &self->base.default_listener : &self->base.user_buffer_listener;
}

// The stream's object; null once it is being collected.
extern "C" napi_value EdgeCeeStreamWrapper(void* stream) {
  return stream != nullptr ? EdgeStreamBaseGetWrapper(&CeeSafeStreamOf(stream)->base) : nullptr;
}

// The room of a read that no listener took goes back to where it came from: the parsers' shared buffer is theirs, and any
// other room is malloc's, a listener's or the caller's own.
extern "C" void EdgeCeeStreamRoomBack(EdgeStreamListener* from, char* room) {
  if (from != nullptr && from->on_alloc == CeeSafeConsumerAlloc) {
    CeeSafeReleaseReadBuffer(room);
    return;
  }
  free(room);
}

extern "C" napi_value EdgeCeePrivateSymbol(napi_env env, const char* description) {
  napi_value symbol = nullptr;
  if (unofficial_napi_create_private_symbol(env, description, NAPI_AUTO_LENGTH, &symbol) != napi_ok) return nullptr;
  return symbol;
}

// Whether the env is going: its cleanup has started, or is over and its environment gone, when the last of its objects
// are finalized.
extern "C" bool EdgeCeeEnvCleanupStarted(napi_env env) {
  return EdgeEnvironmentGet(env) == nullptr || EdgeStreamBaseEnvCleanupStarted(env);
}

extern "C" uv_stream_t* EdgeCeeStreamHandle(void* stream) {
  return stream != nullptr ? &CeeSafeStreamOf(stream)->uv.stream : nullptr;
}

// Gives the stream its object, which it does not keep alive: Edge.js's C++ reaches the handle's methods through it.
extern "C" bool EdgeCeeStreamAttach(void* stream, napi_value wrapper) {
  auto* self = CeeSafeStreamOf(stream);
  if (self == nullptr || wrapper == nullptr || self->base.wrapper_ref != nullptr) return false;
  napi_ref ref = nullptr;
  if (napi_create_reference(self->base.env, wrapper, 0, &ref) != napi_ok || ref == nullptr) return false;
  self->base.wrapper_ref = ref;
  return true;
}

// The object is being collected: the stream has none from now.
extern "C" void EdgeCeeStreamForgot(void* stream) {
  auto* self = CeeSafeStreamOf(stream);
  if (self == nullptr) return;
  self->base.finalized = true;
  DeleteRefIfPresent(self->base.env, &self->base.wrapper_ref);
}

// CeeSafe says where the handle is, for Edge.js's C++ that reads the stream or writes to it: made and open, closing,
// and closed, which the stream's listeners are told, and which lets them go.
extern "C" void EdgeCeeStreamOpened(void* stream) {
  if (stream != nullptr) CeeSafeStreamOf(stream)->open = true;
}

extern "C" void EdgeCeeStreamClosing(void* stream) {
  if (stream != nullptr) CeeSafeStreamOf(stream)->base.closing = true;
}

extern "C" void EdgeCeeStreamClosed(void* stream) {
  auto* self = CeeSafeStreamOf(stream);
  if (self == nullptr) return;
  self->open = false;
  self->base.closing = false;
  self->base.closed = true;
  EdgeStreamNotifyClosed(&self->base.listener_state);
}

// CeeSafe's state of the handle is freed, and the stream with it.
extern "C" void EdgeCeeStreamFree(void* stream) {
  auto* self = CeeSafeStreamOf(stream);
  if (self == nullptr) return;
  DeleteRefIfPresent(self->base.env, &self->base.wrapper_ref);
  delete self;
}

extern "C" EdgeStreamBase* EdgeCeeStreamBase(void* stream) {
  return stream != nullptr ? &CeeSafeStreamOf(stream)->base : nullptr;
}

// The writing is CeeSafe's. It asks for the libuv handle of an object to send.
extern "C" uv_stream_t* EdgeCeeStreamSendHandle(napi_env env, napi_value value) {
  return env != nullptr && value != nullptr ? CeeSafeStreamSendHandle(env, value) : nullptr;
}

extern "C" napi_value EdgeCeeStreamExternal(void* stream) {
  return EdgeStreamBaseGetExternal(EdgeCeeStreamBase(stream));
}
""", encoding="utf8")
# The list of a stream's listeners is CeeSafe's, with js_stream and stream_pipe, by these names.
p = root / "src/edge_stream_listener.h"
text = p.read_text(encoding="utf8")
a, b = "void EdgeInitStreamListenerState(", "\n#endif  // EDGE_STREAM_LISTENER_H_"
assert text.count(a) == 1 and text.count(b) == 1
text = text.replace(a, 'extern "C" {  // C, for CeeSafe\n' + a).replace(b, "}  // extern \"C\"\n" + b)
p.write_text(text, encoding="utf8")
sub("src/edge_environment.h", """bool EdgeEnvironmentCanCallIntoJs(napi_env env);
""", """extern "C" bool EdgeEnvironmentCanCallIntoJs(napi_env env);  // C, for CeeSafe
""")
for line in ("bool EdgeStreamBasePushListener(EdgeStreamBase* base, EdgeStreamListener* listener);\n",
             "bool EdgeStreamBaseRemoveListener(EdgeStreamBase* base, EdgeStreamListener* listener);\n",
             "EdgeStreamBase* EdgeStreamBaseFromValue(napi_env env, napi_value value);\n",
             "int EdgeStreamBaseReadStart(EdgeStreamBase* base);\n",
             "int EdgeStreamBaseReadStop(EdgeStreamBase* base);\n",
             "int EdgeStreamBaseShutdownDirect(EdgeStreamBase* base, napi_value req_obj);\n",
             "int EdgeStreamBaseWriteBufferDirect(EdgeStreamBase* base,\n"):
    sub("src/edge_stream_base.h", line, 'extern "C" ' + line)
sub("src/edge_js_stream.h", """napi_value EdgeInstallJsStreamBinding(napi_env env);
int EdgeJsStreamWriteBuffer(EdgeStreamBase* base,
                           napi_value req_obj,
                           napi_value payload,
                           bool* async_out);
""", """extern "C" napi_value EdgeInstallJsStreamBinding(napi_env env);  // C, for CeeSafe
""")
sub("src/edge_stream_base.cc", """  if (base->provider_type == kEdgeProviderJsStream) {
    return EdgeJsStreamWriteBuffer(base, req_obj, payload, async_out);
  }

""", "")
# A stream that goes with its object says so to its listeners, which would go on with it otherwise; not at the env's
# teardown, when some of them are gone.
sub("src/edge_stream_base.cc", """  if (handle == nullptr) {
    StreamBaseDetach(base);
    if (base->active_handle_token != nullptr) {
""", """  if (handle == nullptr) {
    if (EdgeEnvironmentGet(base->env) != nullptr && !EdgeEnvironmentCleanupStarted(base->env)) {
      EdgeStreamNotifyClosed(&base->listener_state);
    }
    StreamBaseDetach(base);
    if (base->active_handle_token != nullptr) {
""")
sub("src/internal_binding/binding_initializers.h", "napi_value InitStreamPipe(napi_env env);\n",
    'extern "C" napi_value InitStreamPipe(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitHttp2(napi_env env);\n",
    'extern "C" napi_value InitHttp2(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_pipe_wrap.h", """napi_value EdgeInstallPipeWrapBinding(napi_env env);
uv_stream_t* EdgePipeWrapGetStream(napi_env env, napi_value value);
EdgeStreamBase* EdgePipeWrapGetStreamBase(napi_env env, napi_value value);
bool EdgePipeWrapPushStreamListener(uv_stream_t* stream, EdgeStreamListener* listener);
bool EdgePipeWrapRemoveStreamListener(uv_stream_t* stream, EdgeStreamListener* listener);
""", """extern "C" napi_value EdgeInstallPipeWrapBinding(napi_env env);  // C, for CeeSafe
extern "C" napi_value EdgeGetPipeWrapConstructor(napi_env env);
extern "C" uv_stream_t* EdgePipeWrapGetStream(napi_env env, napi_value value);
extern "C" EdgeStreamBase* EdgePipeWrapGetStreamBase(napi_env env, napi_value value);
""")
sub("src/edge_tcp_wrap.h", """napi_value EdgeInstallTcpWrapBinding(napi_env env);
napi_value EdgeGetTcpWrapConstructor(napi_env env);
uv_stream_t* EdgeTcpWrapGetStream(napi_env env, napi_value value);
EdgeStreamBase* EdgeTcpWrapGetStreamBase(napi_env env, napi_value value);
bool EdgeTcpWrapPushStreamListener(uv_stream_t* stream, EdgeStreamListener* listener);
bool EdgeTcpWrapRemoveStreamListener(uv_stream_t* stream, EdgeStreamListener* listener);
""", """extern "C" napi_value EdgeInstallTcpWrapBinding(napi_env env);  // C, for CeeSafe
extern "C" napi_value EdgeGetTcpWrapConstructor(napi_env env);
extern "C" uv_stream_t* EdgeTcpWrapGetStream(napi_env env, napi_value value);
extern "C" EdgeStreamBase* EdgeTcpWrapGetStreamBase(napi_env env, napi_value value);
""")
# stream_wrap: the write and shutdown requests and streamBaseState are CeeSafe's; Edge.js's C++ streams go on making
# their requests through these, which get C names.
sub("src/edge_stream_wrap.h", """napi_value EdgeInstallStreamWrapBinding(napi_env env);
int32_t* EdgeGetStreamBaseState(napi_env env);
napi_value EdgeCreateStreamReqObject(napi_env env);

int64_t EdgeStreamReqGetAsyncId(napi_env env, napi_value req_obj);
int32_t EdgeStreamReqGetProviderType(napi_env env, napi_value req_obj);
void EdgeStreamReqActivate(napi_env env,
                          napi_value req_obj,
                          int32_t provider_type,
                          int64_t trigger_async_id);
void EdgeStreamReqMarkDone(napi_env env, napi_value req_obj);
""", """extern "C" {  // C, for CeeSafe
napi_value EdgeInstallStreamWrapBinding(napi_env env);
// The numbers as they are now: written at once, and the address not kept.
int32_t* EdgeGetStreamBaseState(napi_env env);
napi_value EdgeCreateStreamReqObject(napi_env env);

int64_t EdgeStreamReqGetAsyncId(napi_env env, napi_value req_obj);
int32_t EdgeStreamReqGetProviderType(napi_env env, napi_value req_obj);
void EdgeStreamReqActivate(napi_env env,
                          napi_value req_obj,
                          int32_t provider_type,
                          int64_t trigger_async_id);
void EdgeStreamReqMarkDone(napi_env env, napi_value req_obj);
}
""")
# TLS is CeeSafe's.
sub("src/edge_tls_wrap.h", "napi_value EdgeInstallTlsWrapBinding(napi_env env);\n",
    "extern \"C\" napi_value EdgeInstallTlsWrapBinding(napi_env env);  // C, for CeeSafe\n")
# process.env: Node's object, made by an extension of the V8 provider's, which messages can have a copy of; a Proxy cannot be
# sent. The other providers keep the Proxy.
sub("src/edge_environment.h", "  std::map<std::string, std::string> snapshot_env_vars() const;\n",
    "  std::map<std::string, std::string> snapshot_env_vars() const;\n"
    "  bool local_env_var(const std::string& key, std::string* value) const;\n")
sub("src/edge_environment.cc", "std::map<std::string, std::string> Environment::snapshot_env_vars() const {\n",
    """bool Environment::local_env_var(const std::string& key, std::string* value) const {
  std::lock_guard<std::mutex> lock(mutex_);
  auto it = config_.env_vars.find(key);
  if (it == config_.env_vars.end()) return false;
  *value = it->second;
  return true;
}

std::map<std::string, std::string> Environment::snapshot_env_vars() const {
""")
sub("src/edge_process.cc", """  const std::map<std::string, std::string> entries = EdgeWorkerEnvSnapshotEnvVars(env);
  auto it = entries.find(key);
  if (it == entries.end()) return false;
  *out = it->second;
  return true;
""", """  auto* environment = EdgeEnvironmentGet(env);
  return environment != nullptr && environment->local_env_var(key, out);
""")
sub("src/edge_process.cc", """napi_value CreateProcessEnvObject(napi_env env) {
""", """// Where process.env's variables are, for its object: the process's environment, or a worker's own.
struct EdgeCeeEnvironment {
  bool (*get)(napi_env env, const std::string& key, std::string* value);
  void (*set)(napi_env env, const std::string& key, const std::string& value);
  void (*unset)(napi_env env, const std::string& key);
  std::vector<std::string> (*keys)(napi_env env);
  void (*warn)(napi_env env, napi_value value);
};

void SetProcessEnvValue(napi_env env, const std::string& key, const std::string& value) {
  if (key.empty()) return;
  if (ProcessEnvUsesSharedStore(env)) {
    ProcessEnvSetVariable(key, value);
  } else {
    EdgeWorkerEnvSetLocalEnvVar(env, key, value);
  }
  MaybeNotifyDateTimeConfigurationChange(env, key);
}

void UnsetProcessEnvValue(napi_env env, const std::string& key) {
  if (key.empty()) return;
  if (ProcessEnvUsesSharedStore(env)) {
    ProcessEnvUnsetVariable(key);
  } else {
    EdgeWorkerEnvUnsetLocalEnvVar(env, key);
  }
  MaybeNotifyDateTimeConfigurationChange(env, key);
}

constexpr EdgeCeeEnvironment kProcessEnvironment = {
    GetProcessEnvValue, SetProcessEnvValue, UnsetProcessEnvValue, GetProcessEnvKeys, MaybeEmitProcessEnvDeprecationWarning,
};

// Node's object, or null from a provider that has none.
extern "C" napi_value EdgeCeeEnvironmentObject(napi_env env, const EdgeCeeEnvironment* variables);

napi_value CreateProcessEnvObject(napi_env env) {
  if (napi_value object = EdgeCeeEnvironmentObject(env, &kProcessEnvironment)) return object;
""")
sub("src/internal_binding/binding_initializers.h", "napi_value InitMessaging(napi_env env);\n",
    'extern "C" napi_value InitMessaging(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_module_loader.h", "napi_value EdgeGetPrivateSymbols(napi_env env);\n",
    'extern "C" napi_value EdgeGetPrivateSymbols(napi_env env);  // C, for CeeSafe\n')
sub("src/edge_module_loader.cc", """napi_value EdgeInstallOptionsBinding(napi_env env) {
""", """// For CeeSafe's messaging: lib/internal/per_context/<name>.js as a function of the context that is entered, a vm one's.
extern "C" napi_value EdgeCeePerContextFunction(napi_env env, const char* name) {
  const std::string id = std::string("internal/per_context/") + name;
  fs::path path;
  std::string source;
  if (!ResolveBuiltinPath(id, "", &path) || !ReadTextFileWithBuiltinCache(path, &source)) {
    napi_throw_error(env, nullptr, ("Failed to read module source: " + id).c_str());
    return nullptr;
  }
  const std::string wrapped = "(function(exports, primordials, privateSymbols, perIsolateSymbols) {" + source +
                              "\\n})\\n//# sourceURL=node:" + id;
  napi_value text = nullptr;
  napi_value function = nullptr;
  if (napi_create_string_utf8(env, wrapped.data(), wrapped.size(), &text) != napi_ok ||
      napi_run_script(env, text, &function) != napi_ok) {
    return nullptr;
  }
  return function;
}

napi_value EdgeInstallOptionsBinding(napi_env env) {
""")
# crypto: all of it is CeeSafe's, but for what it needs of Edge.js's other files: lib/'s classes of keys, which are made
# when it is loaded (a key that arrives in a message is of one), the certificates that come with Node, in a header, and
# OpenSSL's list of curves, whose type CeeSafe cannot name.
sub("src/internal_binding/binding_initializers.h", "napi_value InitCrypto(napi_env env);\n",
    'extern "C" napi_value InitCrypto(napi_env env);  // or CeeSafe\'s\n')
(root / "src/crypto/edge_crypto_ceesafe.cc").write_text("""// What CeeSafe's crypto binding asks of Edge.js.
#include <algorithm>
#include <cstddef>
#include <vector>

#include <openssl/ec.h>

#include "edge_module_loader.h"
#include "node_api.h"

namespace {

const char* const kRootCertificates[] = {
#ifndef NODE_WANT_INTERNALS
#define NODE_WANT_INTERNALS 1
#endif
#include "node_root_certs.h"
};

}  // namespace

extern "C" const char* const* EdgeCeeRootCertificates(size_t* count) {
  *count = sizeof(kRootCertificates) / sizeof(kRootCertificates[0]);
  return kRootCertificates;
}

// The numbers of the curves that OpenSSL has, as many as there is room for, and how many they are.
extern "C" size_t EdgeCeeCurves(int* into, size_t most) {
  std::vector<EC_builtin_curve> curves(EC_get_builtin_curves(nullptr, 0));
  const size_t count = EC_get_builtin_curves(curves.data(), curves.size());
  for (size_t i = 0; i < std::min(count, most); i++) into[i] = curves[i].nid;
  return count;
}

// Has lib/'s classes of keys made. False with an exception pending when it fails.
extern "C" bool EdgeCeeKeysLoaded(napi_env env) {
  napi_value ignored = nullptr;
  if (EdgeRequireBuiltin(env, "internal/crypto/keys", &ignored)) return true;
  bool pending = false;
  if (napi_is_exception_pending(env, &pending) == napi_ok && !pending) {
    napi_throw_error(env, "ERR_CRYPTO_OPERATION_FAILED", "Failed to clone key object");
  }
  return false;
}
""", encoding="utf8")
p = root / "src/crypto/CMakeLists.txt"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + '''
if(EDGE_CEESAFE_BINDINGS)
  set(EDGE_CRYPTO_SOURCES "${CMAKE_CURRENT_LIST_DIR}/edge_crypto_ceesafe.cc")
endif()
''', encoding="utf8")
# v8.setFlagsFromString() sets --abort-on-uncaught-exception too.
sub("src/edge_runtime.cc", """bool ShouldAbortOnUncaughtException() {
  return EdgeExecArgvHasFlag("--abort-on-uncaught-exception") ||
""", """bool ShouldAbortOnUncaughtException() {
  if (const int said = g_abort_on_uncaught; said >= 0) return said == 1;
  return EdgeExecArgvHasFlag("--abort-on-uncaught-exception") ||
""")
p = root / "src/edge_runtime.cc"; s = p.read_text(encoding="utf8")
i = s.index("\nnamespace {\n") + 1
p.write_text(s[:i] + """#include <atomic>

// What v8.setFlagsFromString() said last of --abort-on-uncaught-exception: -1 for nothing.
static std::atomic<int> g_abort_on_uncaught{-1};

extern "C" void EdgeCeeAbortOnUncaught(bool abort) { g_abort_on_uncaught = abort ? 1 : 0; }

""" + s[i:], encoding="utf8")
# And as in Node, no destroy hook once JavaScript may not run: the env's teardown closes the handles that are left, and the
# C++ called their hooks after 'exit', there being no more tasks to leave them to.
sub("src/internal_binding/binding_async_wrap.cc", """void DrainQueuedDestroyHooks(napi_env env, void* /*data*/) {
""", """bool MayCallDestroyHooks(napi_env env) {
  auto* environment = EdgeEnvironmentGet(env);
  return environment != nullptr && environment->can_call_into_js();
}

void DrainQueuedDestroyHooks(napi_env env, void* /*data*/) {
""")
sub("src/internal_binding/binding_async_wrap.cc", """    destroy_async_ids.swap(state->queued_destroy_async_ids);
""", """    destroy_async_ids.swap(state->queued_destroy_async_ids);
    if (!MayCallDestroyHooks(env)) break;
""")
sub("src/internal_binding/binding_async_wrap.cc", """  if (state == nullptr || async_id <= 0) return;

  state->queued_destroy_async_ids.push_back(async_id);
""", """  if (state == nullptr || async_id <= 0 || !MayCallDestroyHooks(env)) return;

  state->queued_destroy_async_ids.push_back(async_id);
""")
# As Node does before 'beforeExit': the destroy hooks that wait for an immediate, which nothing would run any more.
sub("src/internal_binding/binding_async_wrap.cc", """void AsyncWrapQueueDestroyId(napi_env env, double async_id) {
""", """void AsyncWrapDrainDestroyIds(napi_env env) {
  DrainQueuedDestroyHooks(env, nullptr);
}

void AsyncWrapQueueDestroyId(napi_env env, double async_id) {
""")
sub("src/internal_binding/binding_async_wrap.h", """void AsyncWrapQueueDestroyId(napi_env env, double async_id);
""", """void AsyncWrapQueueDestroyId(napi_env env, double async_id);
void AsyncWrapDrainDestroyIds(napi_env env);
""")
sub("src/edge_async_wrap.h", """void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id);
""", """void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id);
void EdgeAsyncWrapDrainDestroyIds(napi_env env);
""")
sub("src/edge_async_wrap.cc", """void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id) {
""", """void EdgeAsyncWrapDrainDestroyIds(napi_env env) {
  internal_binding::AsyncWrapDrainDestroyIds(env);
}

void EdgeAsyncWrapQueueDestroyId(napi_env env, int64_t async_id) {
""")
sub("src/edge_runtime.cc", """    EmitProcessLifecycleEvent(env, "beforeExit", before_exit_code);
""", """    EdgeAsyncWrapDrainDestroyIds(env);
    EmitProcessLifecycleEvent(env, "beforeExit", before_exit_code);
""")
# 'exit' is emitted once, and what its listener throws is an uncaught exception like any other: the C++ emitted it again
# after lib/ had, on every uncaught exception, and dropped what was thrown while it emitted it itself.
sub("src/edge_runtime.cc", """bool ShouldSuppressExceptionsForExit(napi_env env) {
  if (env == nullptr) return false;
""", """thread_local napi_env g_emitting_exit = nullptr;

bool ShouldSuppressExceptionsForExit(napi_env env) {
  if (env == nullptr) return false;
  if (env == g_emitting_exit) {
    edge::Environment* environment = EdgeEnvironmentGet(env);
    return environment != nullptr && environment->stop_requested();
  }
""")
sub("src/edge_runtime.cc", """  const int callback_flags = skip_task_queues ? kEdgeMakeCallbackSkipTaskQueues : kEdgeMakeCallbackNone;
  return EdgeMakeCallbackWithFlags(env, process_obj, emit_fn, 2, args, &ignored, callback_flags) == napi_ok;
}
""", """  const int callback_flags = skip_task_queues ? kEdgeMakeCallbackSkipTaskQueues : kEdgeMakeCallbackNone;
  const napi_env outer = g_emitting_exit;
  if (std::strcmp(event_name, "exit") == 0) g_emitting_exit = env;
  const napi_status status =
      EdgeMakeCallbackWithFlags(env, process_obj, emit_fn, 2, args, &ignored, callback_flags);
  g_emitting_exit = outer;
  return status == napi_ok;
}

// Whether lib/ has begun to emit 'exit'.
bool ProcessSaysExiting(napi_env env) {
  napi_value global = nullptr;
  napi_value process_obj = nullptr;
  napi_value exiting = nullptr;
  bool yes = false;
  return napi_get_global(env, &global) == napi_ok &&
      napi_get_named_property(env, global, "process", &process_obj) == napi_ok &&
      napi_get_named_property(env, process_obj, "_exiting", &exiting) == napi_ok &&
      napi_get_value_bool(env, exiting, &yes) == napi_ok && yes;
}
""")
sub("src/edge_runtime.cc", """  if (!IsProcessExiting(env)) {
    const int exit_code_before_emit = GetProcessExitCodeOrZero(env);
""", """  // Nor is it emitted once a handler of uncaught exceptions has thrown.
  if (default_exit_code != kExitCodeExceptionInFatalExceptionHandler && !IsProcessExiting(env) &&
      !ProcessSaysExiting(env)) {
    const int exit_code_before_emit = GetProcessExitCodeOrZero(env);
""")
# A cleanup hook is found by what it is for: each open handle and each request in libuv's pool has one, and taking one
# back went through all of them.
sub("src/edge_environment.h", """  std::vector<CleanupHookEntry> cleanup_hooks_;
""", """  void EraseCleanupHook(std::map<uint64_t, CleanupHookEntry>::iterator entry);
  std::map<uint64_t, CleanupHookEntry> cleanup_hooks_;  // by id
  std::unordered_multimap<void*, uint64_t> cleanup_hook_ids_;  // by arg
""")
sub("src/edge_environment.cc", """  cleanup_hooks_.push_back(CleanupHookEntry{callback, arg, ++next_cleanup_hook_id_});
}
""", """  const uint64_t id = ++next_cleanup_hook_id_;
  cleanup_hooks_.emplace_hint(cleanup_hooks_.end(), id, CleanupHookEntry{callback, arg, id});
  cleanup_hook_ids_.emplace(arg, id);
}

// With the lock held.
void Environment::EraseCleanupHook(std::map<uint64_t, CleanupHookEntry>::iterator entry) {
  auto [first, last] = cleanup_hook_ids_.equal_range(entry->second.arg);
  for (auto it = first; it != last; ++it) {
    if (it->second != entry->first) continue;
    cleanup_hook_ids_.erase(it);
    break;
  }
  cleanup_hooks_.erase(entry);
}
""")
sub("src/edge_environment.cc", """  cleanup_hooks_.erase(
      std::remove_if(
          cleanup_hooks_.begin(),
          cleanup_hooks_.end(),
          [&](const CleanupHookEntry& entry) {
            return entry.callback == callback && entry.arg == arg;
          }),
      cleanup_hooks_.end());
""", """  auto [it, last] = cleanup_hook_ids_.equal_range(arg);
  while (it != last) {
    auto entry = cleanup_hooks_.find(it->second);
    if (entry == cleanup_hooks_.end() || entry->second.callback != callback) {
      ++it;
      continue;
    }
    cleanup_hooks_.erase(entry);
    it = cleanup_hook_ids_.erase(it);
  }
""")
sub("src/edge_environment.cc", """      cleanup_hooks = cleanup_hooks_;
""", """      cleanup_hooks.reserve(cleanup_hooks_.size());
      for (const auto& [id, entry] : cleanup_hooks_) cleanup_hooks.push_back(entry);
""")
sub("src/edge_environment.cc", """        auto found = std::find_if(
            cleanup_hooks_.begin(), cleanup_hooks_.end(),
            [&](const CleanupHookEntry& entry) { return entry.id == it->id; });
        if (found != cleanup_hooks_.end()) {
          cleanup_hooks_.erase(found);
""", """        auto found = cleanup_hooks_.find(it->id);
        if (found != cleanup_hooks_.end()) {
          EraseCleanupHook(found);
""")
# --enable-fips and --force-fips turn FIPS on, or keep the process from starting, as in Node.
sub("src/edge_runtime.cc", """bool ConfigureOpenSslFromExecArgv(const std::vector<std::string>& exec_argv,
""", """extern "C" bool EdgeCeeFipsStart();
extern "C" void EdgeCeeRootsStart(bool openssl, bool system);  // --use-openssl-ca, --use-system-ca

bool ConfigureOpenSslFromExecArgv(const std::vector<std::string>& exec_argv,
""")
sub("src/edge_runtime.cc", """      *error_out = "OpenSSL configuration error:\\n" + GetOpenSslErrorString();
    }
    return false;
  }
""", """      *error_out = "OpenSSL configuration error:\\n" + GetOpenSslErrorString();
    }
    return false;
  }

  if ((ExecArgvHasFlagIn(exec_argv, "--enable-fips") || ExecArgvHasFlagIn(exec_argv, "--force-fips")) &&
      !EdgeCeeFipsStart()) {
    if (error_out != nullptr) {
      *error_out = EdgeGetProcessExecPath() + ": OpenSSL error when trying to enable FIPS:\\n" + GetOpenSslErrorString();
    }
    return false;
  }

#ifdef NODE_OPENSSL_CERT_STORE
  bool openssl_ca = true;
#else
  bool openssl_ca = false;
#endif
  bool system_ca = false;
  for (const std::string& option : exec_argv) {
    if (option == "--use-openssl-ca") openssl_ca = true;
    if (option == "--use-bundled-ca") openssl_ca = false;
    if (option == "--use-system-ca") system_ca = true;
  }
  EdgeCeeRootsStart(openssl_ca, system_ca);
""")
# The secure heap's options as Node reads them: less than 2 bytes are none, and 2 is the least block unless told more.
sub("src/edge_runtime.cc", """  if (!has_secure_heap && !has_secure_heap_min) return true;

  if (!has_secure_heap) secure_heap = 0;
  if (!has_secure_heap_min) secure_heap_min = 0;
""", """  if (secure_heap < 2) return true;
  secure_heap_min = std::max<uint64_t>(2, std::min<uint64_t>({secure_heap, secure_heap_min, INT32_MAX}));
""")
# The queues run as a callback scope closes, and within it still: what a tick or a microtask calls back is not the
# outermost callback, and does not run the queues again in the middle of that tick, as in Node.
sub("src/edge_runtime.cc", """napi_status DrainProcessTickCallback(napi_env env) {
""", """napi_status DrainProcessTickCallback(napi_env env) {
  edge::CallbackScopeDepthGuard within(EdgeEnvironmentGet(env));
""")
sub("src/edge_tty_wrap.h", """napi_value EdgeInstallTtyWrapBinding(napi_env env);
uv_stream_t* EdgeTtyWrapGetStream(napi_env env, napi_value value);
EdgeStreamBase* EdgeTtyWrapGetStreamBase(napi_env env, napi_value value);
""", """extern "C" napi_value EdgeInstallTtyWrapBinding(napi_env env);  // C, for CeeSafe
extern "C" uv_stream_t* EdgeTtyWrapGetStream(napi_env env, napi_value value);
extern "C" EdgeStreamBase* EdgeTtyWrapGetStreamBase(napi_env env, napi_value value);
""")
# process_methods: CeeSafe makes the binding when it is linked, out of its own functions and the seven of Edge.js's that
# it is given here, and reaches the env's environment, exit hooks and start time by C names. The env's process.env is
# kept, for a worker's own environment is set through it.
sub("src/edge_process.cc", """  napi_ref emit_warning_sync_ref = nullptr;
  bool emit_env_nonstring_warning = true;
""", """  napi_ref emit_warning_sync_ref = nullptr;
  napi_ref env_object_ref = nullptr;
  bool emit_env_nonstring_warning = true;
""")
sub("src/edge_process.cc", """    DeleteRefIfPresent(env, &emit_warning_sync_ref);
  }

  napi_env env = nullptr;
  napi_ref binding_ref = nullptr;
""", """    DeleteRefIfPresent(env, &emit_warning_sync_ref);
    DeleteRefIfPresent(env, &env_object_ref);
  }

  napi_env env = nullptr;
  napi_ref binding_ref = nullptr;
""")
sub("src/edge_process.cc", """napi_status EdgeInstallProcessObject(napi_env env,
                                      const std::string& current_script_path,
                                      const std::vector<std::string>& exec_argv,
                                      const std::vector<std::string>& script_argv,
                                      const std::string& process_title) {
  if (env == nullptr) return napi_invalid_arg;
""", """// CeeSafe's process_methods, when it is linked: the binding, made of its functions and those of `rest` that it has not.
extern "C" __attribute__((weak)) napi_value EdgeProcessMethodsBinding(napi_env env, napi_value rest);

extern "C" bool EdgeProcessOwnsState(napi_env env) {
  return EdgeWorkerEnvOwnsProcessState(env);
}

extern "C" bool EdgeProcessEnvHas(napi_env env, const char* key) {
  std::string value;
  return key != nullptr && GetProcessEnvValue(env, key, &value);
}

// Sets a variable in the env's environment: the process's, or a worker's own, which its process.env object holds.
extern "C" void EdgeProcessEnvSet(napi_env env, const char* key, const char* value) {
  if (key == nullptr || value == nullptr || key[0] == '\\0') return;
  if (ProcessEnvUsesSharedStore(env)) {
    ProcessEnvSetVariable(key, value);
    MaybeNotifyDateTimeConfigurationChange(env, key);
    return;
  }
  ProcessMethodsBindingState* state = GetProcessMethodsState(env);
  napi_value env_object = nullptr;
  napi_value text = nullptr;
  if (state == nullptr || state->env_object_ref == nullptr ||
      napi_get_reference_value(env, state->env_object_ref, &env_object) != napi_ok || env_object == nullptr ||
      napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &text) != napi_ok || text == nullptr) {
    return;
  }
  napi_set_named_property(env, env_object, key, text);
}

extern "C" void EdgeProcessRunAtExit(napi_env env) {
  EdgeEnvironmentRunAtExitCallbacks(env);
}

extern "C" uint64_t EdgeProcessStartTime() {
  return g_process_start_time_ns;
}

napi_status EdgeInstallProcessObject(napi_env env,
                                      const std::string& current_script_path,
                                      const std::vector<std::string>& exec_argv,
                                      const std::vector<std::string>& script_argv,
                                      const std::string& process_title) {
  if (env == nullptr) return napi_invalid_arg;
""")
sub("src/edge_process.cc", """    DeleteRefIfPresent(env, &state.emit_warning_sync_ref);
    napi_value binding = nullptr;
""", """    DeleteRefIfPresent(env, &state.emit_warning_sync_ref);
    DeleteRefIfPresent(env, &state.env_object_ref);
    napi_create_reference(env, env_obj, 1, &state.env_object_ref);
    napi_value binding = nullptr;
""")
sub("src/edge_process.cc", """    UpdateHrtimeBuffer(env, false);
    if (napi_create_reference(env, binding, 1, &state.binding_ref) != napi_ok || state.binding_ref == nullptr) {
""", """    UpdateHrtimeBuffer(env, false);
    if (&EdgeProcessMethodsBinding != nullptr) {
      binding = EdgeProcessMethodsBinding(env, binding);
      if (binding == nullptr) return napi_generic_failure;
    }
    if (napi_create_reference(env, binding, 1, &state.binding_ref) != napi_ok || state.binding_ref == nullptr) {
""")
# The files of --env-file and the text of util.parseEnv() are read by CeeSafe's port of Node's parser, when it is
# linked, in place of the two parsers Edge.js's C++ has for them: the first was not Node's.
sub("src/edge_option_helpers.h", """namespace edge_options {

namespace fs = std::filesystem;
""", """// CeeSafe's port of Node's Dotenv::ParseContent, when it is linked: each variable is given to `sink`.
extern "C" __attribute__((weak)) bool EdgeDotenvParse(const char* content, size_t length,
    void (*sink)(void* data, const char* key, size_t key_length, const char* value, size_t value_length), void* data);

namespace edge_options {

namespace fs = std::filesystem;
""")
sub("src/edge_option_helpers.h", """inline ParsedDotenvResult ParseDotenvContent(const std::string& content) {
  ParsedDotenvResult result;
  size_t index = 0;
""", """inline ParsedDotenvResult ParseDotenvContent(const std::string& content) {
  ParsedDotenvResult result;
  if (&EdgeDotenvParse != nullptr) {
    result.ok = EdgeDotenvParse(content.data(), content.size(),
        [](void* data, const char* key, size_t key_length, const char* value, size_t value_length) {
          static_cast<std::unordered_map<std::string, std::string>*>(data)->insert_or_assign(
              std::string(key, key_length), std::string(value, value_length));
        }, &result.values);
    if (!result.ok) result.error = "out of memory";
    return result;
  }
  size_t index = 0;
""")


# worker: what CeeSafe asks of Edge.js for a worker's env, and what Edge.js asks of CeeSafe about workers. A worker's
# environment is a store that several workers can share, as Node's KVStore; one with none has the process's. Its order is
# that of Node's, an unordered map.
sub("src/internal_binding/binding_initializers.h", "napi_value InitWorker(napi_env env);\n",
    'extern "C" napi_value InitWorker(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_environment.h", """struct EdgeEnvironmentConfig {
""", """struct EdgeEnvironmentVariables {
  std::mutex mutex;
  std::unordered_map<std::string, std::string> values;
};

struct EdgeEnvironmentConfig {
""")
sub("src/edge_environment.h", """  std::map<std::string, std::string> env_vars;
  internal_binding::EdgeMessagePortDataPtr env_message_port_data;
""", """  std::shared_ptr<EdgeEnvironmentVariables> env_vars;
""")
sub("src/edge_environment.h", '#include "internal_binding/binding_messaging.h"\n', "")
sub("src/edge_environment.h", "#include <map>\n#include <mutex>\n", "#include <map>\n#include <memory>\n#include <mutex>\n")
sub("src/edge_environment.h", """  std::map<std::string, std::string> snapshot_env_vars() const;
""", """  std::map<std::string, std::string> snapshot_env_vars() const;
  std::vector<std::string> env_var_names() const;
  std::shared_ptr<EdgeEnvironmentVariables> env_vars() const;
""")
sub("src/edge_environment.h", "  internal_binding::EdgeMessagePortDataPtr env_message_port_data() const;\n", "")
sub("src/edge_environment.cc", """  std::lock_guard<std::mutex> lock(mutex_);
  auto it = config_.env_vars.find(key);
  if (it == config_.env_vars.end()) return false;
  *value = it->second;
  return true;
}

std::map<std::string, std::string> Environment::snapshot_env_vars() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return config_.env_vars;
}
""", """  const auto vars = env_vars();
  if (vars == nullptr) return false;
  std::lock_guard<std::mutex> lock(vars->mutex);
  auto it = vars->values.find(key);
  if (it == vars->values.end()) return false;
  *value = it->second;
  return true;
}

std::map<std::string, std::string> Environment::snapshot_env_vars() const {
  const auto vars = env_vars();
  if (vars == nullptr) return {};
  std::lock_guard<std::mutex> lock(vars->mutex);
  return {vars->values.begin(), vars->values.end()};
}

std::shared_ptr<EdgeEnvironmentVariables> Environment::env_vars() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return config_.env_vars;
}

std::vector<std::string> Environment::env_var_names() const {
  std::vector<std::string> names;
  const auto vars = env_vars();
  if (vars == nullptr) return names;
  std::lock_guard<std::mutex> lock(vars->mutex);
  names.reserve(vars->values.size());
  for (const auto& [name, value] : vars->values) names.push_back(name);
  return names;
}
""")
sub("src/edge_environment.cc", """  if (key.empty()) return;
  std::lock_guard<std::mutex> lock(mutex_);
  config_.env_vars[key] = value;
""", """  const auto vars = env_vars();
  if (key.empty() || vars == nullptr) return;
  std::lock_guard<std::mutex> lock(vars->mutex);
  vars->values[key] = value;
""")
sub("src/edge_environment.cc", """  if (key.empty()) return;
  std::lock_guard<std::mutex> lock(mutex_);
  config_.env_vars.erase(key);
""", """  const auto vars = env_vars();
  if (key.empty() || vars == nullptr) return;
  std::lock_guard<std::mutex> lock(vars->mutex);
  vars->values.erase(key);
""")
sub("src/edge_environment.cc", """internal_binding::EdgeMessagePortDataPtr Environment::env_message_port_data() const {
  std::lock_guard<std::mutex> lock(mutex_);
  return config_.env_message_port_data;
}

""", "")
sub("src/edge_worker_env.h", "std::map<std::string, std::string> EdgeWorkerEnvSnapshotEnvVars(napi_env env);\n",
    "std::map<std::string, std::string> EdgeWorkerEnvSnapshotEnvVars(napi_env env);\n"
    "std::vector<std::string> EdgeWorkerEnvVarNames(napi_env env);\n")
sub("src/edge_worker_env.h", "internal_binding::EdgeMessagePortDataPtr EdgeWorkerEnvGetEnvMessagePortData(napi_env env);\n", "")
sub("src/edge_worker_env.cc", """std::map<std::string, std::string> EdgeWorkerEnvSnapshotEnvVars(napi_env env) {
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) {
    return environment->snapshot_env_vars();
""", """std::vector<std::string> EdgeWorkerEnvVarNames(napi_env env) {
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) {
    return environment->env_var_names();
  }
  return {};
}

std::map<std::string, std::string> EdgeWorkerEnvSnapshotEnvVars(napi_env env) {
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) {
    return environment->snapshot_env_vars();
""")
sub("src/edge_worker_env.cc", """internal_binding::EdgeMessagePortDataPtr EdgeWorkerEnvGetEnvMessagePortData(napi_env env) {
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) {
    return environment->env_message_port_data();
  }
  return {};
}
""", "")
sub("src/edge_process.cc", """  const std::map<std::string, std::string> entries = EdgeWorkerEnvSnapshotEnvVars(env);
  std::vector<std::string> keys;
  keys.reserve(entries.size());
  for (const auto& [key, value] : entries) {
    (void)value;
    keys.push_back(key);
  }
  return keys;
""", """  return EdgeWorkerEnvVarNames(env);
""")
sub("src/edge_runtime.h", "void EdgeSetExecArgv(const std::vector<std::string>& exec_argv);\n",
    "void EdgeSetExecArgv(const std::vector<std::string>& exec_argv);\n"
    "const std::vector<std::string>& EdgeExecArgv();  // the thread's own, whatever process.execArgv has become\n")
sub("src/edge_runtime.cc", """void EdgeSetExecArgv(const std::vector<std::string>& exec_argv) {
  g_edge_cli_exec_argv = exec_argv;
}
""", """void EdgeSetExecArgv(const std::vector<std::string>& exec_argv) {
  g_edge_cli_exec_argv = exec_argv;
}

const std::vector<std::string>& EdgeExecArgv() { return g_edge_exec_argv; }
""")
(root / "src/internal_binding/edge_worker_ceesafe.cc").write_text(
    (pathlib.Path(__file__).parent / "worker_env.cc").read_text(encoding="utf8"), encoding="utf8")

# The process's environment is changed under a lock, as Node's is, for the threads that share it, and in a way that
# leaves those who read it without the lock, as C libraries and V8 do with getenv(), something to read: C's own
# setenv() frees the array that they may be in.
(root / "src/edge_process_environment.h").write_text("""#ifndef EDGE_PROCESS_ENVIRONMENT_H_
#define EDGE_PROCESS_ENVIRONMENT_H_

#include <mutex>
#include <string>

std::mutex& EdgeEnvironmentMutex();
// setenv() and unsetenv(), with the lock held: 0, or -1 with errno.
int EdgeSetenv(const std::string& key, const std::string& value);
int EdgeUnsetenv(const std::string& key);

#endif  // EDGE_PROCESS_ENVIRONMENT_H_
""")
sub("src/edge_process.cc", '#include "edge_process.h"\n', '#include "edge_process.h"\n#include "edge_process_environment.h"\n\n#include <unordered_set>\n')
sub("src/edge_process.cc", "napi_status EdgeInstallProcessObject(napi_env env,", """std::mutex& EdgeEnvironmentMutex() {
  static std::mutex mutex;
  return mutex;
}

#if !defined(_WIN32)
namespace {

bool IsEnvironmentEntryOf(const char* entry, const std::string& key) {
  return std::strncmp(entry, key.data(), key.size()) == 0 && entry[key.size()] == '=';
}

}  // namespace

int EdgeSetenv(const std::string& key, const std::string& value) {
  // Neither the entries nor an array that was outgrown are ever freed. An entry that was there before is used again, and
  // each array is twice the last.
  static auto* entries = new std::unordered_set<std::string>();
  static char** array = nullptr;
  static size_t room = 0;
  const std::string name(key.c_str());
  if (name.empty() || name.find('=') != std::string::npos) {
    errno = EINVAL;
    return -1;
  }
  char* entry = const_cast<char*>(entries->insert(name + "=" + value.c_str()).first->c_str());
  size_t count = 0;
  for (; environ != nullptr && environ[count] != nullptr; ++count) {
    if (IsEnvironmentEntryOf(environ[count], name)) {
      __atomic_store_n(&environ[count], entry, __ATOMIC_RELEASE);
      return 0;
    }
  }
  if (environ != array || count + 2 > room) {
    const size_t more = (count + 2) * 2;
    char** larger = static_cast<char**>(std::calloc(more, sizeof(char*)));
    if (larger == nullptr) return -1;
    for (size_t i = 0; i < count; ++i) larger[i] = environ[i];
    larger[count] = entry;
    array = larger;
    room = more;
    __atomic_store_n(&environ, larger, __ATOMIC_RELEASE);
    return 0;
  }
  environ[count + 1] = nullptr;
  __atomic_store_n(&environ[count], entry, __ATOMIC_RELEASE);
  return 0;
}

int EdgeUnsetenv(const std::string& key) {
  const std::string name(key.c_str());
  if (name.empty() || name.find('=') != std::string::npos) {
    errno = EINVAL;
    return -1;
  }
  for (char** at = environ; at != nullptr && *at != nullptr;) {
    if (!IsEnvironmentEntryOf(*at, name)) {
      ++at;
      continue;
    }
    for (char** next = at; *next != nullptr; ++next) __atomic_store_n(next, next[1], __ATOMIC_RELEASE);
  }
  return 0;
}
#endif

napi_status EdgeInstallProcessObject(napi_env env,""")
lock = "  std::lock_guard<std::mutex> lock(EdgeEnvironmentMutex());\n"
for name in ("std::optional<std::string> GetSharedProcessEnvironmentValue(const std::string& key) {\n  if (key.empty()) return std::nullopt;\n",
             "std::vector<std::string> ListSharedProcessEnvironmentKeys() {\n  std::vector<std::string> out;\n",
             "void ProcessEnvSetVariable(const std::string& key, const std::string& value) {\n  if (key.empty()) return;\n",
             "void ProcessEnvUnsetVariable(const std::string& key) {\n  if (key.empty()) return;\n"):
    sub("src/edge_process.cc", name, name + lock)
sub("src/edge_process.cc", "\n  setenv(key.c_str(), value.c_str(), 1);\n", "\n  EdgeSetenv(key, value);\n")
sub("src/edge_process.cc", "\n  unsetenv(key.c_str());\n", "\n  EdgeUnsetenv(key);\n")
sub("src/edge_process.cc", "rc = (setenv(key.c_str(), value.c_str(), 1) == 0)", "rc = (EdgeSetenv(key, value) == 0)")
sub("src/edge_process.cc", "rc = (unsetenv(key.c_str()) == 0)", "rc = (EdgeUnsetenv(key) == 0)")
for change in ('_putenv_s(key.c_str(), value.c_str())', '_putenv_s(key.c_str(), "")'):
    sub("src/edge_process.cc", "      if (ProcessEnvUsesSharedStore(env)) {\n#if defined(_WIN32)\n        rc = (" + change,
        "      if (ProcessEnvUsesSharedStore(env)) {\n        std::lock_guard<std::mutex> lock(EdgeEnvironmentMutex());\n"
        "#if defined(_WIN32)\n        rc = (" + change)
sub("src/edge_process.cc", """  if (e == nullptr) return;
  for (; *e != nullptr; ++e) {
    const char* entry = *e;
    const char* sep = std::strchr(entry, '=');
    if (sep == nullptr) continue;
    const std::string key(entry, static_cast<size_t>(sep - entry));
    const std::string value(sep + 1);
""", """  std::vector<std::pair<std::string, std::string>> entries;
  for (; e != nullptr && *e != nullptr; ++e) {
    const char* sep = std::strchr(*e, '=');
    if (sep != nullptr) entries.emplace_back(std::string(*e, static_cast<size_t>(sep - *e)), sep + 1);
  }
  lock.unlock();
  for (const auto& [key, value] : entries) {
""")
name = "void CopyProcessEnvironmentToObject(napi_env env, napi_value env_obj) {\n"
sub("src/edge_process.cc", name, name + "  std::unique_lock<std::mutex> lock(EdgeEnvironmentMutex());\n")
# A worker that is stopped as it starts says nothing of it.
sub("src/edge_module_loader.cc", """  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr && environment->exiting()) {
    return false;
  }

  std::fprintf(stderr, "Failed to execute builtin '%s':\\n", id.c_str());
  return false;
""", """  return false;  // whoever catches it, or does not, has it to tell
""")
sub("src/edge_runtime.cc", """  return ExecArgvHasFlag("--expose-gc") || ExecArgvHasFlag("--expose_gc");
""", """  static std::atomic<bool> exposed{false};
  if (ExecArgvHasFlag("--expose-gc") || ExecArgvHasFlag("--expose_gc")) exposed = true;
  return exposed;
""")

# What N-API lacks for CeeSafe's bindings, for each engine: beside the providers in napi/, which is another repository, and
# not in src/, where nothing may know the engine.
(root / "ceesafe").mkdir(exist_ok=True)
(root / "ceesafe/napi_memory_v8.cc").write_text("""// An extension of the V8 provider's: a share in the memory of an ArrayBuffer, and an ArrayBuffer over memory of
// CeeSafe's, which is freed with the last share. The object, which is all that a reference or
// a buffer lease keeps, has the memory no more once it is transferred.
#include "node_api.h"

#include <memory>
#include <utility>

#include <v8.h>

napi_value napi_v8_wrap_value(napi_env env, v8::Local<v8::Value> value);
v8::Local<v8::Value> napi_v8_unwrap_value(napi_value value);

extern "C" void* EdgeCeeMemoryHold(napi_env, napi_value value, bool* shrinks) {
  *shrinks = false;
  if (value == nullptr) return nullptr;
  v8::Local<v8::Value> raw = napi_v8_unwrap_value(value);
  if (raw.IsEmpty()) return nullptr;
  std::shared_ptr<v8::BackingStore> store;
  if (raw->IsSharedArrayBuffer()) {
    store = raw.As<v8::SharedArrayBuffer>()->GetBackingStore();
  } else if (raw->IsArrayBuffer()) {
    store = raw.As<v8::ArrayBuffer>()->GetBackingStore();
  } else if (raw->IsArrayBufferView()) {
    store = raw.As<v8::ArrayBufferView>()->Buffer()->GetBackingStore();
  }
  if (store == nullptr) return nullptr;
  // Shared memory only grows.
  *shrinks = store->IsResizableByUserJavaScript() && !store->IsShared();
  return new std::shared_ptr<v8::BackingStore>(std::move(store));
}

extern "C" void EdgeCeeMemoryRelease(void* held) {
  delete static_cast<std::shared_ptr<v8::BackingStore>*>(held);
}

extern "C" napi_value EdgeCeeMemoryBuffer(napi_env env, void* data, size_t size, void (*freed)(void*, size_t, void*)) {
  std::unique_ptr<v8::BackingStore> store = v8::ArrayBuffer::NewBackingStore(data, size, freed, nullptr);
  return napi_v8_wrap_value(env, v8::ArrayBuffer::New(v8::Isolate::GetCurrent(), std::move(store)));
}

extern "C" void EdgeCeeEngineFlags(const char* flags, size_t length) {
  v8::V8::SetFlagsFromString(flags, length);
}

// Takes V8's own out of the words, of which the first is the program's name, and answers how many are left.
extern "C" int32_t EdgeCeeEngineArguments(int32_t count, char** words) {
  v8::V8::SetFlagsFromCommandLine(&count, words, true);
  return count;
}

// Where the thread's stack ends for JavaScript. V8 has forgotten what it was told as the isolate was made.
extern "C" void EdgeCeeStackLimit(void* limit) {
  v8::Isolate::GetCurrent()->SetStackLimit(reinterpret_cast<uintptr_t>(limit));
}

// V8's limits for a machine with so much memory: the young and the old generation, and the code range.
extern "C" void EdgeCeeHeapDefaults(uint64_t total_memory, uint64_t constrained_memory, uint64_t* limits) {
  v8::ResourceConstraints constraints;
  const uint64_t memory = constrained_memory > 0 && constrained_memory < total_memory ? constrained_memory : total_memory;
  if (memory > 0) constraints.ConfigureDefaults(memory, 0);
  limits[0] = constraints.max_young_generation_size_in_bytes();
  limits[1] = constraints.max_old_generation_size_in_bytes();
  limits[2] = constraints.code_range_size_in_bytes();
}
""", encoding="utf8")
for name in ("napi_message_v8.cc", "napi_report_v8.cc", "napi_trace_v8.cc", "napi_heap_v8.cc", "napi_async_v8.cc", "napi_errors_v8.cc",
             "napi_contextify_v8.cc", "napi_module_v8.cc", "napi_wasm_v8.cc", "napi_platform_v8.cc"):
    (root / "ceesafe" / name).write_text((pathlib.Path(__file__).parent / name).read_text(encoding="utf8"), encoding="utf8")
(root / "ceesafe/napi_memory.cc").write_text("""// For the other providers, which have no share to give: the bindings copy instead. Nor do they write messages.
#include "node_api.h"

#include <unistd.h>

#include <cstdint>

extern "C" void* EdgeCeeMemoryHold(napi_env, napi_value, bool* shrinks) {
  *shrinks = false;
  return nullptr;
}

extern "C" void EdgeCeeMemoryRelease(void*) {}
extern "C" napi_value EdgeCeeMemoryBuffer(napi_env, void*, size_t, void (*)(void*, size_t, void*)) { return nullptr; }
extern "C" bool EdgeCeeLazyProperty(napi_env, napi_value, napi_value, napi_value, bool) { return true; }
extern "C" napi_value EdgeCeeDetailString(napi_env, napi_value) { return nullptr; }
extern "C" napi_value EdgeCeeCallFrames(napi_env, int32_t) { return nullptr; }
extern "C" bool EdgeCeeWithinJs(napi_env) { return false; }
extern "C" void EdgeCeeTraceErrors(napi_env) {}
extern "C" void EdgeCeeEngineFlags(const char*, size_t) {}
extern "C" int32_t EdgeCeeEngineArguments(int32_t count, char**) { return count; }
extern "C" void EdgeCeeHeapDefaults(uint64_t, uint64_t, uint64_t*) {}
extern "C" void EdgeCeeStackLimit(void*) {}
extern "C" void EdgeCeeTraceVariable(napi_env, const char*, const char*, size_t) {}
extern "C" bool EdgeCeeTraceOn(int32_t) { return false; }
extern "C" uint64_t EdgeCeeTraceAdd(int32_t, char, const char*, size_t, uint64_t, int64_t, const void*, size_t) { return 0; }
extern "C" void EdgeCeeTraceLasted(int32_t, const char*, uint64_t) {}
extern "C" bool EdgeCeeTraceStart(const char* const*, size_t) { return false; }
extern "C" void EdgeCeeTraceStop(void*, void (*)(void*, const void*)) {}
extern "C" void EdgeCeeTraceDrain(void*, void (*)(void*, const void*)) {}
extern "C" void EdgeCeeTracePoolEach(void*, void (*)(void*, int32_t)) {}
extern "C" napi_value EdgeCeeTraceFunction(napi_env, const char*) { return nullptr; }
extern "C" napi_value EdgeCeeTraceFlag(napi_env, const char*) { return nullptr; }
extern "C" void EdgeCeePromiseRejections(napi_env) {}
extern "C" void EdgeCeeMicrotask(napi_env, void (*)(void*), void*) {}
extern "C" void* EdgeCeeFollowList() { return nullptr; }
extern "C" bool EdgeCeeFollow(napi_env, napi_value, double, void*, void*) { return false; }
extern "C" void EdgeCeeFollowNone(void*, void (*)(void*)) {}
extern "C" void EdgeCeeHearEngine(napi_env) {}
extern "C" void EdgeCeePromiseHooks(napi_env, bool) {}
extern "C" bool EdgeCeeSaysFalse(napi_env, napi_value, const char*) { return false; }
extern "C" bool EdgeCeeKind(napi_value, uint32_t) { return false; }
extern "C" uint32_t EdgeCeeCodeTag() { return 0; }
extern "C" bool EdgeCeeOneByte(napi_value) { return false; }
extern "C" uint64_t EdgeCeeHashSeed(napi_env) { return 0; }
extern "C" void EdgeCeeHeapCode(napi_env, double*) {}
extern "C" const void* EdgeCeeSnapshotTake(napi_env, bool, bool) { return nullptr; }
extern "C" bool EdgeCeeSnapshotWrite(const void*, void*, bool (*)(void*, const char*, size_t)) { return false; }
extern "C" void EdgeCeeSnapshotFree(const void*) {}
extern "C" void* EdgeCeeGcWatchNew(napi_env, void*, void (*)(void*, uint32_t, uint32_t), void (*)(void*, uint32_t, uint32_t)) {
  return nullptr;
}
extern "C" void EdgeCeeGcWatchFree(void*) {}
extern "C" void EdgeCeeHeapFullWatch(napi_env, size_t (*)(void*, size_t, size_t), void*) {}
extern "C" void EdgeCeeHeapFullForget(napi_env, size_t (*)(void*, size_t, size_t)) {}
extern "C" void EdgeCeeHeapLimitRestore(napi_env, double) {}
extern "C" bool EdgeCeeCppHeap(napi_env, bool, void*, void (*)(void*, double), void (*)(void*, const char*, size_t)) { return false; }
extern "C" napi_value EdgeCeeQueryObjects(napi_env env, napi_value) {
  napi_value none = nullptr;
  napi_create_array(env, &none);
  return none;
}
// No serializer is made, so that none of its calls comes.
extern "C" void* EdgeCeeSerializerNew(napi_env, napi_value, const void*) { return nullptr; }
extern "C" void EdgeCeeSerializerFree(void*) {}
extern "C" void EdgeCeeSerializerHeader(void*) {}
extern "C" int32_t EdgeCeeSerializerValue(napi_env, void*, void*, napi_value, bool*) { return 2; }
extern "C" uint8_t* EdgeCeeSerializerRelease(void*, size_t*) { return nullptr; }
extern "C" bool EdgeCeeSerializerTransfer(void*, uint32_t, napi_value) { return false; }
extern "C" void EdgeCeeSerializerUint32(void*, uint32_t) {}
extern "C" void EdgeCeeSerializerUint64(void*, uint64_t) {}
extern "C" void EdgeCeeSerializerDouble(void*, double) {}
extern "C" void EdgeCeeSerializerBytes(void*, const void*, size_t) {}
extern "C" void EdgeCeeSerializerViews(void*, bool) {}
extern "C" void* EdgeCeeDeserializerNew(napi_env, napi_value, const void*, void*, const uint8_t*, size_t) { return nullptr; }
extern "C" void EdgeCeeDeserializerFree(void*) {}
extern "C" int32_t EdgeCeeDeserializerHeader(napi_env, void*, bool*) { return 2; }
extern "C" int32_t EdgeCeeDeserializerValue(napi_env, void*, void*, napi_value*) { return 2; }
extern "C" bool EdgeCeeDeserializerTransfer(void*, uint32_t, napi_value) { return false; }
extern "C" uint32_t EdgeCeeDeserializerVersion(void*) { return 0; }
extern "C" bool EdgeCeeDeserializerUint32(void*, uint32_t*) { return false; }
extern "C" bool EdgeCeeDeserializerUint64(void*, uint64_t*) { return false; }
extern "C" bool EdgeCeeDeserializerDouble(void*, double*) { return false; }
extern "C" bool EdgeCeeDeserializerBytes(void*, size_t, size_t*) { return false; }
// Nothing fills: the thread that asks sleeps for good.
extern "C" void EdgeCeeTraceWait() { for (;;) pause(); }

extern "C" void EdgeCeeMessageLookAt(napi_env env, napi_value value, uint64_t, uint32_t* look) {
  for (int i = 0; i < 6; ++i) look[i] = 0;
  napi_valuetype type = napi_undefined;
  look[0] = napi_typeof(env, value, &type) == napi_ok && (type == napi_object || type == napi_function);
}

extern "C" napi_value EdgeCeeEnvironmentObject(napi_env, const void*) { return nullptr; }
extern "C" napi_value EdgeCeeConstructorName(napi_env, napi_value) { return nullptr; }

extern "C" void* EdgeCeeMessageWriterNew(napi_env, void*, uint64_t, bool (*)(void*, napi_value),
                                         void (*)(void*, napi_value)) {
  static char none;
  return &none;
}

extern "C" void EdgeCeeMessageWriterFree(void*) {}
extern "C" int32_t EdgeCeeMessageWriterBuffer(void*, napi_value) { return 0; }
extern "C" void EdgeCeeMessageWriterIndex(void*, uint32_t) {}

extern "C" int32_t EdgeCeeMessageWriterValue(napi_env env, void*, napi_value, bool) {
  napi_throw_error(env, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "This engine's provider cannot write messages");
  return 1;
}

extern "C" int32_t EdgeCeeMessageWriterDetach(napi_env, void*) { return 2; }
extern "C" void* EdgeCeeMessageWriterEnd(void*) { return nullptr; }
extern "C" void EdgeCeeMessagePayloadFree(void*) {}
extern "C" void* EdgeCeeMessageReaderNew(napi_env, void*, void*, napi_value (*)(void*, uint32_t)) { return nullptr; }
extern "C" void EdgeCeeMessageReaderFree(void*) {}
extern "C" int32_t EdgeCeeMessageReaderBegin(napi_env, void*) { return 2; }
extern "C" int32_t EdgeCeeMessageReaderValue(napi_env, void*, napi_value*) { return 2; }

// Nor contexts and scripts.
static void NoContextify(napi_env env) {
  napi_throw_error(env, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "This engine's provider has no vm");
}
extern "C" napi_value EdgeCeeContextMake(napi_env env, napi_value, napi_value, bool, bool, bool) { NoContextify(env); return nullptr; }
extern "C" void* EdgeCeeContextOf(napi_env, napi_value) { return nullptr; }
extern "C" bool EdgeCeeScriptCompile(napi_env env, napi_value, const void*, void*, void*) { NoContextify(env); return false; }
extern "C" bool EdgeCeeIsScript(napi_env, napi_value) { return false; }
extern "C" napi_value EdgeCeeScriptRun(napi_env env, napi_value, void*, bool, int32_t (*over)(void*), void* data, int32_t*) {
  (void)over(data);
  NoContextify(env);
  return nullptr;
}
extern "C" bool EdgeCeeCompileFunction(napi_env env, const void*, void*, const napi_value*, size_t, const napi_value*, size_t,
                                       bool, void*) {
  NoContextify(env);
  return false;
}
extern "C" bool EdgeCeeCompilesAsModule(napi_env, const void*) { return false; }
extern "C" bool EdgeCeeScriptCache(napi_env, napi_value, void*) { return false; }
extern "C" bool EdgeCeeFunctionCache(napi_env, napi_value, void*) { return false; }
extern "C" void EdgeCeeCacheFree(void*) {}
extern "C" napi_value EdgeCeeMeasureMemory(napi_env env, int32_t, int32_t) { NoContextify(env); return nullptr; }
extern "C" void EdgeCeeTerminate(napi_env) {}
extern "C" void EdgeCeeContextTidy(napi_env) {}
extern "C" bool EdgeCeeMeasures() { return false; }
extern "C" napi_value EdgeCeeErrorIn(napi_env, unofficial_napi_realm, napi_value, napi_value) { return nullptr; }
extern "C" void* EdgeCeeBellNew() { return nullptr; }
extern "C" bool EdgeCeeBellWait(void*, uint64_t) { return true; }
extern "C" void EdgeCeeBellRing(void*) {}
extern "C" void EdgeCeeBellFree(void*) {}
extern "C" bool EdgeCeeSigintTake() { return false; }
extern "C" void EdgeCeeSigintGive() {}
extern "C" bool EdgeCeeSigintWait() { return false; }
extern "C" void EdgeCeeSigintWake() {}

// Nor modules.
extern "C" void EdgeCeeModuleFree(void*) {}
extern "C" bool EdgeCeeModuleBegin(napi_env env, napi_value) {
  napi_throw_error(env, "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "This engine's provider has no modules");
  return false;
}
extern "C" void* EdgeCeeModuleCompile(napi_env, napi_value, const void*, void*, void*) { return nullptr; }
extern "C" void* EdgeCeeModuleSynthetic(napi_env, napi_value, napi_value, void*, const napi_value*, size_t, napi_value) { return nullptr; }
extern "C" napi_value EdgeCeeModuleRequests(void*) { return nullptr; }
extern "C" napi_value EdgeCeeModuleArray(napi_env, const napi_value*, size_t) { return nullptr; }
extern "C" void EdgeCeeModuleLink(void*, napi_value) {}
extern "C" bool EdgeCeeModuleLinked(void*) { return false; }
extern "C" bool EdgeCeeModuleInstantiate(void*) { return false; }
extern "C" int32_t EdgeCeeModuleReady(void*) { return 1; }
extern "C" napi_value EdgeCeeModuleEvaluate(void*, int32_t (*over)(void*), void* data, int32_t*) {
  if (data != nullptr) (void)over(data);
  return nullptr;
}
extern "C" napi_value EdgeCeeModuleErrorLine(napi_env, napi_value) { return nullptr; }
extern "C" int32_t EdgeCeeModuleStatus(void*) { return 0; }
extern "C" bool EdgeCeeModuleIsAsync(void*) { return false; }
extern "C" napi_value EdgeCeeModuleNamespace(void*) { return nullptr; }
extern "C" void EdgeCeeModulePrintAwaits(void*) {}
extern "C" napi_value EdgeCeeModuleError(void*) { return nullptr; }
extern "C" bool EdgeCeeModuleExport(void*, napi_value, napi_value) { return false; }
extern "C" napi_value EdgeCeeModuleSourceObject(void*) { return nullptr; }
extern "C" void EdgeCeeModuleSetSourceObject(void*, napi_value) {}
extern "C" void EdgeCeeModuleNoSource(void*) {}
extern "C" bool EdgeCeeModuleCache(void*, void*) { return false; }
extern "C" napi_value EdgeCeeModuleFacade(void*) { return nullptr; }
extern "C" bool EdgeCeeModuleHook(napi_env, bool, napi_value) { return true; }
extern "C" bool EdgeCeeModuleSettled(napi_env, napi_value, bool) { return true; }

// Nor WebAssembly from a stream.
extern "C" void EdgeCeeWasmFree(void*) {}
extern "C" void EdgeCeeWasmUrl(napi_env, void*, napi_value) {}
extern "C" bool EdgeCeeWasmBytes(void*, napi_value) { return false; }
extern "C" void EdgeCeeWasmFinish(void*) {}
extern "C" void EdgeCeeWasmAbort(void*, napi_value) {}

// Nor worker threads that the loop is to wait for.
extern "C" bool EdgeCeeWorkGoesOn() { return false; }
""", encoding="utf8")
p = root / "src/bindings/CMakeLists.txt"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + '''

# The bindings that CeeSafe has: their C++ is left out of the build.
if(EDGE_CEESAFE_BINDINGS)
  list(REMOVE_ITEM EDGE_NATIVE_BINDING_SOURCES
    "${EDGE_ROOT}/src/edge_async_wrap.cc"
    "${EDGE_ROOT}/src/edge_os.cc"
    "${EDGE_ROOT}/src/edge_string_decoder.cc"
    "${EDGE_ROOT}/src/edge_signal_wrap.cc"
    "${EDGE_ROOT}/src/edge_encoding.cc"
    "${EDGE_ROOT}/src/edge_url.cc"
    "${EDGE_ROOT}/src/edge_spawn_sync.cc"
    "${EDGE_ROOT}/src/edge_process_wrap.cc"
    "${EDGE_ROOT}/src/edge_http_parser.cc"
    "${EDGE_ROOT}/src/edge_url_pattern.cc"
    "${EDGE_ROOT}/src/edge_cares_wrap.cc"
    "${EDGE_ROOT}/src/edge_udp_wrap.cc"
    "${EDGE_ROOT}/src/edge_buffer.cc"
    "${EDGE_ROOT}/src/edge_tty_wrap.cc"
    "${EDGE_ROOT}/src/edge_pipe_wrap.cc"
    "${EDGE_ROOT}/src/edge_tcp_wrap.cc"
    "${EDGE_ROOT}/src/edge_stream_wrap.cc"
    "${EDGE_ROOT}/src/edge_stream_listener.cc"
    "${EDGE_ROOT}/src/edge_js_stream.cc"
    "${EDGE_ROOT}/src/edge_tls_wrap.cc"
    "${EDGE_ROOT}/src/edge_fs.cc"
    "${EDGE_ROOT}/src/edge_task_queue.cc"
    "${EDGE_ROOT}/src/edge_timers_host.cc"
    "${EDGE_ROOT}/src/edge_errors_binding.cc"
    "${EDGE_ROOT}/src/edge_util.cc"
  )
  list(REMOVE_ITEM EDGE_INTERNAL_BINDING_SOURCES
    "${EDGE_ROOT}/src/internal_binding/binding_async_context_frame.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_async_wrap.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_blob.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_block_list.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_config.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_constants.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_credentials.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_crypto.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_fs.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_fs_dir.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_fs_event_wrap.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_heap_utils.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_http2.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_icu.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_internal_only_v8.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_messaging.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_module_wrap.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_performance.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_permission.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_serdes.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_stream_pipe.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_symbols.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_util.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_v8.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_wasm_web_api.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_worker.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_zlib.cc"
  )
  list(APPEND EDGE_INTERNAL_BINDING_SOURCES "${EDGE_ROOT}/src/internal_binding/edge_worker_ceesafe.cc")
endif()
''', encoding="utf8")
sub("CMakeLists.txt", '''  target_link_libraries(edge_runtime PUBLIC napi_quickjs)
endif()
''', '''  target_link_libraries(edge_runtime PUBLIC napi_quickjs)
endif()
if(EDGE_CEESAFE_BINDINGS)
  # A static library made by `ceesafec build --emit lib`, calling back into N-API and libuv.
  add_library(ceesafe_bindings STATIC IMPORTED GLOBAL)
  set_target_properties(ceesafe_bindings PROPERTIES IMPORTED_LOCATION "${EDGE_CEESAFE_BINDINGS}")
  if(EDGE_NAPI_PROVIDER STREQUAL "bundled-v8")
    target_link_libraries(ceesafe_bindings INTERFACE napi_v8 uv_a)
  else()
    target_link_libraries(ceesafe_bindings INTERFACE napi_quickjs uv_a)
  endif()
  # Compiled as the provider is, for its engine's headers.
  if(EDGE_NAPI_PROVIDER STREQUAL "bundled-v8")
    add_library(ceesafe_napi STATIC ceesafe/napi_memory_v8.cc ceesafe/napi_message_v8.cc ceesafe/napi_report_v8.cc ceesafe/napi_trace_v8.cc ceesafe/napi_heap_v8.cc ceesafe/napi_async_v8.cc ceesafe/napi_errors_v8.cc ceesafe/napi_contextify_v8.cc ceesafe/napi_module_v8.cc ceesafe/napi_wasm_v8.cc ceesafe/napi_platform_v8.cc)
    # Two calls of the provider's go through CeeSafe's extensions: the making of an isolate, before there is a context
    # (napi_wasm_v8.cc), and of V8's platform (napi_platform_v8.cc).
    target_link_options(ceesafe_napi INTERFACE "LINKER:--wrap=_ZN2v87Isolate10InitializeEPS0_RKNS0_12CreateParamsE"
                        "LINKER:--wrap=_ZN2v82V818InitializePlatformEPNS_8PlatformE")
    # The C++'s own objects are marked as it wraps them: a message tells them from an addon's.
    foreach(edge_objects edge_binding_registry edge_loader edge_runtime_core edge_bindings edge_crypto)
      target_compile_definitions(${edge_objects} PRIVATE napi_wrap=EdgeCeeWrap)
    endforeach()
    target_link_libraries(ceesafe_napi PUBLIC napi_v8)
    target_include_directories(ceesafe_napi PRIVATE $<TARGET_PROPERTY:napi_v8,INCLUDE_DIRECTORIES> "${CMAKE_SOURCE_DIR}/deps/uv/include")
    target_compile_definitions(ceesafe_napi PRIVATE $<TARGET_PROPERTY:napi_v8,COMPILE_DEFINITIONS>)
    target_compile_options(ceesafe_napi PRIVATE $<TARGET_PROPERTY:napi_v8,COMPILE_OPTIONS>)
  else()
    add_library(ceesafe_napi STATIC ceesafe/napi_memory.cc)
    target_link_libraries(ceesafe_napi PUBLIC napi_quickjs)
  endif()
  target_link_libraries(ceesafe_bindings INTERFACE ceesafe_napi)
  # zlib's binding, icu's, cares_wrap, tls_wrap and http2 call the libraries Edge.js builds.
  target_link_libraries(ceesafe_bindings INTERFACE OpenSSL::SSL OpenSSL::Crypto zlibstatic edge_brotli edge_zstd edge_icu_common c-ares::cares edge_nghttp2)
  target_link_libraries(edge_runtime PUBLIC ceesafe_bindings)
  # The bindings in the module loader's file that CeeSafe has.
  target_compile_definitions(edge_loader PRIVATE EDGE_CEESAFE_UV=1)
  # The command line and the permission model are CeeSafe's too.
  foreach(edge_objects edge_loader edge_node_api edge_environment_core edge_runtime_core edge_bindings)
    target_compile_definitions(${edge_objects} PRIVATE EDGE_CEESAFE_OPTIONS=1)
  endforeach()
  target_compile_definitions(edge_environment_core PUBLIC EDGE_CEESAFE_OPTIONS=1)
endif()
''')
sub("CMakeLists.txt", """if(ENABLE_TRACING)
  target_compile_definitions(edge_cli PRIVATE ENABLE_TRACING=1)
""", """if(EDGE_CEESAFE_BINDINGS)
  target_compile_definitions(edge_cli PRIVATE EDGE_CEESAFE_OPTIONS=1)
endif()
if(ENABLE_TRACING)
  target_compile_definitions(edge_cli PRIVATE ENABLE_TRACING=1)
""")

# options and permission: CeeSafe reads the command line, NODE_OPTIONS and the files as the process starts. The main
# program then does what Node's StartExecution does, and each env asks for its own options as it begins.
sub("src/edge_loader_bindings.h", "napi_value EdgeInstallOptionsBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallOptionsBinding(napi_env env);  // or CeeSafe\'s\n')
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "static std::vector<std::string> GetEffectiveCliTokens(napi_env env) {",
      "static napi_value OptionsGetNamespaceOptionsInputTypeCallback(")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "static napi_value CreateOptionsBinding(napi_env env) {")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "napi_value EdgeInstallOptionsBinding(napi_env env) {")
sub("src/internal_binding/binding_initializers.h", "napi_value InitPermission(napi_env env);\n",
    'extern "C" napi_value InitPermission(napi_env env);  // or CeeSafe\'s\n')
# The permission model, for the C++ that is still in use. CeeSafe numbers the scopes.
sub("src/edge_runtime.h", 'extern "C" bool EdgeExecArgvHasFlag(const char* flag);  // C, for CeeSafe\n',
    """extern "C" bool EdgeExecArgvHasFlag(const char* flag);  // C, for CeeSafe

enum EdgePermissionScope : size_t { kEdgePermissionRead = 1, kEdgePermissionWrite = 2, kEdgePermissionInspector = 6 };
#ifdef EDGE_CEESAFE_OPTIONS
extern "C" bool EdgeCeePermit(napi_env env, size_t scope, const char* resource, size_t length, bool throws);
#endif
// Whether the env may do this; if not, ERR_ACCESS_DENIED has been thrown when `throws`.
inline bool EdgePermit(napi_env env, EdgePermissionScope scope, const std::string& resource, bool throws = true) {
#ifdef EDGE_CEESAFE_OPTIONS
  return EdgeCeePermit(env, scope, resource.data(), resource.size(), throws);
#else
  return true;
#endif
}
""")
# process.dlopen() where addons are not allowed.
sub("src/edge_process.cc", """napi_value ProcessMethodsDlopenCallback(napi_env env, napi_callback_info info) {
""", """napi_value ProcessMethodsDlopenCallback(napi_env env, napi_callback_info info) {
  if (EdgeExecArgvHasFlag("--no-addons")) {
    ThrowErrorWithCode(env, "ERR_DLOPEN_DISABLED", "Cannot load native addon because loading addons is disabled.");
    return nullptr;
  }
""")
sub("src/edge_compile_cache.cc", '#include "edge_path.h"\n', '#include "edge_path.h"\n#include "edge_runtime.h"\n')
sub("src/edge_compile_cache.cc", """dir.c_str(), cache_tag.c_str(), tagged_directory.c_str());

""", """dir.c_str(), cache_tag.c_str(), tagged_directory.c_str());

  for (const EdgePermissionScope scope : {kEdgePermissionWrite, kEdgePermissionRead}) {
    if (EdgePermit(env, scope, tagged_directory, false)) continue;
    result.status = EnableStatus::kFailed;
    result.message = std::string("Skipping compile cache because ") +
                     (scope == kEdgePermissionWrite ? "write" : "read") + " permission for " + tagged_directory +
                     " is not granted";
    Debug("[compile cache] %s.\\n", result.message.c_str());
    return result;
  }

""")
# The parents of a path are looked at as far as they may be read.
sub("src/edge_module_loader.cc", '#include "edge_process_wrap.h"\n', '#include "edge_process_wrap.h"\n#include "edge_runtime.h"\n')
sub("src/edge_module_loader.cc", """bool TraverseNearestParentPackageConfig(const fs::path& check_path,
""", """bool TraverseNearestParentPackageConfig(napi_env env,
                                        const fs::path& check_path,
""")
sub("src/edge_module_loader.cc", """    if (current_path.empty() || current_path.parent_path() == current_path) {
      return false;
    }
    if (current_path.filename() == "node_modules") {
""", """    if (current_path.empty() || current_path.parent_path() == current_path) {
      return false;
    }
    if (!EdgePermit(env, kEdgePermissionRead, current_path.string(), false)) return false;
    if (current_path.filename() == "node_modules") {
""")
p = root / "src/edge_module_loader.cc"; s = p.read_text(encoding="utf8")
assert s.count("TraverseNearestParentPackageConfig(*check_path,") == 2
p.write_text(s.replace("TraverseNearestParentPackageConfig(*check_path,", "TraverseNearestParentPackageConfig(env, *check_path,"),
             encoding="utf8")
sub("src/edge_module_loader.cc", """  std::optional<fs::path> maybe_path = ParsePathOrFileUrl(path_input);
  if (!maybe_path.has_value()) return UndefinedValue(env);

  SerializedPackageConfigData package_config;
  const ParsePackageStatus status""", """  std::optional<fs::path> maybe_path = ParsePathOrFileUrl(path_input);
  if (!maybe_path.has_value()) return UndefinedValue(env);
  if (!EdgePermit(env, kEdgePermissionRead, path_input)) return nullptr;

  SerializedPackageConfigData package_config;
  const ParsePackageStatus status""")
sub("src/edge_module_loader.cc", """    napi_get_value_bool(env, argv[4], &break_on_first_line);
  }
""", """    napi_get_value_bool(env, argv[4], &break_on_first_line);
  }
  if (break_on_first_line && !EdgePermit(env, kEdgePermissionInspector, "PauseOnNextJavascriptStatement")) return nullptr;
""")

# The env's flags, which the runtime's C++ still reads, are what CeeSafe made of its options.
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "edge_options::EffectiveCliState BuildEffectiveCliStateForCurrentEnv(",
      "void ParseNodeStyleFlagsFromSource(napi_env env, const char* source_text) {")
sub("src/edge_runtime.cc", "bool IsPowerOfTwo(uint64_t value) {\n", """#ifdef EDGE_CEESAFE_OPTIONS
// CeeSafe begins the env's options, and gives them as flags. False with an exception pending.
extern "C" bool EdgeCeeOptionsBegin(napi_env env, void* to, void (*each)(void* to, const char* word, size_t length));

bool BeginOptions(napi_env env) {
  if (EdgeWorkerEnvOwnsProcessState(env)) g_edge_exec_argv = g_edge_cli_exec_argv;
  g_edge_effective_exec_argv.clear();
  const bool begun = EdgeCeeOptionsBegin(env, &g_edge_effective_exec_argv, [](void* to, const char* word, size_t length) {
    static_cast<std::vector<std::string>*>(to)->emplace_back(word, length);
  });
  g_edge_process_title = ExtractProcessTitleFromExecArgv(g_edge_effective_exec_argv);
  if (EdgeWorkerEnvOwnsProcessState(env)) {  // the compile cache's, which is made later here
    EdgeTraceVariable(nullptr, "NODE_DEBUG_NATIVE");
    EdgeTraceVariable(nullptr, "NODE_COMPILE_CACHE");
  }
  return begun;
}
#endif

bool IsPowerOfTwo(uint64_t value) {
""")
sub("src/edge_runtime.cc", """  ParseNodeStyleFlagsFromSource(env, source_text);
""", """#ifdef EDGE_CEESAFE_OPTIONS
  if (!BeginOptions(env)) {
    if (error_out != nullptr) *error_out = "Failed to read the options";
    return 1;
  }
#else
  ParseNodeStyleFlagsFromSource(env, source_text);
#endif
""")

# The main program.
sub("src/edge_cli.cc", """  const std::string engine_flags = BuildSupportedV8Flags(
      options.raw_exec_argv != nullptr ? *options.raw_exec_argv
                                       : std::vector<std::string>{});
""", """#ifdef EDGE_CEESAFE_OPTIONS
  const std::string engine_flags;  // CeeSafe has given them to V8
#else
  const std::string engine_flags = BuildSupportedV8Flags(
      options.raw_exec_argv != nullptr ? *options.raw_exec_argv
                                       : std::vector<std::string>{});
#endif
""")
sub("src/edge_cli.cc", """int EdgeRunCli(int argc, const char* const* argv, std::string* error_out) {
""", """#ifdef EDGE_CEESAFE_OPTIONS
// CeeSafe reads the command line. EdgeCeeStart answers -1 for a process that goes on, or how it ends, having said why.
extern "C" int EdgeCeeStart(int argc, const char* const* argv);
extern "C" void EdgeCeeStartWords(int which, void* to, void (*each)(void* to, const char* word, size_t length));
extern "C" bool EdgeCeeStartOn(const char* option);
extern "C" void EdgeCeeEngineFlags(const char* flags, size_t length);

namespace {

enum StartWords { kStartUsed, kStartRest, kStartFlags, kStartOfHost, kStartRun, kStartCompletion };

std::vector<std::string> ReadStartWords(StartWords which) {
  std::vector<std::string> words;
  EdgeCeeStartWords(which, &words, [](void* to, const char* word, size_t length) {
    static_cast<std::vector<std::string>*>(to)->emplace_back(word, length);
  });
  return words;
}

int RunPrecompileFromCli(const std::vector<std::string>& paths,
                         bool without_cache,
                         const RuntimeInitOptions& init_options,
                         std::string* error_out) {
  static constexpr std::pair<const char*, const char*> kOthers[] = {
      {"--check", "--check"},       {"[has_eval_string]", "--eval"}, {"--interactive", "--interactive"},
      {"--test", "--test"},         {"--watch", "--watch"},
  };
  const char* conflicting = without_cache ? "--no-bytecode-cache" : nullptr;
  for (const auto& [option, name] : kOthers) {
    if (conflicting == nullptr && EdgeCeeStartOn(option)) conflicting = name;
  }
  if (conflicting != nullptr || paths.empty()) {
    *error_out = FormatCliError(conflicting != nullptr
                                    ? std::string("either --precompile or ") + conflicting + " can be used, not both"
                                    : "--precompile requires at least one file or directory");
    return 9;
  }
  return RunWithFreshEnv([&](napi_env env) { return edge_precompile::RunPrecompile(env, paths, error_out); }, error_out,
                         init_options);
}

// The rest of Node's start, and what its StartExecution chooses between.
int RunStartedCli(int argc, const char* const* argv, std::string* error_out) {
  if (const int ended = EdgeCeeStart(argc, argv); ended >= 0) return ended;

  if (const std::vector<std::string> run = ReadStartWords(kStartRun); !run.empty() && !run[0].empty()) {
    int from = 1;
    while (from < argc && std::strcmp(argv[from], "--") != 0) ++from;
    const int ended =
        RunCliPackageScript(run[0], std::vector<std::string>(argv + std::min(from + 1, argc), argv + argc), error_out);
    if (!error_out->empty() && error_out->back() == '\\n') error_out->pop_back();  // main() ends it with one
    return ended;
  }
  if (EdgeCeeStartOn("--version")) {
    std::cout << NODE_COMPAT_VERSION << "\\n";
    return 0;
  }
  if (EdgeCeeStartOn("--completion-bash")) {
    for (const std::string& text : ReadStartWords(kStartCompletion)) std::cout << text << "\\n";
    return 0;
  }
  if (EdgeCeeStartOn("--v8-options")) {
    EdgeCeeEngineFlags("--help", 6);  // V8 prints them, and ends the process
    return 0;
  }

  EdgeSetExecArgv(ReadStartWords(kStartUsed));
  const std::vector<std::string> flags = ReadStartWords(kStartFlags);
  std::vector<std::string> rest = ReadStartWords(kStartRest);
  // Builtins' bytecode is cached unless told not to be, and that of the user's files only when told so.
  bool precompile = false;
  int cache = 0;
  for (const std::string& word : ReadStartWords(kStartOfHost)) {
    if (word == "--precompile") precompile = true;
    if (word == "--bytecode-cache") cache = 1;
    if (word == "--no-bytecode-cache") cache = -1;
  }
  // A syntax check writes nothing next to what it checks.
  const bool check = EdgeCeeStartOn("--check");
  if (cache == -1 || check) {
    edge_bytecode_cache::SetCacheDisabledFromCli();
  } else if (cache == 1 || precompile) {
    edge_bytecode_cache::SetSidecarsEnabledFromCli();
  }

  RuntimeInitOptions init_options;
  init_options.raw_exec_argv = &flags;
  init_options.effective_exec_argv = &flags;
  EdgeSetScriptArgv(rest);
  if (precompile) return RunPrecompileFromCli(rest, cache == -1, init_options, error_out);

  const std::string first = rest.empty() ? "" : rest[0];
  const bool interactive = EdgeCeeStartOn("--interactive");
  const char* main = nullptr;
  if (first == "inspect") {
    main = "internal/main/inspect";
  } else if (EdgeCeeStartOn("--help")) {
    main = "internal/main/print_help";
  } else if (EdgeCeeStartOn("--prof-process")) {
    main = "internal/main/prof_process";
  } else if (EdgeCeeStartOn("[has_eval_string]") && !interactive) {
    main = "internal/main/eval_string";
  } else if (check) {
    main = "internal/main/check_syntax";
  } else if (EdgeCeeStartOn("--test")) {
    main = "internal/main/test_runner";
  } else if (EdgeCeeStartOn("--watch")) {
    main = "internal/main/watch_mode";
  } else if (!first.empty() && first != "-") {
    rest.erase(rest.begin());
    EdgeSetScriptArgv(rest);
    return EdgeRunCliScript(first.c_str(), &flags, error_out);
  } else if (interactive || StdinIsTTY()) {
    PrepareEnvForRepl();
    main = "internal/main/repl";
  } else {
    main = "internal/main/eval_stdin";
  }
  return RunCliBuiltin(";", main, nullptr, error_out, init_options);
}

}  // namespace
#endif  // EDGE_CEESAFE_OPTIONS

int EdgeRunCli(int argc, const char* const* argv, std::string* error_out) {
""")
sub("src/edge_cli.cc", """  if (argc > 1 && argv[1] != nullptr &&
      (std::strcmp(argv[1], "-v") == 0 || std::strcmp(argv[1], "--version") == 0)) {
""", """#ifdef EDGE_CEESAFE_OPTIONS
  EDGE_STARTUP_TRACE(startup_trace, "cli.dispatch.started");
  return RunStartedCli(argc, argv, error_out);
#else
  if (argc > 1 && argv[1] != nullptr &&
      (std::strcmp(argv[1], "-v") == 0 || std::strcmp(argv[1], "--version") == 0)) {
""")
sub("src/edge_cli.cc", """  return EdgeRunCliScript(argv[script_index], &effective_state.effective_tokens, error_out);
}
""", """  return EdgeRunCliScript(argv[script_index], &effective_state.effective_tokens, error_out);
#endif  // EDGE_CEESAFE_OPTIONS
}
""")
# --trace-env: what the C++ reads as it starts.
sub("src/edge_runtime.h", "enum EdgePermissionScope : size_t {", """// Says that a variable of the env, or of the process for a null env, was used, if it is to be said.
#ifdef EDGE_CEESAFE_OPTIONS
extern "C" void EdgeCeeTraceVariable(napi_env env, const char* what, const char* name, size_t length);
inline void EdgeTraceVariable(napi_env env, std::string_view name) { EdgeCeeTraceVariable(env, "get", name.data(), name.size()); }
#else
inline void EdgeTraceVariable(napi_env, std::string_view) {}
#endif

enum EdgePermissionScope : size_t {""")
sub("src/edge_runtime.cc", """  if (const char* env = std::getenv("OPENSSL_CONF"); env != nullptr && env[0] != '\\0') {
""", """  EdgeTraceVariable(nullptr, "OPENSSL_CONF");
  if (const char* env = std::getenv("OPENSSL_CONF"); env != nullptr && env[0] != '\\0') {
""")
# A heap that OpenSSL will not have is said, and done without.
sub("src/edge_runtime.cc", """  if (secure_heap < 2) return true;
""", """  if (secure_heap == 0) return true;
""")
sub("src/edge_runtime.cc", """    if (error_out != nullptr) {
      *error_out = "Failed to initialize OpenSSL secure heap";
    }
    return false;
""", """    std::fprintf(stderr, "Unable to initialize openssl secure heap.\\n");
""")
sub("src/edge_runtime.cc", """  if (!IsPowerOfTwo(secure_heap)) {
""", """  if (secure_heap != 1 && !IsPowerOfTwo(secure_heap)) {
""")
# V8 is given --expose-gc itself, and --no-expose-gc.
sub("src/edge_runtime.cc", """bool ShouldExposeGc() {
""", """bool ShouldExposeGc() {
#ifdef EDGE_CEESAFE_OPTIONS
  return false;
#endif
""")
# A script runs in the folder that the process was started in, whatever a variable of Node's test runner says or its path
# looks like.
sub("src/edge_runtime.cc", """  std::string restore_cwd;
#if !defined(_WIN32)
  {
    const char* node_test_dir = std::getenv("NODE_TEST_DIR");
    if (node_test_dir != nullptr && fs_script_path != nullptr) {
      const std::string script_path_s(fs_script_path);
      const std::string test_dir_s(node_test_dir);
      if (!test_dir_s.empty() && script_path_s.rfind(test_dir_s, 0) == 0) {
        char cwd_buf[4096] = {'\\0'};
        if (getcwd(cwd_buf, sizeof(cwd_buf)) != nullptr) {
          restore_cwd = cwd_buf;
        }
        const std::size_t pos = test_dir_s.find_last_of('/');
        if (pos != std::string::npos) {
          const std::string node_root = test_dir_s.substr(0, pos);
          chdir(node_root.c_str());
        }
      }
    }
    if (restore_cwd.empty() && fs_script_path != nullptr) {
      const std::string script_path_s(fs_script_path);
      constexpr std::string_view kVendoredTestAlias = "/.workspace/test/";
      constexpr std::string_view kVendoredWorkspaceDir = "/.workspace";
      const std::size_t alias_pos = script_path_s.find(kVendoredTestAlias);
      if (alias_pos != std::string::npos) {
        char cwd_buf[4096] = {'\\0'};
        if (getcwd(cwd_buf, sizeof(cwd_buf)) != nullptr) {
          const std::string cwd(cwd_buf);
          const std::string alias_root =
              script_path_s.substr(0, alias_pos + kVendoredWorkspaceDir.size());
          if (cwd == alias_root) {
            restore_cwd = cwd;
            const std::string inferred_test_dir = script_path_s.substr(0, alias_pos);
            if (!inferred_test_dir.empty()) {
              chdir(inferred_test_dir.c_str());
            }
          }
        }
      }
    }
  }
#endif
""", "")
sub("src/edge_runtime.cc", """#if !defined(_WIN32)
  if (!restore_cwd.empty()) {
    chdir(restore_cwd.c_str());
  }
#endif
""", "")
# --disable-proto, in the env's own context, once its primordials are taken, and in each that vm makes.
sub("src/edge_runtime.cc", """  if (!execute_bootstrapper("internal/per_context/domexception", nullptr)) {
""", """#ifdef EDGE_CEESAFE_OPTIONS
  if (EdgeCeeDisablesProto()) {
    napi_value object = nullptr;
    napi_value prototype = nullptr;
    if (napi_get_named_property(env, global, "Object", &object) != napi_ok ||
        napi_get_named_property(env, object, "prototype", &prototype) != napi_ok ||
        !EdgeCeeDisableProto(env, prototype)) {
      if (error_out != nullptr) *error_out = "Failed to disable __proto__";
      return 1;
    }
  }
#endif
  if (!execute_bootstrapper("internal/per_context/domexception", nullptr)) {
""")
sub("src/edge_runtime.h", """extern "C" bool EdgeCeePermit(""", """extern "C" bool EdgeCeeDisablesProto();
extern "C" bool EdgeCeeDisableProto(napi_env env, napi_value prototype);
extern "C" bool EdgeCeePermit(""")

# report: CeeSafe makes every one, of whatever asks for it, and ends the process after a fatal error as Node does. Edge.js
# says what it is made of.
sub("src/edge_process.h", "napi_value EdgeGetReportBinding(napi_env env);\n",
    'extern "C" napi_value EdgeGetReportBinding(napi_env env);  // or CeeSafe\'s\n'
    'extern "C" napi_env EdgeCeeCurrentEnv();\n'
    'extern "C" void EdgeCeeFatalError(napi_env env, const char* location, const char* message);\n'
    'extern "C" void EdgeCeeOutOfMemory(napi_env env, const char* location, bool is_heap_oom, const char* detail);\n')
guard("src/edge_process.cc", "EDGE_CEESAFE_OPTIONS", "void AppendWorkerReportsToReport(napi_env env, napi_value workers) {",
      "[[noreturn]] void OomErrorReportCallback(napi_env env,")
guard("src/edge_process.cc", "EDGE_CEESAFE_OPTIONS", "bool WriteReportForUncaughtExceptionImpl(napi_env env, napi_value exception) {",
      "void ReportBindingFinalize(napi_env env, void* data, void* hint) {")
sub("src/edge_process.cc", "  FatalErrorReportCallback(env, location, message);\n", """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeFatalError(env, location, message);
  std::abort();
#else
  FatalErrorReportCallback(env, location, message);
#endif
""")
sub("src/edge_process.cc", "  OomErrorReportCallback(env, location, is_heap_oom, detail);\n", """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeOutOfMemory(env, location, is_heap_oom, detail);
  std::abort();
#else
  OomErrorReportCallback(env, location, is_heap_oom, detail);
#endif
""")
guard("src/edge_process.cc", "EDGE_CEESAFE_OPTIONS", "napi_value EdgeGetReportBinding(napi_env env) {",
      "bool EdgeWriteReportForUncaughtException(napi_env env, napi_value exception) {")
s = root / "src/edge_process.cc"
s.write_text(s.read_text(encoding="utf8") + """
#ifdef EDGE_CEESAFE_OPTIONS
#ifdef __GLIBC__
#include <gnu/libc-version.h>
#endif
// For CeeSafe's report: this program and its system, the versions of its parts, or its release.
extern "C" void EdgeCeeVersions(int32_t which, void* to, void (*each)(void* to, const char* name, const char* value)) {
  if (which == 0) {
    each(to, "nodejsVersion", "v" NODE_COMPAT_VERSION_STRING);
#ifdef __GLIBC__
    each(to, "glibcVersionRuntime", gnu_get_libc_version());
    each(to, "glibcVersionCompiler", (std::to_string(__GLIBC__) + "." + std::to_string(__GLIBC_MINOR__)).c_str());
#endif
  } else if (which == 1) {
    each(to, "arch", DetectArch());
    each(to, "platform", DetectPlatform());
  } else if (which == 2) {
    each(to, "node", NODE_COMPAT_VERSION_STRING);
    for (const auto& entry : BuildProcessVersionEntries(true)) {
      if (!entry.value.empty()) each(to, entry.key, entry.value.c_str());
    }
  } else {
    const std::string files = std::string("https://nodejs.org/download/release/v") + NODE_COMPAT_VERSION_STRING + "/node-v" +
                              NODE_COMPAT_VERSION_STRING;
    each(to, "name", "node");
#if NODE_VERSION_IS_LTS
    each(to, "lts", NODE_VERSION_LTS_CODENAME);
#endif
    each(to, "headersUrl", (files + "-headers.tar.gz").c_str());
    each(to, "sourceUrl", (files + ".tar.gz").c_str());
  }
}
#endif
""", encoding="utf8")
sub("src/node_api.cc", '#include "edge_module_loader.h"\n', '#include "edge_module_loader.h"\n#include "edge_process.h"\n')
sub("src/edge_process.cc", """    auto& state = EnsureReportState(env);
    DeleteRefIfPresent(env, &state.binding_ref);
""", """#ifndef EDGE_CEESAFE_OPTIONS
    auto& state = EnsureReportState(env);
    DeleteRefIfPresent(env, &state.binding_ref);
""")
sub("src/edge_process.cc", """    state.sequence = 0;
  }
""", """    state.sequence = 0;
#endif
  }
""")
sub("src/node_api.cc", """  std::fprintf(stderr, "FATAL ERROR: %.*s %.*s\\n", static_cast<int>(loc_len), loc,
""", """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeFatalError(EdgeCeeCurrentEnv(), std::string(loc, loc_len).c_str(), std::string(msg, msg_len).c_str());
#endif
  std::fprintf(stderr, "FATAL ERROR: %.*s %.*s\\n", static_cast<int>(loc_len), loc,
""")

# trace_events: V8's tracing is on, and Node's own events join V8's. CeeSafe has the binding, the file and the events of
# its bindings (trace.cee); these are those of the C++.
(root / "src/edge_ceesafe_trace.h").write_text(
    (pathlib.Path(__file__).parent / "trace.h").read_text(encoding="utf8"), encoding="utf8")
sub("src/edge_loader_bindings.h", "napi_value EdgeInstallTraceEventsBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallTraceEventsBinding(napi_env env);  // or CeeSafe\'s\n')
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "static napi_value TraceEventsTrace(napi_env env, napi_callback_info /*info*/) {",
      "static napi_value GetOrCreateTraceEventsBinding(napi_env env) {")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "napi_value EdgeInstallTraceEventsBinding(napi_env env) {")
sub("src/edge_module_loader.cc", '#include "edge_trace.h"\n', '#include "edge_trace.h"\n#include "edge_ceesafe_trace.h"\n')
sub("src/edge_environment.cc", '#include "edge_worker_env.h"\n', '#include "edge_worker_env.h"\n#include "edge_ceesafe_trace.h"\n')
for start, name in (
                    ("void Environment::RunCleanup(bool close_event_loop) {\n", "RunCleanup"),
                    ("void Environment::RunAtExitCallbacks() {\n", "AtExit")):
    sub("src/edge_environment.cc", start, start + """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeTraceSpan trace(kEdgeTraceEnvironment, "%s");
#endif
""" % name)
sub("src/edge_runtime.cc", '#include "internal_binding/binding_performance.h"\n', '#include "internal_binding/binding_performance.h"\n#include "edge_ceesafe_trace.h"\n')
sub("src/edge_runtime.cc", """    EdgeAsyncWrapDrainDestroyIds(env);
    EmitProcessLifecycleEvent(env, "beforeExit", before_exit_code);
""", """    {
#ifdef EDGE_CEESAFE_OPTIONS
      EdgeCeeTraceSpan trace(kEdgeTraceEnvironment, "BeforeExit");
#endif
      EdgeAsyncWrapDrainDestroyIds(env);
      EmitProcessLifecycleEvent(env, "beforeExit", before_exit_code);
    }
""")
sub("src/edge_process.cc", '#include "edge_worker_env.h"\n', '#include "edge_worker_env.h"\n#include "edge_ceesafe_trace.h"\n')
sub("src/edge_process.cc", """    (void)uv_set_process_title(g_process_title.c_str());
  } else {
    EdgeWorkerEnvSetProcessTitle(env, title);
""", """    (void)uv_set_process_title(g_process_title.c_str());
#ifdef EDGE_CEESAFE_OPTIONS
    EdgeCeeTraceTitle(g_process_title.c_str());
#endif
  } else {
    EdgeWorkerEnvSetProcessTitle(env, title);
""")
sub("src/edge_cli.cc", '#include "edge_worker_env.h"\n', '#include "edge_worker_env.h"\n#include "edge_ceesafe_trace.h"\n')
sub("src/edge_cli.cc", "  // perf_hooks' time origin, the process's first static, and v8Start.\n", """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeTraceBegin();
#endif
  // perf_hooks' time origin, the process's first static, and v8Start.
""")
sub("src/edge_cli.cc", '  EDGE_STARTUP_TRACE(startup_trace, "cli.env.create-napi-env");\n', """#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeTraceFirst(reinterpret_cast<uintptr_t>(env));
#endif
  EDGE_STARTUP_TRACE(startup_trace, "cli.env.create-napi-env");
""")
# async resources that addons and the C++ make through N-API, when their type is one of Node's own.
sub("src/node_api.cc", '#include "edge_process.h"\n', '#include "edge_process.h"\n#include "edge_ceesafe_trace.h"\n')
sub("src/node_api.cc", "void DestroyAsyncContext(napi_async_context async_context) {\n", """void TraceAsyncContext(char step, napi_async_context async_context) {
#ifdef EDGE_CEESAFE_OPTIONS
  if (!EdgeCeeTraceOn(kEdgeTraceAsyncHooks)) return;
  EdgeCeeTraceAsync(step, async_context->resource_type.c_str(), async_context->async_id,
                    step == 'i' ? EdgeAsyncWrapCurrentExecutionAsyncId(async_context->env) : 0,
                    async_context->trigger_async_id);
#endif
}

void DestroyAsyncContext(napi_async_context async_context) {
""")
sub("src/node_api.cc", "  async_context->destroyed = true;\n", "  async_context->destroyed = true;\n  TraceAsyncContext('d', async_context);\n")
sub("src/node_api.cc", """  EdgeAsyncWrapEmitInitString(env,
                             async_context->async_id,
""", """  TraceAsyncContext('i', async_context);
  EdgeAsyncWrapEmitInitString(env,
                             async_context->async_id,
""")
sub("src/node_api.cc", """  EdgeAsyncWrapPushContext(
      env, async_context->async_id, async_context->trigger_async_id, resource);
""", """  TraceAsyncContext('b', async_context);
  EdgeAsyncWrapPushContext(
      env, async_context->async_id, async_context->trigger_async_id, resource);
""")
sub("src/node_api.cc", """  (void)EdgeAsyncWrapPopContext(env, async_context->async_id);
  if (restore_frame)""", """  (void)EdgeAsyncWrapPopContext(env, async_context->async_id);
  TraceAsyncContext('a', async_context);
  if (restore_frame)""")
# The env's time starts with it, as Node's does, and not with the first who asks: lib/ takes a time of 0 for none.
sub("src/edge_environment.cc", "Environment::Environment(napi_env env) : env_(env) {\n", """Environment::Environment(napi_env env) : env_(env) {
  timer_base_ms_ = static_cast<double>(uv_hrtime() / 1000000);
""")
sub("src/edge_environment.cc", "Environment::~Environment() {\n", """Environment::~Environment() {
#ifdef EDGE_CEESAFE_OPTIONS
  if (EdgeCeeTraceOn(kEdgeTraceEnvironment)) {
    EdgeCeeTraceAdd(kEdgeTraceEnvironment, 'e', "Environment", 11, reinterpret_cast<uintptr_t>(env_), 0, nullptr, 0);
  }
#endif
""")
# async_wrap's Providers are all of Node's: lib/ leaves the events of those to the native layer.
sub("src/internal_binding/binding_async_wrap.cc", """  if (napi_create_object(env, &out) != napi_ok || out == nullptr) return nullptr;
  SetNamedUint32(env, out, "NONE", 0);
""", """  if (napi_create_object(env, &out) != napi_ok || out == nullptr) return nullptr;
#ifdef EDGE_CEESAFE_OPTIONS
  for (size_t i = 0; const char* name = EdgeCeeProvider(i); ++i) SetNamedUint32(env, out, name, static_cast<uint32_t>(i));
  return out;
#endif
  SetNamedUint32(env, out, "NONE", 0);
""")
sub("src/internal_binding/binding_async_wrap.cc", '#include "edge_environment.h"\n', '#include "edge_environment.h"\n#include "edge_ceesafe_trace.h"\n')
# An uncaught error ends the process without its hooks, but not without its trace.
for exit in ("std::_Exit(fatal_status);", "std::_Exit(exit_code);", "std::_Exit(kExceptionInFatalExceptionHandler);"):
    sub("src/edge_runtime.cc", exit, "ExitTraced(%s" % exit[len("std::_Exit("):])
sub("src/edge_runtime.cc", '#include "edge_ceesafe_trace.h"\n', """#include "edge_ceesafe_trace.h"

[[noreturn]] static void ExitTraced(int code) {
#ifdef EDGE_CEESAFE_OPTIONS
  EdgeCeeTraceFinish();
#endif
  std::_Exit(code);
}
""")
# async_wrap: its functions get C names, and what it asks of the runtime too. An exit that it makes is traced as others are.
p = root / "src/edge_async_wrap.h"
s = p.read_text(encoding="utf8")
p.write_text(re.sub(r"^(?=(?:\w+\*?|const char\*) EdgeAsyncWrap\w+\()", 'extern "C" ', s, flags=re.M), encoding="utf8")
p = root / "src/edge_runtime.cc"
p.write_text(p.read_text(encoding="utf8") + """
// For CeeSafe's async_wrap.
extern "C" bool EdgeCeeAbortsOnUncaught() { return ShouldAbortOnUncaughtException(); }
extern "C" void EdgeCeeExit(int32_t code) { ExitTraced(code); }
extern "C" bool EdgeCeeStopping(napi_env env) {
  return !EdgeEnvironmentCanCallIntoJs(env) || ShouldSuppressExceptionsForExit(env);
}
""", encoding="utf8")
sub("src/edge_runtime.cc", """    handled_top_level_exception = true;
  }

  (void)DrainProcessTickCallback(env);
""", """    handled_top_level_exception = true;
  }
  (void)EdgeAsyncWrapPopContext(env, 1);

  (void)DrainProcessTickCallback(env);
""")
# timers and task_queue: an env's timer, its check phase and the end of a callback scope are CeeSafe's (env_loop.cee).
p = root / "src/edge_timers_host.h"
s = p.read_text(encoding="utf8")
p.write_text(re.sub(r"^(?=(?:\w+) Edge(?!TimersHost)\w+\()", 'extern "C" ', s, flags=re.M), encoding="utf8")
p = root / "src/edge_task_queue.h"
s = p.read_text(encoding="utf8")
p.write_text(re.sub(r"^(?=(?:\w+) Edge\w+\()", 'extern "C" ', s, flags=re.M), encoding="utf8")
sub("src/edge_runtime.h", "napi_status EdgeRunCallbackScopeCheckpoint(napi_env env);\n",
    'extern "C" napi_status EdgeRunCallbackScopeCheckpoint(napi_env env);  // or CeeSafe\'s\n')
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "napi_status EdgeRunCallbackScopeCheckpoint(napi_env env) {\n")
guard("src/edge_environment.cc", "EDGE_CEESAFE_OPTIONS", "void StopLoopOnJsError(edge::Environment* env) {\n")
guard("src/edge_environment.cc", "EDGE_CEESAFE_OPTIONS", "bool Environment::EnsureTimerHandleLocked() {\n",
      "bool Environment::EnsureImmediateIdleHandleLocked() {\n")
guard("src/edge_environment.cc", "EDGE_CEESAFE_OPTIONS", "void Environment::ScheduleTimerFromExpiry(double next_expiry, double now_ms) {\n")
guard("src/edge_environment.cc", "EDGE_CEESAFE_OPTIONS", "napi_status Environment::InitializeTimers() {\n",
      "void Environment::ToggleImmediateRef(bool ref) {\n")
guard("src/edge_environment.cc", "EDGE_CEESAFE_OPTIONS", "void Environment::OnTimer(uv_timer_t* handle) {\n",
      "void Environment::OnImmediateCheck(uv_check_t* handle) {\n")
guard("src/edge_runtime_platform_v8.cc", "EDGE_CEESAFE_OPTIONS", "napi_status EdgeRuntimePlatformEnqueueTask(napi_env env,\n",
      "bool EdgeRuntimePlatformHasRefedImmediateTasks(napi_env env) {\n")
# The C++'s own queue of native immediates goes too, and its test with it.
guard("tests/runners/test_0_runtime_phase01.cc", "EDGE_CEESAFE_OPTIONS", "void RunPlatformImmediateTask(napi_env env, void* data) {\n")
guard("tests/runners/test_0_runtime_phase01.cc", "EDGE_CEESAFE_OPTIONS",
      "TEST_F(Test0RuntimePhase01, NativeImmediateQueueRunsBeforeJsImmediatesAndDrainsNestedTasks) {\n")
sub("src/edge_environment.h", "  double GetNowMs();\n", "  double GetNowMs();\n  double timer_base_ms() const { return timer_base_ms_; }\n")
p = root / "src/edge_environment.cc"
p.write_text(p.read_text(encoding="utf8") + """
// For CeeSafe's env_loop.cee.
extern "C" uint64_t EdgeCeeTimerBase(napi_env env) {
  auto* environment = EdgeEnvironmentGet(env);
  return static_cast<uint64_t>(environment != nullptr ? environment->timer_base_ms() : 0);
}

extern "C" bool EdgeCeeEnvRuns(napi_env env) {
  auto* environment = EdgeEnvironmentGet(env);
  return environment != nullptr && environment->can_call_into_js() && !environment->exiting();
}

extern "C" size_t EdgeCeeScopeDepth(napi_env env, bool more) {
  auto* environment = EdgeEnvironmentGet(env);
  if (environment == nullptr) return 0;
  if (more) {
    environment->IncrementCallbackScopeDepth();
  } else {
    environment->DecrementCallbackScopeDepth();
  }
  return environment->callback_scope_depth();
}
""", encoding="utf8")
# Ticks that an exception left waiting are for the next callback scope, as in Node, and the microtasks for after them:
# the loop's own checkpoint does not come between while there is a callback to come.
sub("src/edge_runtime.cc", """  EdgeCallbackTrace(env,
                    "provider.checkpoint.begin",
""", """#ifdef EDGE_CEESAFE_OPTIONS
  bool ticks_wait = false;
  if (has_runnable_work && EdgeGetTaskQueueFlags(env, &ticks_wait, nullptr) && ticks_wait) return napi_ok;
#endif
  EdgeCallbackTrace(env,
                    "provider.checkpoint.begin",
""")
# errors and util: both bindings, and what becomes of an error that nobody caught, which Edge.js had in three versions
# with text of its own around them: errors.cee is Node's one, and the runtime hands it each error that it takes from the
# engine. It has said all that there is to say when it gives an exit code.
sub("src/edge_errors_binding.h", "napi_value EdgeGetOrCreateErrorsBinding(napi_env env);\n",
    'extern "C" napi_value EdgeGetOrCreateErrorsBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitUtil(napi_env env);\n",
    'extern "C" napi_value InitUtil(napi_env env);  // or CeeSafe\'s\n')
sub("src/binding_registry/binding_list.h", "  V(types, EdgeGetTypesBinding)                \\\n", "  V(types, EDGE_TYPES_BINDING)                 \\\n")
sub("src/edge_util.h", "napi_value EdgeGetTypesBinding(napi_env env);\n", """#ifdef EDGE_CEESAFE_OPTIONS
extern "C" napi_value InitTypes(napi_env env);
#define EDGE_TYPES_BINDING InitTypes
#else
napi_value EdgeGetTypesBinding(napi_env env);
#define EDGE_TYPES_BINDING EdgeGetTypesBinding
#endif
""")
sub("src/edge_util.h", "napi_value EdgeCreatePrivateSymbolsObject(napi_env env);\n",
    'extern "C" napi_value EdgeCreatePrivateSymbolsObject(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_module_loader.h", "void EdgeSetPrivateSymbols(napi_env env, napi_value private_symbols);\n",
    'extern "C" void EdgeSetPrivateSymbols(napi_env env, napi_value private_symbols);  // C, for CeeSafe\n')
sub("src/edge_module_loader.cc", """napi_value EdgeGetInternalBinding(napi_env env) {
""", """// lib/'s requireBuiltin(), once it has said so, for CeeSafe.
extern "C" napi_value EdgeCeeRequireBuiltin(napi_env env) {
  ModuleLoaderState* state = env != nullptr ? GetModuleLoaderState(env) : nullptr;
  return state == nullptr || state->finalized ? nullptr : GetRefValue(env, state->require_builtin_loader_ref);
}

napi_value EdgeGetInternalBinding(napi_env env) {
""")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "static napi_value TraceEventsTrace(napi_env env, napi_callback_info /*info*/) {\n",
      "static napi_value GetOrCreateTraceEventsBinding(napi_env env) {\n")
guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", "napi_value EdgeInstallTraceEventsBinding(napi_env env) {\n")
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "std::string GetAssertThrowsExceptionLineForStderr(napi_env env, napi_value exception) {\n",
      "std::string FormatUncaughtExceptionForStderr(napi_env env,\n")
sub("src/edge_runtime.cc", """std::string GetAndClearPendingException(napi_env env, bool* is_process_exit, int* process_exit_code) {
""", """#ifdef EDGE_CEESAFE_OPTIONS
// What is wrong when an env cannot start: the pending exception's stack, or the exception as text.
std::string GetAndClearPendingException(napi_env env, bool*, int*) {
  bool pending = false;
  napi_value exception = nullptr;
  if (napi_is_exception_pending(env, &pending) != napi_ok || !pending ||
      napi_get_and_clear_last_exception(env, &exception) != napi_ok || exception == nullptr) {
    return "";
  }
  const std::string stack = GetNamedStringProperty(env, exception, "stack");
  return !stack.empty() ? stack : NapiValueToUtf8(env, exception);
}
#else
std::string GetAndClearPendingException(napi_env env, bool* is_process_exit, int* process_exit_code) {
""")
sub("src/edge_runtime.cc", """int GetProcessExitCode(napi_env env, bool* has_exit_code) {
""", """#endif  // EDGE_CEESAFE_OPTIONS

int GetProcessExitCode(napi_env env, bool* has_exit_code) {
""")
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "// Whether lib/ has begun to emit 'exit'.\n", "bool HasActiveDomainErrorHandler(napi_env env) {\n")
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "bool HasUncaughtExceptionCaptureCallback(napi_env env) {\n",
      "int HandlePendingExceptionAfterLoopStep(napi_env env, std::string* error_out) {\n")
sub("src/edge_runtime.cc", """// Mirrors Node's InternalCallbackScope by invoking the callback retained by
""", """#ifdef EDGE_CEESAFE_OPTIONS
// The exit code that the env ends with for `exception`, which nobody caught, or -1 when lib/ took it.
int HandleUncaughtException(napi_env env, napi_value exception) {
  const int code = EdgeCeeUncaught(env, exception);
  if (code >= 0 && !ShouldSuppressExceptionsForExit(env)) return code;
  // Whatever waits is of no use to the loop: what unwinds for the end of the env, or an error of asking lib/.
  bool pending = false;
  napi_value ignored = nullptr;
  if (napi_is_exception_pending(env, &pending) == napi_ok && pending) (void)napi_get_and_clear_last_exception(env, &ignored);
  if (ShouldSuppressExceptionsForExit(env)) (void)unofficial_napi_cancel_terminate_execution(env);
  return -1;
}

int HandlePendingExceptionAfterLoopStep(napi_env env, std::string* error_out) {
  edge::HandleScope handle_scope(env);
  if (!handle_scope.is_open()) {
    if (error_out != nullptr) *error_out = "Failed to open handle scope";
    return 1;
  }
  bool pending = false;
  napi_value exception = nullptr;
  if (napi_is_exception_pending(env, &pending) != napi_ok || !pending ||
      napi_get_and_clear_last_exception(env, &exception) != napi_ok) {
    return -1;
  }
  if (ShouldSuppressExceptionsForExit(env)) {
    (void)unofficial_napi_cancel_terminate_execution(env);
    return -1;
  }
  return HandleUncaughtException(env, exception);
}
#endif  // EDGE_CEESAFE_OPTIONS

// Mirrors Node's InternalCallbackScope by invoking the callback retained by
""")
sub("src/edge_runtime.cc", """  PendingExceptionInfo top_level_exception = {};
  if (TakePendingExceptionInfo(env, &top_level_exception) &&
""", """#ifdef EDGE_CEESAFE_OPTIONS
  if (napi_is_exception_pending(env, &handled_top_level_exception) == napi_ok && handled_top_level_exception) {
    const int exception_status = HandlePendingExceptionAfterLoopStep(env, error_out);
    if (exception_status >= 0) return exception_status;
  }
#else
  PendingExceptionInfo top_level_exception = {};
  if (TakePendingExceptionInfo(env, &top_level_exception) &&
""")
sub("src/edge_runtime.cc", """    handled_top_level_exception = true;
  }
  (void)EdgeAsyncWrapPopContext(env, 1);
""", """    handled_top_level_exception = true;
  }
#endif  // EDGE_CEESAFE_OPTIONS
  (void)EdgeAsyncWrapPopContext(env, 1);
""")
guard("src/edge_runtime.cc", "EDGE_CEESAFE_OPTIONS", "bool EdgeHandlePendingExceptionNow(napi_env env, bool* handled_out) {\n",
      "void EdgeExitForExceptionInFatalExceptionHandler(napi_env env, napi_value exception) {\n")
p = root / "src/edge_runtime.cc"
p.write_text(p.read_text(encoding="utf8") + """
#ifdef EDGE_CEESAFE_OPTIONS
// For CeeSafe's errors.
extern "C" int32_t EdgeCeeUncaughtCode(napi_env env) {
  bool has = false;
  const int code = GetProcessExitCode(env, &has);
  return has ? code : 1;
}

extern "C" bool EdgeCeeEnvAborts(napi_env env) {
  return ShouldAbortOnUncaughtException() && EdgeWorkerEnvIsMainThread(env);
}

extern "C" void EdgeCeeUncaughtEnds(napi_env env, int32_t code) {
  if (EdgeWorkerEnvIsMainThread(env) && !EdgeWorkerEnvIsInternalThread(env)) ExitTraced(code);
  if (auto* environment = EdgeEnvironmentGet(env); environment != nullptr) environment->Exit(code);
}

bool EdgeHandlePendingExceptionNow(napi_env env, bool* handled_out) {
  if (handled_out != nullptr) *handled_out = false;
  bool pending = false;
  if (env == nullptr || napi_is_exception_pending(env, &pending) != napi_ok || !pending) return false;
  const int code = HandlePendingExceptionAfterLoopStep(env, nullptr);
  if (code >= 0) EdgeCeeUncaughtEnds(env, code);
  if (handled_out != nullptr) *handled_out = code < 0;
  return true;
}
#endif  // EDGE_CEESAFE_OPTIONS
""", encoding="utf8")
sub("src/edge_runtime.h", "bool EdgeHandlePendingExceptionNow(napi_env env, bool* handled_out);\n", """bool EdgeHandlePendingExceptionNow(napi_env env, bool* handled_out);
#ifdef EDGE_CEESAFE_OPTIONS
// Node's errors::TriggerUncaughtException, for an exception taken from the engine: the exit code that the env is to end
// with, once all has been said; -1 when lib/ took it, and -2 when another exception waits.
extern "C" int32_t EdgeCeeUncaught(napi_env env, napi_value exception);
extern "C" void EdgeCeeUncaughtEnds(napi_env env, int32_t code);
#endif
""")
sub("src/node_api.cc", """  if (!CheckEnv(env) || err == nullptr) return napi_invalid_arg;
  if (!EdgeTriggerUncaughtException(""", """  if (!CheckEnv(env) || err == nullptr) return napi_invalid_arg;
#ifdef EDGE_CEESAFE_OPTIONS
  if (const int32_t code = EdgeCeeUncaught(env, err); code >= 0) EdgeCeeUncaughtEnds(env, code);
#else
  if (!EdgeTriggerUncaughtException(""")
sub("src/node_api.cc", """      EdgeExitForExceptionInFatalExceptionHandler(env, thrown);
    }
  }
""", """      EdgeExitForExceptionInFatalExceptionHandler(env, thrown);
    }
  }
#endif
""")
sub("src/edge_buffer.h", "napi_value EdgeMakeBuffer(napi_env env, napi_value bytes);\n",
    'extern "C" napi_value EdgeMakeBuffer(napi_env env, napi_value bytes);  // or CeeSafe\'s\n')
# What starts an env leaves nothing of itself on the global object, whatever is run then: Edge.js left internalBinding()
# there but for a script on the main thread, and two more like it always.
sub("src/edge_runtime.cc", """  if (mode == EdgeBootstrapMode::kMainThread &&
      entry_script_path != nullptr &&
      entry_script_path[0] != '\\0') {
    delete_global_named("internalBinding");
  }
""", """#ifdef EDGE_CEESAFE_OPTIONS
  delete_global_named("internalBinding");
  delete_global_named("getInternalBinding");
  delete_global_named("getLinkedBinding");
#else
  if (mode == EdgeBootstrapMode::kMainThread &&
      entry_script_path != nullptr &&
      entry_script_path[0] != '\\0') {
    delete_global_named("internalBinding");
  }
#endif
""")
# So its C++ takes internalBinding() from its own state, where no program can put another.
sub("src/edge_module_loader.cc", """  if (napi_value fn = lookup("internalBinding"); fn != nullptr) return fn;
  return lookup("getInternalBinding");
""", """  if (napi_value fn = EdgeGetInternalBinding(env); IsFunctionValue(env, fn)) return fn;
  if (napi_value fn = lookup("internalBinding"); fn != nullptr) return fn;
  return lookup("getInternalBinding");
""")

# contextify: CeeSafe has the contexts, the scripts and the compiling of functions (contextify.cee over
# napi_contextify_v8.cc). The module loader keeps the compile cache's files, and what compiles the modules of lib/.
sub("src/edge_loader_bindings.h", "napi_value EdgeInstallContextifyBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallContextifyBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_module_loader.cc", """  for (ContextifyScriptInstance* script : state->contextify_scripts) {
    DestroyContextifyScriptInstance(env, script, true);
  }
  state->contextify_scripts.clear();
""", """#ifndef EDGE_CEESAFE_OPTIONS
  for (ContextifyScriptInstance* script : state->contextify_scripts) {
    DestroyContextifyScriptInstance(env, script, true);
  }
  state->contextify_scripts.clear();
#endif
""")
for start, last in (
        ("static void ClearContextifyHostDefinedOptionProperties(napi_env env, napi_value target);\n",
         "static void ContextifyScriptFinalize(napi_env env, void* data, void* /*hint*/) {\n"),
        ("static napi_value GetUtilPrivateSymbolByName(napi_env env, const char* key_name) {\n",
         "static napi_value GetContextifyHostDefinedOption(napi_env env, napi_value wrapper) {\n"),
        ("static napi_value CreateContextifyCjsLoaderResult(napi_env env,\n", None),
        ("// vm APIs promise node Buffers for cachedData; the provider returns the bytes\n",
         "static napi_value ContextifyScriptRunInContextCallback(napi_env env, napi_callback_info info) {\n"),
        ("static napi_value ContextifyScriptCreateCachedDataCallback(napi_env env, napi_callback_info info) {\n",
         "static napi_value ContextifyContainsModuleSyntaxCallback(napi_env env, napi_callback_info info) {\n"),
        ("static napi_value CreateContextifyBinding(napi_env env) {\n", None),
        ("napi_value EdgeInstallContextifyBinding(napi_env env) {\n", None)):
    guard("src/edge_module_loader.cc", "EDGE_CEESAFE_OPTIONS", start, last)
p = root / "src/edge_module_loader.cc"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + r"""

#ifdef EDGE_CEESAFE_OPTIONS
// For CeeSafe's contextify and module_wrap: the code that is kept of a CommonJS file or an ES module's, by Node's compile
// cache (NODE_COMPILE_CACHE) when it is on, or beside the file.
struct EdgeCeeCache {
  const uint8_t* data;
  size_t length;
  void* owner;
};
extern "C" bool EdgeCeeFunctionCache(napi_env env, napi_value function, EdgeCeeCache* out);
extern "C" bool EdgeCeeModuleCache(void* record, EdgeCeeCache* out);
extern "C" void EdgeCeeCacheFree(void* owner);

namespace {
struct CodeCacheFile {
  bool module = false;
  edge_compile_cache::Entry entry;
  edge_bytecode_cache::SidecarPayload beside;
  std::string path;
  std::string source;
  bool found = false;
};
}  // namespace

extern "C" void* EdgeCeeCodeCacheOpen(napi_env env, bool module, napi_value filename, napi_value code, const uint8_t** data, size_t* length) {
  const bool kept = edge_compile_cache::Enabled();
  if (!kept && !edge_bytecode_cache::Enabled()) return nullptr;
  auto file = std::make_unique<CodeCacheFile>();
  file->module = module;
  file->path = ValueToUtf8(env, filename);
  // What is no file has nothing kept.
  if (module && file->path.rfind("file://", 0) != 0) return nullptr;
  file->source = ValueToUtf8(env, code);
  if (kept) {
    if (!file->entry.Open(file->path, module ? edge_compile_cache::CodeType::kESM : edge_compile_cache::CodeType::kCommonJS,
                          file->source)) {
      return nullptr;
    }
    file->found = file->entry.hit();
    *data = file->entry.payload();
    *length = file->entry.payload_size();
  } else {
    if (module) file->path = edge_path::NormalizeFileURLOrPath(file->path);
    const fs::path path(file->path);
    if (!path.is_absolute() || !PathExistsRegularFile(path)) return nullptr;
    file->found = edge_bytecode_cache::ReadSidecar(
        file->path, file->source, module ? edge_bytecode_cache::kFlagEsmModuleV1 : edge_bytecode_cache::kFlagCjsFunctionV1, &file->beside);
    if (file->found) {
      *data = file->beside.data();
      *length = file->beside.payload_size;
    }
  }
  return file.release();
}

extern "C" void EdgeCeeCodeCacheClose(napi_env env, void* opened, void* code, bool rejected) {
  const std::unique_ptr<CodeCacheFile> file(static_cast<CodeCacheFile*>(opened));
  const bool kept = file->entry.active();
  if (code == nullptr) {
    if (kept) file->entry.CompileFailed();
    return;
  }
  if (!(kept ? file->entry.NeedsSave(rejected) : (!file->found || rejected))) return;
  EdgeCeeCache made = {};
  if (!(file->module ? EdgeCeeModuleCache(code, &made) : EdgeCeeFunctionCache(env, static_cast<napi_value>(code), &made))) return;
  if (kept) {
    file->entry.Save(made.data, made.length);
  } else {
    if (rejected) edge_bytecode_cache::RemoveSidecar(file->path);
    edge_bytecode_cache::WriteSidecar(file->path, file->source,
                                      file->module ? edge_bytecode_cache::kFlagEsmModuleV1 : edge_bytecode_cache::kFlagCjsFunctionV1,
                                      made.data, made.length);
  }
  EdgeCeeCacheFree(made.owner);
}
#endif
""", encoding="utf8")
# Edge.js's C++ asks CeeSafe's extension for the context that an object stands for.
sub("src/edge_realm.h", '#include "unofficial_napi.h"\n', """#include "unofficial_napi.h"

#ifdef EDGE_CEESAFE_OPTIONS
extern "C" unofficial_napi_realm EdgeCeeContextOf(napi_env env, napi_value object);
#endif
""")
sub("src/edge_realm.h", "  status = unofficial_napi_get_realm(env, context, realm_out);\n", """#ifdef EDGE_CEESAFE_OPTIONS
  *realm_out = EdgeCeeContextOf(env, context);
#else
  status = unofficial_napi_get_realm(env, context, realm_out);
#endif
""")
p = root / "src/edge_process.cc"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + """

// lib/'s function that warns at once; null before it is set.
extern "C" napi_value EdgeCeeWarner(napi_env env) {
  ProcessMethodsBindingState* state = GetProcessMethodsState(env);
  napi_value warn = nullptr;
  if (state == nullptr || state->emit_warning_sync_ref == nullptr ||
      napi_get_reference_value(env, state->emit_warning_sync_ref, &warn) != napi_ok) {
    return nullptr;
  }
  return warn;
}
""", encoding="utf8")

# A measurement of memory that is to be done at once is done before the loop ends.
sub("src/edge_runtime.cc", """    const bool loop_alive = loop != nullptr && uv_loop_alive(loop) != 0;
    if (!loop_alive && !has_pending_provider_work""", """#ifdef EDGE_CEESAFE_OPTIONS
    if (loop != nullptr && EdgeCeeMeasures()) {
      (void)RunUvOnceWithDeadline(loop, 1);
      continue;
    }
#endif
    const bool loop_alive = loop != nullptr && uv_loop_alive(loop) != 0;
    if (!loop_alive && !has_pending_provider_work""")
sub("src/edge_runtime.cc", """    bool more = uv_loop_alive(loop) != 0 ||
""", """#ifdef EDGE_CEESAFE_OPTIONS
    if (EdgeCeeMeasures()) {
      (void)RunUvOnceWithDeadline(loop, 1);
      continue;
    }
#endif
    bool more = uv_loop_alive(loop) != 0 ||
""")
sub("src/edge_runtime.cc", "int RunUvOnceWithDeadline(uv_loop_t* loop, int64_t max_wait_ms) {\n", """#ifdef EDGE_CEESAFE_OPTIONS
extern "C" bool EdgeCeeMeasures();
#endif

int RunUvOnceWithDeadline(uv_loop_t* loop, int64_t max_wait_ms) {
""")

# module_wrap: CeeSafe has the modules (module_wrap.cee over napi_module_v8.cc), and answers import() and import.meta. The
# engine's own answer to import(), which looked for a function on `process`, is not needed; nor does an import() that does
# not settle keep the loop going, as it does not in Node.
sub("src/internal_binding/binding_initializers.h", "napi_value InitModuleWrap(napi_env env);\n",
    'extern "C" napi_value InitModuleWrap(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_runtime.cc", """  // Bridge V8 host dynamic import (napi/v8) into Node's module_wrap callback
""", """#ifndef EDGE_CEESAFE_OPTIONS
  // Bridge V8 host dynamic import (napi/v8) into Node's module_wrap callback
""")
sub("src/edge_runtime.cc", """        *error_out = "Failed to install __napi_dynamic_import bridge";
      }
      return 1;
    }
  }
""", """        *error_out = "Failed to install __napi_dynamic_import bridge";
      }
      return 1;
    }
  }
#endif
""")
sub("src/edge_runtime.cc", """  unofficial_napi_module module_handle =
      internal_binding::GetModuleWrapHandle(env, module);
  if (module_handle == nullptr) return false;

  bool settled = true;
  if (unofficial_napi_module_wrap_check_unsettled_top_level_await(
          env, module_handle, AreProcessWarningsEnabled(), &settled) != napi_ok) {
    return false;
  }
""", """#ifdef EDGE_CEESAFE_OPTIONS
  const bool settled = EdgeCeeModuleSettled(env, module, AreProcessWarningsEnabled());
#else
  unofficial_napi_module module_handle =
      internal_binding::GetModuleWrapHandle(env, module);
  if (module_handle == nullptr) return false;

  bool settled = true;
  if (unofficial_napi_module_wrap_check_unsettled_top_level_await(
          env, module_handle, AreProcessWarningsEnabled(), &settled) != napi_ok) {
    return false;
  }
#endif
""")
sub("src/edge_runtime.cc", "bool ApplyUnsettledTopLevelAwaitExitCodeIfNeeded(napi_env env) {\n", """#ifdef EDGE_CEESAFE_OPTIONS
extern "C" bool EdgeCeeModuleSettled(napi_env env, napi_value object, bool warn);
#endif

bool ApplyUnsettledTopLevelAwaitExitCodeIfNeeded(napi_env env) {
""")
# For -e lib/ itself gives a CommonJS program its globals, and an ES module's has none.
sub("src/edge_module_loader.cc", "  if (is_eval_entry && !EvalEntryUsesModuleInputType(env)) {\n", """#ifdef EDGE_CEESAFE_OPTIONS
  const bool gives_globals = false;
#else
  const bool gives_globals = is_eval_entry && !EvalEntryUsesModuleInputType(env);
#endif
  if (gives_globals) {
""")

# wasm_web_api: CeeSafe has it (wasm_web_api.cee over napi_wasm_v8.cc), and tells V8 that sources can be read.
sub("src/internal_binding/binding_initializers.h", "napi_value InitWasmWebApi(napi_env env);\n",
    'extern "C" napi_value InitWasmWebApi(napi_env env);  // or CeeSafe\'s\n')
# The loop does not end while V8's worker threads have something for this thread, a module of WebAssembly.compile()'s say.
sub("src/edge_runtime.cc", """#ifdef EDGE_CEESAFE_OPTIONS
extern "C" bool EdgeCeeMeasures();
""", """#ifdef EDGE_CEESAFE_OPTIONS
extern "C" bool EdgeCeeMeasures();
extern "C" bool EdgeCeeWorkGoesOn();
""")
sub("src/edge_runtime.cc", """      // A pending top-level Promise with no event-loop or provider work is an
""", """#ifdef EDGE_CEESAFE_OPTIONS
      if (EdgeCeeWorkGoesOn()) continue;
#endif
      // A pending top-level Promise with no event-loop or provider work is an
""")
sub("src/edge_runtime.cc", """    // Give V8 foreground tasks (e.g. FinalizationRegistry cleanup callbacks)
""", """#ifdef EDGE_CEESAFE_OPTIONS
    if (EdgeCeeWorkGoesOn()) {
      idle_drain_turns = 0;
      continue;
    }
#endif
    // Give V8 foreground tasks (e.g. FinalizationRegistry cleanup callbacks)
""")
