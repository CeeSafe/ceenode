// An extension of the V8 provider's, for CeeSafe's contextify (contextify.cee): contexts whose global object looks into
// another object first, as Node's node_contextify.cc makes them, and scripts and functions compiled apart from being run.
// A context is a realm of the provider's too, so that what the provider does for its own realms it does for these.
#include "node_api.h"

#include <signal.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <utility>

#include <uv.h>
#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"
#include "internal/unofficial_napi_bridge.h"
#include "unofficial_napi_error_utils.h"

// CeeSafe's.
extern "C" bool EdgeCeeDisablesProto();
extern "C" bool EdgeCeeDisableProto(napi_env env, napi_value prototype);

// Contextify's Source and Code in contextify.cee.
struct EdgeCeeSource {
  napi_value code;
  napi_value filename;
  napi_value id;
  const uint8_t* cache;
  size_t cache_length;
  int32_t line;
  int32_t column;
  bool cached;
};

struct EdgeCeeCode {
  napi_value function;
  napi_value source_url;
  napi_value source_map_url;
  napi_value error;
  napi_value message;
  bool rejected;
};

struct EdgeCeeCache {
  const uint8_t* data;
  size_t length;
  void* owner;
};

namespace {

using v8::Context;
using v8::Data;
using v8::Intercepted;
using v8::Isolate;
using v8::Local;
using v8::Maybe;
using v8::MaybeLocal;
using v8::Name;
using v8::Object;
using v8::PropertyAttribute;
using v8::PropertyCallbackInfo;
using v8::ScriptCompiler;
using v8::String;
using v8::TryCatch;
using v8::Value;

// The provider's slot for its record of a realm, and the one after it: the sandbox of a context that has one.
constexpr int kRealmSlot = 33;
constexpr int kSandboxSlot = 34;

// The templates of the isolate that lives on this thread.
struct Templates {
  Isolate* isolate = nullptr;
  v8::Eternal<v8::ObjectTemplate> global;
  v8::Eternal<v8::ObjectTemplate> holder;
  v8::Eternal<v8::Private> script;
  v8::Eternal<v8::Private> context;
  v8::Eternal<v8::Private> id;
  v8::Eternal<v8::Private> arrow;
  v8::Eternal<v8::Private> decorated;
  v8::Eternal<String> stack;
};

Local<String> Text(Isolate* isolate, const char* text) {
  return String::NewFromUtf8(isolate, text, v8::NewStringType::kInternalized).ToLocalChecked();
}

// The context whose global object the callback is asked about, with its sandbox. There is none while it is being made.
struct Place {
  Local<Context> context;
  Local<Object> sandbox;

  bool Find(Isolate* isolate, Local<Object> global) {
    if (!global->GetCreationContext(isolate).ToLocal(&context) ||
        context->GetNumberOfEmbedderDataFields() <= static_cast<uint32_t>(kSandboxSlot)) {
      return false;
    }
    Local<Data> found = context->GetEmbedderDataV2(kSandboxSlot);
    if (found.IsEmpty() || !found->IsValue() || !found.As<Value>()->IsObject()) return false;
    sandbox = found.As<Value>().As<Object>();
    return true;
  }

