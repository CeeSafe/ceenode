// An extension of the V8 provider's, for CeeSafe's async_wrap (async_wrap.cee): microtasks of its own, word of an object
// from the very collection that takes it, and what V8 has to say that no JavaScript hears. And for types.cee, the kind
// of a value.
#include "node_api.h"

#include <cstdint>
#include <new>
#include <string>

#include <v8.h>

#include "internal/napi_v8_env.h"
#include "unofficial_napi_error_utils.h"

// CeeSafe's. The first is called in the middle of a collection: it only takes note, and says whether the second is to be
// called after it, when V8 may be used again.
extern "C" bool EdgeCeeAsyncCollected(napi_env env, double id, void* bag);
extern "C" void EdgeCeeAsyncCollectedAfter(napi_env env, double id, void* bag);
extern "C" void EdgeCeeEngineWarns(napi_env env, napi_value name, int32_t line, napi_value text);

// Has `run(data)` called as a microtask.
extern "C" void EdgeCeeMicrotask(napi_env env, void (*run)(void*), void* data) {
  env->context()->GetMicrotaskQueue()->EnqueueMicrotask(env->isolate, run, data);
}

namespace {

// An object whose end is the end of an async id. Those of an env are in a list, for its teardown.
struct Followed {
  v8::Global<v8::Object> object;
  napi_env env;
  double id;
  void* bag;
  Followed* next;
  Followed** at;

  void Leave() {
    object.Reset();
    *at = next;
    if (next != nullptr) next->at = at;
  }
};

void CollectedAfter(const v8::WeakCallbackInfo<Followed>& info) {
  Followed* followed = info.GetParameter();
  EdgeCeeAsyncCollectedAfter(followed->env, followed->id, followed->bag);
  delete followed;
}

void Collected(const v8::WeakCallbackInfo<Followed>& info) {
  Followed* followed = info.GetParameter();
  followed->Leave();
  if (EdgeCeeAsyncCollected(followed->env, followed->id, followed->bag)) {
    info.SetSecondPassCallback(CollectedAfter);
  } else {
    delete followed;
  }
}

// What nobody caught in a microtask, a hook of the promises' or a finalization registry's callback is for process
// 'uncaughtException'; a warning, as of asm.js that is none, for process.emitWarning().
void Said(v8::Local<v8::Message> message, v8::Local<v8::Value> error) {
  v8::Isolate* isolate = v8::Isolate::GetCurrent();
  const napi_agent__* agent = napi_agent__::From(isolate);
  napi_env env = agent != nullptr ? agent->principal_env : nullptr;
  if (env == nullptr || !isolate->InContext()) return;
  v8::HandleScope scope(isolate);
  if (message->ErrorLevel() == v8::Isolate::kMessageWarning) {
    EdgeCeeEngineWarns(env, JsValueFromV8LocalValue(message->GetScriptOrigin().ResourceName()),
                       message->GetLineNumber(isolate->GetCurrentContext()).FromMaybe(-1),
                       JsValueFromV8LocalValue(message->Get()));
    return;
  }
  // Where it was thrown, for the end of the process: the error itself knows only where it was made.
  if (!isolate->IsExecutionTerminating()) {
    const std::string source = unofficial_napi_internal::GetErrorSource(env, message).text;
    unofficial_napi_internal::PreserveErrorFormatting(env, error, source, unofficial_napi_internal::GetThrownAtString(isolate, message));
  }
  napi_fatal_exception(env, JsValueFromV8LocalValue(error));
}

// Whether an error is V8's own for a stack that is full.
bool FullStack(v8::Isolate* isolate, v8::Local<v8::Value> error) {
  if (!error->IsNativeError()) return false;
  const v8::Local<v8::Object> object = error.As<v8::Object>();
  v8::Local<v8::Value> message;
  return object->GetConstructorName()->StringEquals(v8::String::NewFromUtf8Literal(isolate, "RangeError")) &&
         object->Get(isolate->GetCurrentContext(), v8::String::NewFromUtf8Literal(isolate, "message")).ToLocal(&message) &&
         message->StrictEquals(v8::String::NewFromUtf8Literal(isolate, "Maximum call stack size exceeded"));
}

// Whether the stack has the room that process 'uncaughtException' takes: V8 refuses to call JavaScript, though not a
// function of C++'s, from below its limit.
[[gnu::noinline]] bool RoomToTell(v8::Isolate* isolate) {
  volatile char room[64 * 1024];
  room[0] = 0;
  v8::TryCatch caught(isolate);
  const v8::Local<v8::Context> context = isolate->GetCurrentContext();
  v8::ScriptCompiler::Source source(v8::String::Empty(isolate));
  v8::Local<v8::Function> nothing;
  const bool called = v8::ScriptCompiler::CompileFunction(context, &source).ToLocal(&nothing) &&
                      !nothing->Call(context, v8::Undefined(isolate), 0, nullptr).IsEmpty();
  return called && room[0] == 0;
}

// Calls the hook that lib/ set for what happens to a promise. What it throws is nobody's to catch, and what made or
// settled the promise goes on; but a stack too full to tell of it is for who filled it, who may catch that.
void PromiseHook(v8::PromiseHookType type, v8::Local<v8::Promise> promise, v8::Local<v8::Value> parent) {
  v8::Isolate* isolate = v8::Isolate::GetCurrent();
  const napi_agent__* agent = napi_agent__::From(isolate);
  napi_env env = agent != nullptr ? agent->principal_env : nullptr;
  if (env == nullptr || !isolate->InContext()) return;
  const size_t index = type == v8::PromiseHookType::kInit     ? 0
                       : type == v8::PromiseHookType::kBefore ? 1
                       : type == v8::PromiseHookType::kAfter  ? 2
                                                              : 3;
  if (env->promise_hooks[index].IsEmpty()) return;
  v8::HandleScope scope(isolate);
  v8::TryCatch caught(isolate);
  v8::Local<v8::Value> undefined = v8::Undefined(isolate);
  v8::Local<v8::Value> arguments[] = {promise, parent.IsEmpty() ? undefined : parent};
  (void)env->promise_hooks[index].Get(isolate)->Call(isolate->GetCurrentContext(), undefined, index == 0 ? 2 : 1, arguments);
  if (!caught.HasCaught() || caught.HasTerminated()) return;
  if (FullStack(isolate, caught.Exception()) && !RoomToTell(isolate)) {
    caught.ReThrow();
    return;
  }
  Said(caught.Message(), caught.Exception());
}

}  // namespace

