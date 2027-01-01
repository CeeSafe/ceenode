// An extension of the V8 provider's, for CeeSafe's wasm_web_api (wasm_web_api.cee): V8's streaming compilation of
// WebAssembly, as Node's node_wasm_web_api.cc has it. V8 offers WebAssembly.compileStreaming() and instantiateStreaming()
// to a program once its host says that it can read a source, and gives the host, for each, what takes the module's bytes.
#include "node_api.h"

#include <cstddef>
#include <cstdint>
#include <memory>
#include <new>
#include <utility>

#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"

// CeeSafe's: makes the object that stands for `stream`, which is its own from then on, and hands both to lib/. False with
// an exception pending.
extern "C" bool EdgeCeeWasmAsked(napi_env env, void* stream, napi_value source);

namespace {

using Stream = std::shared_ptr<v8::WasmStreaming>;

void Asked(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  v8::HandleScope scope(isolate);
  napi_agent__* agent = napi_agent__::From(isolate);
  napi_env env = agent != nullptr ? agent->principal_env : nullptr;
  if (env == nullptr) return;
  auto* stream = new (std::nothrow) Stream(v8::WasmStreaming::Unpack(isolate, info.DataV2()));
  if (stream == nullptr) return;
  // lib/ is of the main context, also when a program in another one asks.
  v8::Context::Scope entered(env->main_context());
  if (EdgeCeeWasmAsked(env, stream, napi_v8_wrap_value(env, info[0]))) return;
  napi_value error = nullptr;
  if (!isolate->IsExecutionTerminating() && napi_get_and_clear_last_exception(env, &error) == napi_ok && error != nullptr) {
    isolate->ThrowException(napi_v8_unwrap_value(error));
  }
}

}  // namespace

// V8 gives a context both functions as it is made, if the host has said by then that it can read a source; the provider
// makes the main one as soon as it has the isolate. So the linker leads the provider's call of v8::Isolate::Initialize()
// here (--wrap in the patch's CMakeLists.txt).
#if defined(__APPLE__)
extern "C" void EdgeCeeSetupWasm(v8::Isolate* isolate) {
  isolate->SetWasmStreamingCallback(Asked);
}
#else
extern "C" void __real__ZN2v87Isolate10InitializeEPS0_RKNS0_12CreateParamsE(v8::Isolate* isolate, const v8::Isolate::CreateParams& params);
extern "C" void __wrap__ZN2v87Isolate10InitializeEPS0_RKNS0_12CreateParamsE(v8::Isolate* isolate, const v8::Isolate::CreateParams& params) {
  __real__ZN2v87Isolate10InitializeEPS0_RKNS0_12CreateParamsE(isolate, params);
  isolate->SetWasmStreamingCallback(Asked);
}
#endif

extern "C" void EdgeCeeWasmFree(void* stream) { delete static_cast<Stream*>(stream); }

extern "C" void EdgeCeeWasmUrl(napi_env env, void* stream, napi_value url) {
  const v8::String::Utf8Value text(env->isolate, napi_v8_unwrap_value(url));
  if (*text != nullptr) (*static_cast<Stream*>(stream))->SetUrl(*text, static_cast<size_t>(text.length()));
}

// V8 copies the bytes. False for what is neither an ArrayBuffer nor a view of one.
extern "C" bool EdgeCeeWasmBytes(void* stream, napi_value chunk) {
  v8::Local<v8::Value> value = napi_v8_unwrap_value(chunk);
  const uint8_t* bytes = nullptr;
  size_t size = 0;
  if (value->IsArrayBufferView()) {
    v8::Local<v8::ArrayBufferView> view = value.As<v8::ArrayBufferView>();
    bytes = static_cast<const uint8_t*>(view->Buffer()->Data());
    if (bytes != nullptr) bytes += view->ByteOffset();
    size = view->ByteLength();
  } else if (value->IsArrayBuffer()) {
    v8::Local<v8::ArrayBuffer> buffer = value.As<v8::ArrayBuffer>();
    bytes = static_cast<const uint8_t*>(buffer->Data());
    size = buffer->ByteLength();
  } else {
    return false;
  }
  if (bytes != nullptr && size != 0) (*static_cast<Stream*>(stream))->OnBytesReceived(bytes, size);
  return true;
}

// The two ends, after which V8 may not be given more: the caller lets go of the stream.
extern "C" void EdgeCeeWasmFinish(void* stream) { (*static_cast<Stream*>(stream))->Finish({}); }

extern "C" void EdgeCeeWasmAbort(void* stream, napi_value reason) {
  (*static_cast<Stream*>(stream))->Abort(napi_v8_unwrap_value(reason));
}