  Local<Object> proxy() const { return context->Global(); }
};

Intercepted Query(Local<Name> name, const PropertyCallbackInfo<v8::Integer>& info) {
  Place at;
  if (!at.Find(info.GetIsolate(), info.Holder())) return Intercepted::kNo;
  for (Local<Object> object : {at.sandbox, at.proxy()}) {
    const Maybe<bool> has = object->HasRealNamedProperty(at.context, name);
    if (has.IsNothing()) return Intercepted::kNo;
    if (!has.FromJust()) continue;
    PropertyAttribute attributes;
    if (!object->GetRealNamedPropertyAttributes(at.context, name).To(&attributes)) return Intercepted::kNo;
    info.GetReturnValue().Set(attributes);
    return Intercepted::kYes;
  }
  // Node does not say that a sandbox that is a proxy has a name. But this V8 asks before `"use strict"; x = 5`, where
  // Node's does not, and would refuse an assignment that works in Node.
  if (!at.sandbox->IsProxy() || !name->IsString() || !at.sandbox->Has(at.context, name).FromMaybe(false)) return Intercepted::kNo;
  info.GetReturnValue().Set(v8::None);
  return Intercepted::kYes;
}

Intercepted Get(Local<Name> name, const PropertyCallbackInfo<Value>& info) {
  Place at;
  if (!at.Find(info.GetIsolate(), info.Holder())) return Intercepted::kNo;
  TryCatch caught(info.GetIsolate());
  MaybeLocal<Value> found = at.sandbox->GetRealNamedProperty(at.context, name);
  if (found.IsEmpty()) found = at.proxy()->GetRealNamedProperty(at.context, name);
  Local<Value> value;
  if (!found.ToLocal(&value)) return Intercepted::kNo;
  if (caught.HasCaught() && !caught.HasTerminated()) caught.ReThrow();
  if (value == at.sandbox) value = at.proxy();
  info.GetReturnValue().Set(value);
  return Intercepted::kYes;
}

Intercepted Set(Local<Name> name, Local<Value> value, const PropertyCallbackInfo<v8::Boolean>& info) {
  Isolate* isolate = info.GetIsolate();
  Place at;
  if (!at.Find(isolate, info.Holder())) return Intercepted::kNo;

  PropertyAttribute attributes = v8::None;
  const bool on_proxy = at.proxy()->GetRealNamedPropertyAttributes(at.context, name).To(&attributes);
  bool read_only = (attributes & v8::ReadOnly) != 0;
  const bool on_sandbox = at.sandbox->GetRealNamedPropertyAttributes(at.context, name).To(&attributes);
  read_only = read_only || (attributes & v8::ReadOnly) != 0;
  if (read_only) return Intercepted::kNo;

  // This V8 refuses strict `x = 5` itself when Query finds no x, and asks here only of what is to be set: Node's own check
  // for that is not needed.
  if (!on_proxy && !on_sandbox && name->IsSymbol()) return Intercepted::kNo;
  if (at.sandbox->Set(at.context, name, value).IsNothing()) return Intercepted::kNo;

  // An accessor of the sandbox's has been given the value: the global gets no property of its own.
  Local<Value> found;
  if (on_sandbox && at.sandbox->GetOwnPropertyDescriptor(at.context, name).ToLocal(&found) && !found->IsUndefined()) {
    Local<Object> descriptor = found.As<Object>();
    if (descriptor->HasOwnProperty(at.context, Text(isolate, "get")).FromMaybe(false) ||
        descriptor->HasOwnProperty(at.context, Text(isolate, "set")).FromMaybe(false)) {
      return Intercepted::kYes;
    }
  }
  return Intercepted::kNo;
}

Intercepted Describe(Local<Name> name, const PropertyCallbackInfo<Value>& info) {
  Place at;
  if (!at.Find(info.GetIsolate(), info.Holder())) return Intercepted::kNo;
  Local<Value> descriptor;
  if (at.sandbox->HasOwnProperty(at.context, name).FromMaybe(false) &&
      at.sandbox->GetOwnPropertyDescriptor(at.context, name).ToLocal(&descriptor)) {
    info.GetReturnValue().Set(descriptor);
    return Intercepted::kYes;
  }
  return Intercepted::kNo;
}

Intercepted Define(Local<Name> name, const v8::PropertyDescriptor& given, const PropertyCallbackInfo<v8::Boolean>& info) {
  Isolate* isolate = info.GetIsolate();
  Place at;
  if (!at.Find(isolate, info.Holder())) return Intercepted::kNo;

  PropertyAttribute attributes = v8::None;
  const bool declared = at.proxy()->GetRealNamedPropertyAttributes(at.context, name).To(&attributes);
  if (declared && (attributes & v8::ReadOnly) != 0 && (attributes & v8::DontDelete) != 0) return Intercepted::kNo;

  // On the sandbox, and then, as this has not intercepted it, on the global.
  const auto define = [&](v8::PropertyDescriptor* descriptor) {
    if (given.has_enumerable()) descriptor->set_enumerable(given.enumerable());
    if (given.has_configurable()) descriptor->set_configurable(given.configurable());
    (void)at.sandbox->DefineProperty(at.context, name, *descriptor);
  };
  const Local<Value> undefined = v8::Undefined(isolate);
  if (given.has_get() || given.has_set()) {
    v8::PropertyDescriptor descriptor(given.has_get() ? given.get() : undefined, given.has_set() ? given.set() : undefined);
    define(&descriptor);
  } else {
    const Local<Value> value = given.has_value() ? given.value() : undefined;
    if (given.has_writable()) {
      v8::PropertyDescriptor descriptor(value, given.writable());
      define(&descriptor);
    } else {
      v8::PropertyDescriptor descriptor(value);
      define(&descriptor);
    }
  }
  return Intercepted::kNo;
}

// What the sandbox keeps, the global keeps as well.
Intercepted Deleted(Maybe<bool> deleted, const PropertyCallbackInfo<v8::Boolean>& info) {
  if (deleted.FromMaybe(false)) return Intercepted::kNo;
  info.GetReturnValue().Set(false);
  return Intercepted::kYes;
}

Intercepted Delete(Local<Name> name, const PropertyCallbackInfo<v8::Boolean>& info) {
  Place at;
  if (!at.Find(info.GetIsolate(), info.Holder())) return Intercepted::kNo;
  return Deleted(at.sandbox->Delete(at.context, name), info);
}

void Names(const PropertyCallbackInfo<v8::Array>& info) {
  Place at;
  Local<v8::Array> names;
  if (at.Find(info.GetIsolate(), info.Holder()) &&
      at.sandbox->GetPropertyNames(at.context, v8::KeyCollectionMode::kOwnOnly, v8::ALL_PROPERTIES,
                                   v8::IndexFilter::kSkipIndices).ToLocal(&names)) {
    info.GetReturnValue().Set(names);
  }
}

// The same for an index, by its name.
template <typename Info, typename Then>
Intercepted Indexed(uint32_t index, const Info& info, Then then) {
  Place at;
  Local<String> name;
  if (!at.Find(info.GetIsolate(), info.Holder()) ||
      !v8::Uint32::NewFromUnsigned(info.GetIsolate(), index)->ToString(at.context).ToLocal(&name)) {
    return Intercepted::kNo;
  }
  return then(name);
}

Intercepted QueryAt(uint32_t index, const PropertyCallbackInfo<v8::Integer>& info) {
  return Indexed(index, info, [&](Local<Name> name) { return Query(name, info); });
}

Intercepted GetAt(uint32_t index, const PropertyCallbackInfo<Value>& info) {
  return Indexed(index, info, [&](Local<Name> name) { return Get(name, info); });
}

Intercepted SetAt(uint32_t index, Local<Value> value, const PropertyCallbackInfo<v8::Boolean>& info) {
  return Indexed(index, info, [&](Local<Name> name) { return Set(name, value, info); });
}

Intercepted DescribeAt(uint32_t index, const PropertyCallbackInfo<Value>& info) {
  return Indexed(index, info, [&](Local<Name> name) { return Describe(name, info); });
}

Intercepted DefineAt(uint32_t index, const v8::PropertyDescriptor& given, const PropertyCallbackInfo<v8::Boolean>& info) {
  return Indexed(index, info, [&](Local<Name> name) { return Define(name, given, info); });
}

Intercepted DeleteAt(uint32_t index, const PropertyCallbackInfo<v8::Boolean>& info) {
  Place at;
  if (!at.Find(info.GetIsolate(), info.Holder())) return Intercepted::kNo;
  return Deleted(at.sandbox->Delete(at.context, index), info);
}

void Indices(const PropertyCallbackInfo<v8::Array>& info) {
  Isolate* isolate = info.GetIsolate();
  Place at;
  Local<v8::Array> names;
  if (!at.Find(isolate, info.Holder()) ||
      !at.sandbox->GetPropertyNames(at.context, v8::KeyCollectionMode::kOwnOnly, v8::SKIP_SYMBOLS,
                                    v8::IndexFilter::kIncludeIndices).ToLocal(&names)) {
    return;
  }
  v8::LocalVector<Value> indices(isolate);
  for (uint32_t i = 0; i < names->Length(); ++i) {
    Local<Value> name;
    if (!names->Get(at.context, i).ToLocal(&name)) return;
    if (name->IsNumber()) indices.push_back(name);
  }
  info.GetReturnValue().Set(v8::Array::New(isolate, indices.data(), indices.size()));
}

Templates& TemplatesOf(Isolate* isolate) {
  thread_local Templates own;
  if (own.isolate == isolate) return own;
  own = Templates{};
  own.isolate = isolate;
  v8::HandleScope scope(isolate);
  const auto key = [&](v8::Eternal<v8::Private>& at, const char* name) {
    at.Set(isolate, v8::Private::ForApi(isolate, Text(isolate, name)));
  };
  key(own.script, "ceesafe:script");
  key(own.context, "node:contextify:context");
  key(own.id, "node:host_defined_option_symbol");
  key(own.arrow, "node:arrowMessage");
  key(own.decorated, "node:decorated");
  own.stack.Set(isolate, Text(isolate, "stack"));
  Local<v8::ObjectTemplate> holder = v8::FunctionTemplate::New(isolate)->InstanceTemplate();
  holder->SetInternalFieldCount(1);
  own.holder.Set(isolate, holder);
  Local<v8::ObjectTemplate> global = v8::FunctionTemplate::New(isolate)->InstanceTemplate();
  global->SetHandler(v8::NamedPropertyHandlerConfiguration(Get, Set, Query, Delete, Names, Define, Describe, {},
                                                           v8::PropertyHandlerFlags::kHasNoSideEffect));
  global->SetHandler(v8::IndexedPropertyHandlerConfiguration(GetAt, SetAt, QueryAt, DeleteAt, Indices, DefineAt, DescribeAt,
                                                             {}, v8::PropertyHandlerFlags::kHasNoSideEffect));
  own.global.Set(isolate, global);
  return own;
}

// Has `object` keep a script or a context, which is no value of JavaScript's, for as long as it is reachable itself: in the
// field of an object that is its private property.
bool Hold(Isolate* isolate, Local<Context> context, Local<Object> object, Local<v8::Private> key, Local<Data> held) {
  Local<Object> holder;
  if (!TemplatesOf(isolate).holder.Get(isolate)->NewInstance(context).ToLocal(&holder)) return false;
  holder->SetInternalField(0, held);
  return !object->SetPrivate(context, key, holder).IsNothing();
}

Local<Data> HeldBy(napi_env env, napi_value value, Local<v8::Private> key) {
  Local<Value> object = napi_v8_unwrap_value(value);
  Local<Value> holder;
  if (object.IsEmpty() || !object->IsObject() ||
      !object.As<Object>()->GetPrivate(env->main_context(), key).ToLocal(&holder) || !holder->IsObject() ||
      holder.As<Object>()->InternalFieldCount() != 1) {
    return {};
  }
  return holder.As<Object>()->GetInternalField(0);
}

// The key is no one else's.
Local<v8::UnboundScript> ScriptOf(napi_env env, napi_value object) {
  Local<Data> held = HeldBy(env, object, TemplatesOf(env->isolate).script.Get(env->isolate));
  return held.IsEmpty() ? Local<v8::UnboundScript>() : held.As<v8::UnboundScript>();
}

Local<Context> ContextOf(napi_env env, unofficial_napi_realm__* realm) {
  return realm == nullptr ? env->main_context() : realm->context.Get(env->isolate);
}

// Takes away what V8 has and Node does not.
bool Tidy(Isolate* isolate, Local<Context> context) {
  Local<Value> intl;
  if (!context->Global()->Get(context, Text(isolate, "Intl")).ToLocal(&intl)) return false;
  return !intl->IsObject() || !intl.As<Object>()->Delete(context, Text(isolate, "v8BreakIterator")).IsNothing();
}

// Node's InitializeContextRuntime() and InitializeBaseContextForSnapshot().
bool Prepare(napi_env env, Local<Context> context) {
  Isolate* isolate = env->isolate;
  Context::Scope scope(context);
  if (!Tidy(isolate, context)) return false;
  if (env->agent->webassembly_restricted &&
      context->Global()->Delete(context, Text(isolate, "WebAssembly")).IsNothing()) {
    return false;
  }
  if (!EdgeCeeDisablesProto()) return true;
  Local<Value> object;
  Local<Value> prototype;
  return context->Global()->Get(context, Text(isolate, "Object")).ToLocal(&object) && object->IsObject() &&
         object.As<Object>()->Get(context, Text(isolate, "prototype")).ToLocal(&prototype) &&
         EdgeCeeDisableProto(env, napi_v8_wrap_value(env, prototype));
}

// As the provider's own scripts have them, for its callback of import().
Local<v8::PrimitiveArray> Options(Isolate* isolate, napi_value id) {
  Local<v8::PrimitiveArray> options = v8::PrimitiveArray::New(isolate, 9);
  for (int i = 0; i < 8; ++i) options->Set(isolate, i, v8::Undefined(isolate));
  options->Set(isolate, 8, napi_v8_unwrap_value(id).As<v8::Primitive>());
  return options;
}

v8::ScriptOrigin Origin(Isolate* isolate, const EdgeCeeSource& source, bool module) {
  return v8::ScriptOrigin(napi_v8_unwrap_value(source.filename), source.line, source.column, true, -1, Local<Value>(),
                          false, false, module, Options(isolate, source.id));
}

ScriptCompiler::CachedData* CacheOf(const EdgeCeeSource& source) {
  if (!source.cached) return nullptr;
  return new ScriptCompiler::CachedData(source.cache, static_cast<int>(source.cache_length));
}

ScriptCompiler::CompileOptions HowTo(const EdgeCeeSource& source) {
  return source.cached ? ScriptCompiler::kConsumeCodeCache : ScriptCompiler::kNoCompileOptions;
}

// Node's DecorateErrorStack(): the source's line, and arrows below, are put before the stack.
void Decorate(napi_env env, Local<Value> error, Local<v8::Message> message) {
  if (!error->IsObject() || message.IsEmpty()) return;
  Isolate* isolate = env->isolate;
  Templates& own = TemplatesOf(isolate);
  Local<Context> context = env->main_context();
  Local<Object> object = error.As<Object>();
  TryCatch ignored(isolate);
  Local<Value> found;
  if (object->GetPrivate(context, own.decorated.Get(isolate)).ToLocal(&found) && found->IsTrue()) return;
  const unofficial_napi_internal::ErrorSource source = unofficial_napi_internal::GetErrorSource(env, message);
  Local<String> arrow;
  if (source.attach_arrow &&
      String::NewFromUtf8(isolate, source.text.data(), v8::NewStringType::kNormal, static_cast<int>(source.text.size()))
          .ToLocal(&arrow)) {
    (void)object->SetPrivate(context, own.arrow.Get(isolate), arrow);
  }
  Local<Value> stack;
  const bool has_stack = object->Get(context, own.stack.Get(isolate)).ToLocal(&stack);
  if (!object->GetPrivate(context, own.arrow.Get(isolate)).ToLocal(&found) || !found->IsString()) return;
  if (!has_stack || !stack->IsString()) return;
  Local<String> whole = String::Concat(isolate, String::Concat(isolate, found.As<String>(), Text(isolate, "\n")), stack.As<String>());
  (void)object->Set(context, own.stack.Get(isolate), whole);
  (void)object->SetPrivate(context, own.decorated.Get(isolate), v8::True(isolate));
}

// The exception goes on to JavaScript with the message that it has, and so with the place where it was thrown.
void Rethrow(napi_env env, TryCatch& caught, bool decorate) {
  if (!caught.HasCaught() || caught.HasTerminated()) return;
  if (decorate) Decorate(env, caught.Exception(), caught.Message());
  caught.ReThrow();
}

bool TakeCache(ScriptCompiler::CachedData* cache, EdgeCeeCache* out) {
  if (cache == nullptr) return false;
  out->data = cache->data;
  out->length = static_cast<size_t>(cache->length);
  out->owner = cache;
  return true;
}

struct sigaction before_sigint;
uv_sem_t sigint_came;

}  // namespace