// The hooks that unofficial_napi_set_promise_hooks was just given are called as above, when there are any.
extern "C" void EdgeCeePromiseHooks(napi_env env, bool any) {
  env->isolate->SetPromiseHook(any ? PromiseHook : nullptr);
}

// The beginning of an env's list.
extern "C" void* EdgeCeeFollowList() { return new (std::nothrow) Followed*(nullptr); }

extern "C" bool EdgeCeeFollow(napi_env env, napi_value object, double id, void* bag, void* list) {
  auto* first = static_cast<Followed**>(list);
  if (first == nullptr) return false;
  auto* followed = new (std::nothrow) Followed{
      v8::Global<v8::Object>(env->isolate, napi_v8_unwrap_value(object).As<v8::Object>()), env, id, bag, *first, first};
  if (followed == nullptr) return false;
  if (*first != nullptr) (*first)->at = &followed->next;
  *first = followed;
  followed->object.SetWeak(followed, Collected, v8::WeakCallbackType::kParameter);
  return true;
}

// The env ends: none of its objects are followed any more, and each one's bag goes to `drop`.
extern "C" void EdgeCeeFollowNone(void* list, void (*drop)(void* bag)) {
  auto* first = static_cast<Followed**>(list);
  while (Followed* followed = first != nullptr ? *first : nullptr) {
    followed->Leave();
    if (followed->bag != nullptr) drop(followed->bag);
    delete followed;
  }
  delete first;
}

// Whether the object's property is false, asked after a collection, when no JavaScript may run: a getter or a proxy is
// not asked, and says nothing.
extern "C" bool EdgeCeeSaysFalse(napi_env env, napi_value object, const char* name) {
  v8::Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  v8::Isolate::AllowJavascriptExecutionScope instead_of_aborting(isolate);
  v8::Isolate::DisallowJavascriptExecutionScope throwing(
      isolate, v8::Isolate::DisallowJavascriptExecutionScope::THROW_ON_FAILURE);
  v8::TryCatch caught(isolate);
  v8::Local<v8::String> key;
  v8::Local<v8::Value> value;
  return v8::String::NewFromUtf8(isolate, name, v8::NewStringType::kInternalized).ToLocal(&key) &&
         napi_v8_unwrap_value(object).As<v8::Object>()->Get(env->context(), key).ToLocal(&value) && value->IsFalse();
}

extern "C" void EdgeCeeHearEngine(napi_env env) {
  env->isolate->RemoveMessageListeners(Said);
  env->isolate->AddMessageListenerWithErrorLevel(Said, v8::Isolate::kMessageError | v8::Isolate::kMessageWarning);
}

// The kinds are in the order of types.cee's.
extern "C" bool EdgeCeeKind(napi_value value, uint32_t kind) {
  const v8::Local<v8::Value> it = napi_v8_unwrap_value(value);
  switch (kind) {
    case 0: return it->IsArgumentsObject();
    case 1: return it->IsArrayBuffer();
    case 2: return it->IsAsyncFunction();
    case 3: return it->IsBigIntObject();
    case 4: return it->IsBooleanObject();
    case 5: return it->IsDataView();
    case 6: return it->IsDate();
    case 7: return it->IsExternal();
    case 8: return it->IsGeneratorFunction();
    case 9: return it->IsGeneratorObject();
    case 10: return it->IsMap();
    case 11: return it->IsMapIterator();
    case 12: return it->IsModuleNamespaceObject();
    case 13: return it->IsNativeError();
    case 14: return it->IsNumberObject();
    case 15: return it->IsPromise();
    case 16: return it->IsProxy();
    case 17: return it->IsRegExp();
    case 18: return it->IsSet();
    case 19: return it->IsSetIterator();
    case 20: return it->IsSharedArrayBuffer();
    case 21: return it->IsStringObject();
    case 22: return it->IsSymbolObject();
    case 23: return it->IsWeakMap();
    case 24: return it->IsWeakSet();
    case 25: return it->IsArrayBuffer() || it->IsSharedArrayBuffer();
    case 26:
      return it->IsNumberObject() || it->IsStringObject() || it->IsBooleanObject() || it->IsBigIntObject() ||
             it->IsSymbolObject();
    default: return false;
  }
}
