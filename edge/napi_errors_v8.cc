// An extension of the V8 provider's, for CeeSafe's errors and util: what V8 says of a value without running JavaScript,
// the frames of the JavaScript that runs, and a property that is there once it is asked for.
#include "node_api.h"

#include <cstdint>
#include <string>
#include <vector>

#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"

// CeeSafe's: the property `name` of lib/'s module `id`, or null with an exception pending.
extern "C" napi_value EdgeCeeLazyValue(napi_env env, napi_value id, napi_value name);
extern "C" napi_env EdgeCeeCurrentEnv();

namespace {

void LazyValue(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  napi_env env = EdgeCeeCurrentEnv();
  if (env == nullptr) return;
  napi_value made = EdgeCeeLazyValue(env, napi_v8_wrap_value(env, info.DataV2().As<v8::Value>()), napi_v8_wrap_value(env, name));
  bool pending = false;
  napi_value error = nullptr;
  if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
    if (napi_get_and_clear_last_exception(env, &error) == napi_ok && error != nullptr) {
      isolate->ThrowException(napi_v8_unwrap_value(error));
    }
  } else if (made != nullptr) {
    info.GetReturnValue().Set(napi_v8_unwrap_value(made));
  }
}

}  // namespace

// Node's SetLazyDataProperty(). False with an exception pending when the target refused with one.
extern "C" bool EdgeCeeLazyProperty(napi_env env, napi_value target, napi_value key, napi_value id, bool enumerable) {
  v8::Isolate* isolate = env->isolate;
  v8::TryCatch caught(isolate);
  const v8::Maybe<bool> set = napi_v8_unwrap_value(target).As<v8::Object>()->SetLazyDataProperty(
      isolate->GetCurrentContext(), napi_v8_unwrap_value(key).As<v8::Name>(), LazyValue, napi_v8_unwrap_value(id),
      enumerable ? v8::None : v8::DontEnum);
  if (!set.IsNothing()) return true;
  if (caught.HasTerminated()) {
    caught.ReThrow();
  } else if (caught.HasCaught()) {
    const napi_value error = napi_v8_wrap_value(env, caught.Exception());
    caught.Reset();
    (void)napi_throw(env, error);
  }
  return false;
}

// The value as V8 puts it in its own messages; null for none.
extern "C" napi_value EdgeCeeDetailString(napi_env env, napi_value value) {
  v8::Local<v8::String> text;
  if (!napi_v8_unwrap_value(value)->ToDetailString(env->isolate->GetCurrentContext()).ToLocal(&text)) return nullptr;
  return napi_v8_wrap_value(env, text);
}

// The innermost `count` frames, in an array: of each its function's name, its script's id, name, and name or source URL,
// its line and its column. A name that is not there is undefined.
extern "C" napi_value EdgeCeeCallFrames(napi_env env, int32_t count) {
  v8::Isolate* isolate = env->isolate;
  v8::EscapableHandleScope scope(isolate);
  v8::Local<v8::StackTrace> stack = v8::StackTrace::CurrentStackTrace(isolate, count);
  v8::LocalVector<v8::Value> parts(isolate);
  const auto put = [&](v8::Local<v8::String> text) {
    parts.push_back(text.IsEmpty() ? v8::Undefined(isolate).As<v8::Value>() : text.As<v8::Value>());
  };
  for (int i = 0; i < stack->GetFrameCount(); ++i) {
    v8::Local<v8::StackFrame> frame = stack->GetFrame(isolate, i);
    put(frame->GetFunctionName());
    parts.push_back(v8::Integer::New(isolate, frame->GetScriptId()));
    put(frame->GetScriptName());
    put(frame->GetScriptNameOrSourceURL());
    parts.push_back(v8::Integer::New(isolate, frame->GetLineNumber()));
    parts.push_back(v8::Integer::New(isolate, frame->GetColumn()));
  }
  return napi_v8_wrap_value(env, scope.Escape(v8::Array::New(isolate, parts.data(), parts.size())));
}

// Whether JavaScript is on the stack.
extern "C" bool EdgeCeeWithinJs(napi_env env) {
  if (!env->isolate->InContext()) return false;
  v8::HandleScope scope(env->isolate);
  return v8::StackTrace::CurrentStackTrace(env->isolate, 1)->GetFrameCount() > 0;
}

// Every error has the frames where it was thrown, for --trace-uncaught.
extern "C" void EdgeCeeTraceErrors(napi_env env) {
  env->isolate->SetCaptureStackTraceForUncaughtExceptions(true);
}