// A new context: one that looks into `sandbox` first, or without one. What its global object is, or null with an
// exception thrown.
extern "C" napi_value EdgeCeeContextMake(napi_env env, napi_value sandbox_or_null, napi_value id, bool strings, bool wasm,
                                         bool own_queue) {
  NapiV8ReleaseCollectedRealms(env);
  Isolate* isolate = env->isolate;
  Templates& own = TemplatesOf(isolate);
  v8::EscapableHandleScope scope(isolate);
  Local<Context> main = env->main_context();
  Local<Object> sandbox;
  if (sandbox_or_null != nullptr) sandbox = napi_v8_unwrap_value(sandbox_or_null).As<Object>();

  auto made = std::make_unique<unofficial_napi_realm__>();
  made->env = env;
  made->allow_code_gen_wasm = wasm;
  if (own_queue) made->own_microtask_queue = v8::MicrotaskQueue::New(isolate, v8::MicrotasksPolicy::kExplicit);

  TryCatch caught(isolate);
  Local<Context> context = Context::New(
      isolate, nullptr, sandbox.IsEmpty() ? MaybeLocal<v8::ObjectTemplate>() : own.global.Get(isolate), {},
      v8::DeserializeInternalFieldsCallback(),
      own_queue ? made->own_microtask_queue.Get() : isolate->GetCurrentContext()->GetMicrotaskQueue());
  if (context.IsEmpty() || !Prepare(env, context)) {
    Rethrow(env, caught, false);
    return nullptr;
  }
  context->SetSecurityToken(main->GetSecurityToken());
  context->AllowCodeGenerationFromStrings(strings);
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
  context->SetAlignedPointerInEmbedderData(kRealmSlot, made.get(), v8::kEmbedderDataTypeTagDefault);
#pragma GCC diagnostic pop
  made->context.Reset(isolate, context);
  made->context.SetWeak();
  env->realms.push_back(std::move(made));

  Local<Object> global = context->Global();
  Local<Value> key = napi_v8_unwrap_value(id);
  bool held = false;
  {
    Context::Scope entered(context);
    if (!sandbox.IsEmpty()) {
      Local<String> name = sandbox->GetConstructorName();
      if (!name->Equals(context, Text(isolate, "Object")).FromMaybe(false) &&
          global->DefineOwnProperty(context, v8::Symbol::GetToStringTag(isolate), name, v8::DontEnum).IsNothing()) {
        Rethrow(env, caught, false);
        return nullptr;
      }
    }
    if (global->SetPrivate(context, own.id.Get(isolate), key).IsNothing()) {
      Rethrow(env, caught, false);
      return nullptr;
    }
    NapiV8ApplyPromiseHooksToContext(env, context);
    held = Hold(isolate, context, sandbox.IsEmpty() ? global : sandbox, own.context.Get(isolate), context);
  }
  if (!held ||
      (!sandbox.IsEmpty() && sandbox->SetPrivate(context, own.id.Get(isolate), key).IsNothing())) {
    Rethrow(env, caught, false);
    return nullptr;
  }
  // From now on the global looks into the sandbox.
  if (!sandbox.IsEmpty()) {
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"
    context->SetEmbedderDataV2(kSandboxSlot, sandbox);
#pragma GCC diagnostic pop
  }
  return napi_v8_wrap_value(env, scope.Escape(global));
}

// The realm of the context that `object` stands for: a sandbox, or the global of a context without one. Null for others.
extern "C" unofficial_napi_realm__* EdgeCeeContextOf(napi_env env, napi_value object) {
  v8::HandleScope scope(env->isolate);
  Local<Data> held = HeldBy(env, object, TemplatesOf(env->isolate).context.Get(env->isolate));
  if (held.IsEmpty() || !held->IsContext()) return nullptr;
  Local<Context> context = held.As<Context>();
  if (context->GetNumberOfEmbedderDataFields() <= static_cast<uint32_t>(kRealmSlot)) return nullptr;
  auto* realm = static_cast<unofficial_napi_realm__*>(
      context->GetAlignedPointerFromEmbedderData(env->isolate, kRealmSlot, v8::kEmbedderDataTypeTagDefault));
  return realm != nullptr && realm->env == env ? realm : nullptr;
}

// Compiles a script, for `object` to hold. False with the exception thrown.
extern "C" bool EdgeCeeScriptCompile(napi_env env, napi_value object, const EdgeCeeSource* given,
                                     unofficial_napi_realm__* realm, EdgeCeeCode* out) {
  Isolate* isolate = env->isolate;
  Templates& own = TemplatesOf(isolate);
  Local<Object> self = napi_v8_unwrap_value(object).As<Object>();
  ScriptCompiler::Source source(napi_v8_unwrap_value(given->code).As<String>(), Origin(isolate, *given, false), CacheOf(*given));
  TryCatch caught(isolate);
  Local<v8::UnboundScript> script;
  {
    Context::Scope entered(ContextOf(env, realm));
    if (!ScriptCompiler::CompileUnboundScript(isolate, &source, HowTo(*given)).ToLocal(&script)) {
      Rethrow(env, caught, true);
      return false;
    }
  }
  Local<Context> context = env->main_context();
  if (!Hold(isolate, context, self, own.script.Get(isolate), script) ||
      self->SetPrivate(context, own.id.Get(isolate), napi_v8_unwrap_value(given->id)).IsNothing()) {
    Rethrow(env, caught, false);
    return false;
  }
  out->rejected = given->cached && source.GetCachedData()->rejected;
  out->source_url = napi_v8_wrap_value(env, script->GetSourceURL());
  out->source_map_url = napi_v8_wrap_value(env, script->GetSourceMappingURL());
  return true;
}

extern "C" bool EdgeCeeIsScript(napi_env env, napi_value object) {
  v8::HandleScope scope(env->isolate);
  return !ScriptOf(env, object).IsEmpty();
}

// Runs `object`'s script in the realm. When it has run, and its context's own microtasks, `over(data)` says what stopped
// it: 0 nothing, 1 the time that it had, 2 a signal. Null with the exception thrown, or with none: then `*stopped` says
// what the caller has to throw, or JavaScript is ending.
extern "C" napi_value EdgeCeeScriptRun(napi_env env, napi_value object, unofficial_napi_realm__* realm, bool decorate,
                                       int32_t (*over)(void*), void* data, int32_t* stopped) {
  Isolate* isolate = env->isolate;
  v8::EscapableHandleScope scope(isolate);
  Local<Context> context = ContextOf(env, realm);
  Context::Scope entered(context);
  TryCatch caught(isolate);
  Local<v8::Script> script = ScriptOf(env, object)->BindToCurrentContext();
  MaybeLocal<Value> result = script->Run(context);
  if (!result.IsEmpty() && realm != nullptr) {
    if (v8::MicrotaskQueue* queue = realm->own_microtask_queue.Get(); queue != nullptr) {
      napi_microtask_checkpoint_scope__ checkpoint(env->agent);
      queue->PerformCheckpoint(isolate);
    }
  }
  *stopped = over(data);
  if (*stopped != 0) {
    // process.exit() or worker.terminate() may have come as well, and that is not to be cancelled.
    if (env->agent->termination_requested.load(std::memory_order_acquire)) *stopped = 0;
    else isolate->CancelTerminateExecution();
    if (*stopped != 0) caught.Reset();
    return nullptr;
  }
  if (caught.HasCaught()) {
    Rethrow(env, caught, decorate);
    return nullptr;
  }
  Local<Value> value;
  if (!result.ToLocal(&value)) return nullptr;
  return napi_v8_wrap_value(env, scope.Escape(value));
}

// Compiles the body of a function. Without `caught_too` the exception is thrown, decorated; with it, it is in `out`.
extern "C" bool EdgeCeeCompileFunction(napi_env env, const EdgeCeeSource* given, unofficial_napi_realm__* realm,
                                       const napi_value* parameters, size_t parameter_count, const napi_value* extensions,
                                       size_t extension_count, bool caught_too, EdgeCeeCode* out) {
  Isolate* isolate = env->isolate;
  ScriptCompiler::Source source(napi_v8_unwrap_value(given->code).As<String>(), Origin(isolate, *given, false), CacheOf(*given));
  v8::LocalVector<String> names(isolate);
  for (size_t i = 0; i < parameter_count; ++i) names.push_back(napi_v8_unwrap_value(parameters[i]).As<String>());
  v8::LocalVector<Object> objects(isolate);
  for (size_t i = 0; i < extension_count; ++i) objects.push_back(napi_v8_unwrap_value(extensions[i]).As<Object>());

  Local<Context> context = ContextOf(env, realm);
  Context::Scope entered(context);
  TryCatch caught(isolate);
  Local<v8::Function> function;
  if (!ScriptCompiler::CompileFunction(context, &source, names.size(), names.data(), objects.size(), objects.data(),
                                       HowTo(*given)).ToLocal(&function)) {
    // V8 says nothing of a parameter that is no name.
    if (!caught.HasCaught()) {
      isolate->ThrowException(v8::Exception::SyntaxError(Text(isolate, "Invalid parameter name")));
    }
    if (!caught_too) {
      Rethrow(env, caught, true);
    } else if (caught.HasCaught() && !caught.HasTerminated()) {
      out->error = napi_v8_wrap_value(env, caught.Exception());
      out->message = napi_v8_wrap_value(env, caught.Message()->Get());
      Decorate(env, caught.Exception(), caught.Message());
    }
    return false;
  }
  if (!caught_too && function->SetPrivate(env->main_context(), TemplatesOf(isolate).id.Get(isolate), napi_v8_unwrap_value(given->id)).IsNothing()) {
    Rethrow(env, caught, false);
    return false;
  }
  const v8::ScriptOrigin origin = function->GetScriptOrigin();
  out->function = napi_v8_wrap_value(env, function);
  out->source_url = napi_v8_wrap_value(env, origin.ResourceName());
  out->source_map_url = napi_v8_wrap_value(env, origin.SourceMapUrl());
  out->rejected = given->cached && source.GetCachedData()->rejected;
  return true;
}

// Whether the source compiles as an ES module's.
extern "C" bool EdgeCeeCompilesAsModule(napi_env env, const EdgeCeeSource* given) {
  Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  Context::Scope entered(env->main_context());
  TryCatch ignored(isolate);
  ScriptCompiler::Source source(napi_v8_unwrap_value(given->code).As<String>(), Origin(isolate, *given, true));
  return !ScriptCompiler::CompileModule(isolate, &source).IsEmpty();
}

// The code that V8 has of a script, or of a function, as bytes, which are freed below. False when it gives none.
extern "C" bool EdgeCeeScriptCache(napi_env env, napi_value object, EdgeCeeCache* out) {
  v8::HandleScope scope(env->isolate);
  return TakeCache(ScriptCompiler::CreateCodeCache(ScriptOf(env, object)), out);
}

extern "C" bool EdgeCeeFunctionCache(napi_env env, napi_value function, EdgeCeeCache* out) {
  v8::HandleScope scope(env->isolate);
  return TakeCache(ScriptCompiler::CreateCodeCacheForFunction(napi_v8_unwrap_value(function).As<v8::Function>()), out);
}

extern "C" void EdgeCeeCacheFree(void* owner) { delete static_cast<ScriptCompiler::CachedData*>(owner); }

namespace {
// How many measurements that are to be done at once are not done; of the env's thread.
thread_local int measuring = 0;

class Measuring final : public v8::MeasureMemoryDelegate {
 public:
  explicit Measuring(std::unique_ptr<v8::MeasureMemoryDelegate> then) : then_(std::move(then)) { ++measuring; }
  ~Measuring() override { --measuring; }
  bool ShouldMeasure(Local<Context> context) override { return then_->ShouldMeasure(context); }
  void MeasurementComplete(Result result) override { then_->MeasurementComplete(result); }

 private:
  std::unique_ptr<v8::MeasureMemoryDelegate> then_;
};
}  // namespace

// Whether the event loop is to go on for a measurement. Node gets there by its waiting for V8's threads at the end.
extern "C" bool EdgeCeeMeasures() { return measuring > 0; }

// A promise of the memory that contexts take; null with an exception thrown.
extern "C" napi_value EdgeCeeMeasureMemory(napi_env env, int32_t mode, int32_t execution) {
  Isolate* isolate = env->isolate;
  Local<Context> context = isolate->GetCurrentContext();
  Local<v8::Promise::Resolver> resolver;
  if (!v8::Promise::Resolver::New(context).ToLocal(&resolver)) return nullptr;
  std::unique_ptr<v8::MeasureMemoryDelegate> delegate =
      v8::MeasureMemoryDelegate::Default(isolate, context, resolver, static_cast<v8::MeasureMemoryMode>(mode));
  const auto when = static_cast<v8::MeasureMemoryExecution>(execution);
  if (when == v8::MeasureMemoryExecution::kEager) delegate = std::make_unique<Measuring>(std::move(delegate));
  isolate->MeasureMemory(std::move(delegate), when);
  return napi_v8_wrap_value(env, resolver->GetPromise());
}

// The same for the env's own context, before any of the user's code runs there.
extern "C" void EdgeCeeContextTidy(napi_env env) {
  v8::HandleScope scope(env->isolate);
  Context::Scope entered(env->main_context());
  TryCatch ignored(env->isolate);
  (void)Tidy(env->isolate, env->main_context());
}

// An error with a code, of the context's own Error; null with an exception thrown.
extern "C" napi_value EdgeCeeErrorIn(napi_env env, unofficial_napi_realm__* realm, napi_value code, napi_value message) {
  Local<Context> context = ContextOf(env, realm);
  Context::Scope entered(context);
  Local<Object> error = v8::Exception::Error(napi_v8_unwrap_value(message).As<String>()).As<Object>();
  if (error->Set(context, Text(env->isolate, "code"), napi_v8_unwrap_value(code)).IsNothing()) return nullptr;
  return napi_v8_wrap_value(env, error);
}

// Has the JavaScript that runs end; from any thread, while the env lives.
extern "C" void EdgeCeeTerminate(napi_env env) { env->isolate->TerminateExecution(); }

// A bell that rings once, for a thread that waits so many milliseconds at most.
namespace {
struct Bell {
  std::mutex mutex;
  std::condition_variable changed;
  bool rung = false;
};
}  // namespace

extern "C" void* EdgeCeeBellNew() { return new Bell(); }

extern "C" bool EdgeCeeBellWait(void* data, uint64_t wait) {
  Bell* bell = static_cast<Bell*>(data);
  std::unique_lock<std::mutex> lock(bell->mutex);
  // The clock has fewer.
  const std::chrono::milliseconds most = std::chrono::hours(24 * 365 * 100);
  const auto time = wait < static_cast<uint64_t>(most.count()) ? std::chrono::milliseconds(wait) : most;
  return bell->changed.wait_for(lock, time, [bell] { return bell->rung; });
}

extern "C" void EdgeCeeBellRing(void* data) {
  Bell* bell = static_cast<Bell*>(data);
  std::lock_guard<std::mutex> lock(bell->mutex);
  bell->rung = true;
  bell->changed.notify_all();
}

extern "C" void EdgeCeeBellFree(void* data) { delete static_cast<Bell*>(data); }

// SIGINT, which a signal's handler can only tell a semaphore of.
namespace {
std::atomic<bool> sigint_real{false};
}  // namespace

extern "C" void EdgeCeeSigintWake() { uv_sem_post(&sigint_came); }

extern "C" bool EdgeCeeSigintTake() {
  static const bool made = uv_sem_init(&sigint_came, 0) == 0;
  sigint_real.store(false);
  struct sigaction action = {};
  action.sa_handler = [](int) {
    sigint_real.store(true);
    EdgeCeeSigintWake();
  };
  sigfillset(&action.sa_mask);
  return made && sigaction(SIGINT, &action, &before_sigint) == 0;
}

extern "C" void EdgeCeeSigintGive() { (void)sigaction(SIGINT, &before_sigint, nullptr); }

// True when a signal ended the wait, and not a wake.
extern "C" bool EdgeCeeSigintWait() {
  uv_sem_wait(&sigint_came);
  return sigint_real.exchange(false);
}
