// An extension of the V8 provider's, for CeeSafe's module_wrap (module_wrap.cee): V8's modules, as Node's module_wrap.cc
// has them. The object that stands for a module keeps it, and all that it needs, so that modules that import one another
// go when nobody has them. What V8 asks of its host while modules run is answered here: what a request resolves to,
// import(), import.meta, and what a synthetic module's evaluation does.
#include "node_api.h"

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <span>
#include <string>
#include <tuple>
#include <unordered_map>
#include <utility>
#include <vector>

#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"
#include "unofficial_napi_error_utils.h"

// Contextify's, in contextify.cee.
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

struct EdgeCeeCache {
  const uint8_t* data;
  size_t length;
  void* owner;
};

// ModuleMade in module_wrap.cee.
struct EdgeCeeModuleMade {
  napi_value source_url;
  napi_value source_map_url;
  bool awaits;
  bool rejected;
};

namespace {

using v8::Context;
using v8::Data;
using v8::FixedArray;
using v8::Function;
using v8::Isolate;
using v8::Local;
using v8::MaybeLocal;
using v8::Module;
using v8::Object;
using v8::Promise;
using v8::ScriptCompiler;
using v8::String;
using v8::TryCatch;
using v8::Value;

// What an object that stands for a module keeps, in the fields of an object that is its private property.
enum Field { kModule, kSourceObject, kSteps, kContext, kLinked, kFields };

struct Record {
  napi_env env;
  unofficial_napi_realm__* realm;
  int hash;
  // All weak: the object keeps the holder, and the holder the module.
  v8::Global<Module> module;
  v8::Global<Object> object;
  v8::Global<Object> holder;
};

// Of the isolate that lives on this thread.
struct Modules {
  Isolate* isolate = nullptr;
  v8::Eternal<v8::ObjectTemplate> holder;
  v8::Eternal<v8::Private> key;
  v8::Eternal<v8::Private> id;
  v8::Eternal<v8::Private> arrow;
  v8::Eternal<v8::Private> import;
  v8::Eternal<v8::Private> meta;
  std::unordered_multimap<int, Record*> all;
  // How many calls to evaluate one are not over.
  int running = 0;
  // What the facade that is being linked stands before.
  Local<Module>* original = nullptr;
};

Local<String> Text(Isolate* isolate, const char* text) {
  return String::NewFromUtf8(isolate, text, v8::NewStringType::kInternalized).ToLocalChecked();
}

Modules& ModulesOf(Isolate* isolate) {
  thread_local Modules own;
  if (own.isolate == isolate) return own;
  own = Modules{};
  own.isolate = isolate;
  v8::HandleScope scope(isolate);
  const auto key = [&](v8::Eternal<v8::Private>& at, const char* name) {
    at.Set(isolate, v8::Private::ForApi(isolate, Text(isolate, name)));
  };
  key(own.key, "ceesafe:module");
  key(own.id, "node:host_defined_option_symbol");
  key(own.arrow, "node:arrowMessage");
  key(own.import, "ceesafe:import");
  key(own.meta, "ceesafe:import.meta");
  Local<v8::ObjectTemplate> holder = v8::FunctionTemplate::New(isolate)->InstanceTemplate();
  holder->SetInternalFieldCount(kFields);
  own.holder.Set(isolate, holder);
  return own;
}

napi_env EnvOf(Isolate* isolate) {
  napi_agent__* agent = napi_agent__::From(isolate);
  return agent != nullptr ? agent->principal_env : nullptr;
}

Record* RecordOf(Isolate* isolate, Local<Module> module) {
  const auto [first, last] = ModulesOf(isolate).all.equal_range(module->GetIdentityHash());
  for (auto it = first; it != last; ++it) {
    if (it->second->module == module) return it->second;
  }
  return nullptr;
}

// The holder of an object that stands for a module; empty for others.
Local<Object> HolderOf(Isolate* isolate, Local<Context> context, Local<Value> object) {
  Local<Value> holder;
  if (object.IsEmpty() || !object->IsObject() ||
      !object.As<Object>()->GetPrivate(context, ModulesOf(isolate).key.Get(isolate)).ToLocal(&holder) || !holder->IsObject()) {
    return {};
  }
  return holder.As<Object>();
}

Local<Module> ModuleIn(Local<Object> holder) { return holder->GetInternalField(kModule).As<Module>(); }

Local<Context> ContextOf(const Record* record) {
  return record->realm == nullptr ? record->env->main_context() : record->realm->context.Get(record->env->isolate);
}

std::string Utf8(Isolate* isolate, Local<Value> value) {
  const String::Utf8Value text(isolate, value);
  return *text == nullptr ? std::string() : std::string(*text, static_cast<size_t>(text.length()));
}

std::string NameOf(Isolate* isolate, Local<Module> module) { return Utf8(isolate, module->GetResourceName()); }

// Throws an error with a code, of the context's own Error or SyntaxError.
void Throw(Isolate* isolate, Local<Context> context, const char* code, const std::string& text, bool syntax = false) {
  Local<String> message;
  if (!String::NewFromUtf8(isolate, text.data(), v8::NewStringType::kNormal, static_cast<int>(text.size())).ToLocal(&message)) return;
  Local<Object> error = (syntax ? v8::Exception::SyntaxError(message) : v8::Exception::Error(message)).As<Object>();
  if (error->Set(context, Text(isolate, "code"), Text(isolate, code)).IsNothing()) return;
  isolate->ThrowException(error);
}

// Node's AppendExceptionLine(): the source's line, for whoever prints the error.
void AddLine(napi_env env, Local<Value> error, Local<v8::Message> message) {
  if (message.IsEmpty() || !error->IsObject()) return;
  Isolate* isolate = env->isolate;
  Local<Context> context = env->main_context();
  Local<v8::Private> key = ModulesOf(isolate).arrow.Get(isolate);
  Local<Object> object = error.As<Object>();
  Local<Value> found;
  if (!object->GetPrivate(context, key).ToLocal(&found) || found->IsString()) return;
  const unofficial_napi_internal::ErrorSource source = unofficial_napi_internal::GetErrorSource(env, message);
  Local<String> line;
  if (source.attach_arrow &&
      String::NewFromUtf8(isolate, source.text.data(), v8::NewStringType::kNormal, static_cast<int>(source.text.size()))
          .ToLocal(&line)) {
    (void)object->SetPrivate(context, key, line);
  }
}

// The exception goes on to JavaScript with the message that it has, and so with the place where it was thrown.
void Rethrow(napi_env env, TryCatch& caught, bool line) {
  if (!caught.HasCaught() || caught.HasTerminated()) return;
  if (line) AddLine(env, caught.Exception(), caught.Message());
  caught.ReThrow();
}

Local<v8::PrimitiveArray> Options(Isolate* isolate, Local<v8::Primitive> id) {
  Local<v8::PrimitiveArray> options = v8::PrimitiveArray::New(isolate, 9);
  for (int i = 0; i < 8; ++i) options->Set(isolate, i, v8::Undefined(isolate));
  options->Set(isolate, 8, id);
  return options;
}

// The import attributes, of which V8 gives a key, a value and, for a module's own requests, a place in the source.
Local<Object> Attributes(Isolate* isolate, Local<Context> context, Local<FixedArray> given, int step) {
  v8::LocalVector<v8::Name> names(isolate);
  v8::LocalVector<Value> values(isolate);
  for (int i = 0; i + 1 < given->Length(); i += step) {
    names.push_back(given->Get(i).As<String>());
    values.push_back(given->Get(i + 1).As<String>());
  }
  Local<Object> made = Object::New(isolate, v8::Null(isolate), names.data(), values.data(), names.size());
  (void)made->SetIntegrityLevel(context, v8::IntegrityLevel::kFrozen);
  return made;
}

// The holder of the module that a request of the referrer's was linked to. Empty with an exception thrown.
Local<Object> Resolve(Local<Context> context, size_t index, Local<Module> referrer) {
  Isolate* isolate = Isolate::GetCurrent();
  Local<String> specifier = referrer->GetModuleRequests()->Get(static_cast<int>(index)).As<v8::ModuleRequest>()->GetSpecifier();
  const char* const code = "ERR_VM_MODULE_LINK_FAILURE";
  const auto request = [&] { return "request for '" + Utf8(isolate, specifier) + "' "; };
  Record* record = RecordOf(isolate, referrer);
  if (record == nullptr) {
    Throw(isolate, context, code, request() + "is from invalid module");
    return {};
  }
  Local<Data> linked = record->holder.Get(isolate)->GetInternalField(kLinked);
  if (!linked.As<Value>()->IsArray()) {
    Throw(isolate, context, code,
          request() + "can not be resolved on module '" + NameOf(isolate, referrer) + "' that is not linked");
    return {};
  }
  Local<Value> object;
  Local<Object> holder;
  if (linked.As<v8::Array>()->Get(context, static_cast<uint32_t>(index)).ToLocal(&object)) {
    holder = HolderOf(isolate, context, object);
  }
  if (holder.IsEmpty()) {
    Throw(isolate, context, code, request() + "is not cached on module '" + NameOf(isolate, referrer) + "'");
  }
  return holder;
}

MaybeLocal<Module> ResolveModule(Local<Context> context, size_t index, Local<Module> referrer) {
  v8::EscapableHandleScope scope(Isolate::GetCurrent());
  Local<Object> holder = Resolve(context, index, referrer);
  if (holder.IsEmpty()) return {};
  return scope.Escape(ModuleIn(holder));
}

void NoSourceObject(Isolate* isolate, Local<Context> context, Local<Module> module) {
  Throw(isolate, context, "ERR_SOURCE_PHASE_NOT_DEFINED",
        "Source phase import object is not defined for module '" + NameOf(isolate, module) + "'", true);
}

MaybeLocal<Object> ResolveSource(Local<Context> context, size_t index, Local<Module> referrer) {
  Isolate* isolate = Isolate::GetCurrent();
  v8::EscapableHandleScope scope(isolate);
  Local<Object> holder = Resolve(context, index, referrer);
  if (holder.IsEmpty()) return {};
  Local<Value> source = holder->GetInternalField(kSourceObject).As<Value>();
  if (!source->IsObject()) {
    NoSourceObject(isolate, context, ModuleIn(holder));
    return {};
  }
  return scope.Escape(source.As<Object>());
}

MaybeLocal<Module> ResolveFacade(Local<Context>, Local<String>, Local<FixedArray>, Local<Module>) {
  return *ModulesOf(Isolate::GetCurrent()).original;
}

// lib/'s function for import() or import.meta; the env's own context keeps it.
Local<Function> HookOf(napi_env env, const v8::Eternal<v8::Private>& key) {
  Local<Context> main = env->main_context();
  Local<Value> hook;
  if (!main->GetExtrasBindingObject()->GetPrivate(main, key.Get(env->isolate)).ToLocal(&hook) || !hook->IsFunction()) return {};
  return hook.As<Function>();
}

MaybeLocal<Promise> ImportWithPhase(Local<Context> context, Local<Data> given, Local<Value> name, Local<String> specifier,
                                    v8::ModuleImportPhase phase, Local<FixedArray> attributes) {
  Isolate* isolate = Isolate::GetCurrent();
  v8::EscapableHandleScope scope(isolate);
  napi_env env = EnvOf(isolate);
  Modules& own = ModulesOf(isolate);
  Local<Function> hook;
  if (env != nullptr) hook = HookOf(env, own.import);
  if (hook.IsEmpty()) {
    Throw(isolate, context, "ERR_EXECUTION_ENVIRONMENT_NOT_AVAILABLE", "Context not associated with Node.js environment");
    return {};
  }
  // The referrer's id, or without any that of its context.
  Local<Value> id;
  Local<FixedArray> options = given.As<FixedArray>();
  if (options->Length() == 9) {
    id = options->Get(8).As<Value>();
  } else if (!context->Global()->GetPrivate(context, own.id.Get(isolate)).ToLocal(&id)) {
    return {};
  }
  Local<Value> arguments[] = {id, specifier, v8::Integer::New(isolate, phase == v8::ModuleImportPhase::kSource ? 1 : 2),
                              Attributes(isolate, context, attributes, 2), name};
  Local<Value> result;
  if (!hook->Call(context, v8::Undefined(isolate), 5, arguments).ToLocal(&result)) return {};
  // The promise is one of the referrer's context.
  Local<Promise::Resolver> resolver;
  if (!Promise::Resolver::New(context).ToLocal(&resolver) || resolver->Resolve(context, result).IsNothing()) return {};
  return scope.Escape(resolver->GetPromise());
}

MaybeLocal<Promise> Import(Local<Context> context, Local<Data> options, Local<Value> name, Local<String> specifier,
                           Local<FixedArray> attributes) {
  return ImportWithPhase(context, options, name, specifier, v8::ModuleImportPhase::kEvaluation, attributes);
}

void ImportMeta(Local<Context> context, Local<Module> module, Local<Object> meta) {
  Isolate* isolate = Isolate::GetCurrent();
  v8::HandleScope scope(isolate);
  Record* record = RecordOf(isolate, module);
  if (record == nullptr) return;
  Modules& own = ModulesOf(isolate);
  Local<Object> object = record->object.Get(isolate);
  Local<Function> hook = HookOf(record->env, own.meta);
  Local<Value> id;
  if (hook.IsEmpty() || object.IsEmpty() || !object->GetPrivate(context, own.id.Get(isolate)).ToLocal(&id)) return;
  Local<Value> arguments[] = {id, meta, object};
  TryCatch caught(isolate);
  (void)hook->Call(context, v8::Undefined(isolate), 3, arguments);
  Rethrow(record->env, caught, false);
}

MaybeLocal<Promise> Steps(Local<Context> context, Local<Module> module) {
  Isolate* isolate = Isolate::GetCurrent();
  v8::EscapableHandleScope scope(isolate);
  Record* record = RecordOf(isolate, module);
  if (record != nullptr) {
    Local<Object> holder = record->holder.Get(isolate);
    Local<Value> steps = holder->GetInternalField(kSteps).As<Value>();
    // They run once.
    holder->SetInternalField(kSteps, v8::Undefined(isolate));
    const bool ran = !steps->IsFunction() || !steps.As<Function>()->Call(context, record->object.Get(isolate), 0, nullptr).IsEmpty();
    if (!ran) return {};
  }
  Local<Promise::Resolver> resolver;
  if (!Promise::Resolver::New(context).ToLocal(&resolver) || resolver->Resolve(context, v8::Undefined(isolate)).IsNothing()) return {};
  return scope.Escape(resolver->GetPromise());
}

// Whether the graph is known to have a top-level await somewhere, once it is instantiated. The object has the answer as a
// property from then on.
void HasAsyncGraph(Local<v8::Name>, const v8::PropertyCallbackInfo<Value>& info) {
  Isolate* isolate = info.GetIsolate();
  Local<Context> context = isolate->GetCurrentContext();
  Local<Object> holder = HolderOf(isolate, context, info.Holder());
  if (holder.IsEmpty()) return;
  Local<Module> module = ModuleIn(holder);
  if (module->GetStatus() < Module::kInstantiated) {
    Throw(isolate, context, "ERR_MODULE_NOT_INSTANTIATED", "Module is not instantiated");
    return;
  }
  info.GetReturnValue().Set(module->IsGraphAsync());
}

// The object stands for the module from now on. Null with an exception thrown.
Record* Stand(napi_env env, unofficial_napi_realm__* realm, Local<Object> object, Local<Module> module, Local<Value> steps) {
  Isolate* isolate = env->isolate;
  Modules& own = ModulesOf(isolate);
  Local<Context> main = env->main_context();
  Local<Object> holder;
  if (!own.holder.Get(isolate)->NewInstance(main).ToLocal(&holder)) return nullptr;
  auto record = std::make_unique<Record>();
  record->env = env;
  record->realm = realm;
  record->hash = module->GetIdentityHash();
  holder->SetInternalField(kModule, module);
  holder->SetInternalField(kSourceObject, v8::Undefined(isolate));
  holder->SetInternalField(kSteps, steps);
  holder->SetInternalField(kContext, ContextOf(record.get()));
  holder->SetInternalField(kLinked, v8::Undefined(isolate));
  if (object->SetPrivate(main, own.key.Get(isolate), holder).IsNothing()) return nullptr;
  record->module.Reset(isolate, module);
  record->module.SetWeak();
  record->object.Reset(isolate, object);
  record->object.SetWeak();
  record->holder.Reset(isolate, holder);
  record->holder.SetWeak();
  own.all.emplace(record->hash, record.get());
  return record.release();
}

// V8 ends the process when it is to instantiate or evaluate a module that is being evaluated, which happens to one that
// imports it, when what it runs has that one at hand.
bool ReachesRunning(const Record* record) {
  Isolate* isolate = record->env->isolate;
  if (ModulesOf(isolate).running == 0) return false;
  Local<Context> context = record->env->main_context();
  v8::LocalVector<Object> todo(isolate);
  std::unordered_multimap<int, Local<Module>> seen;
  todo.push_back(record->holder.Get(isolate));
  while (!todo.empty()) {
    Local<Object> holder = todo.back();
    todo.pop_back();
    Local<Module> module = ModuleIn(holder);
    const auto [first, last] = seen.equal_range(module->GetIdentityHash());
    bool known = false;
    for (auto it = first; it != last; ++it) known = known || it->second == module;
    if (known) continue;
    seen.emplace(module->GetIdentityHash(), module);
    if (module->GetStatus() == Module::kEvaluating) return true;
    Local<Value> linked = holder->GetInternalField(kLinked).As<Value>();
    if (module->GetStatus() > Module::kInstantiated || !linked->IsArray()) continue;
    Local<v8::Array> modules = linked.As<v8::Array>();
    for (uint32_t i = 0; i < modules->Length(); ++i) {
      Local<Value> object;
      if (!modules->Get(context, i).ToLocal(&object)) continue;
      Local<Object> next = HolderOf(isolate, context, object);
      if (!next.IsEmpty()) todo.push_back(next);
    }
  }
  return false;
}

// What V8 has to say of the top-level awaits that hold a module up.
bool PrintStalled(napi_env env, Local<Module> module, const char* before) {
  const auto messages = std::get<1>(module->GetStalledTopLevelAwaitMessages(env->isolate));
  for (const auto& message : messages) {
    if (before == nullptr) break;
    const std::string source = unofficial_napi_internal::GetErrorSource(env, message).text;
    std::fprintf(stderr, "%s%s\n\n\n", before, source.c_str());
  }
  return !messages.empty();
}

}  // namespace

extern "C" void EdgeCeeModuleFree(void* data) {
  Record* record = static_cast<Record*>(data);
  auto& all = ModulesOf(record->env->isolate).all;
  const auto [first, last] = all.equal_range(record->hash);
  for (auto it = first; it != last; ++it) {
    if (it->second == record) {
      all.erase(it);
      break;
    }
  }
  delete record;
}

// Has `object` tell whether its graph is async; it is the first of its properties.
extern "C" bool EdgeCeeModuleBegin(napi_env env, napi_value object) {
  Local<Object> self = napi_v8_unwrap_value(object).As<Object>();
  return self->SetLazyDataProperty(env->main_context(), Text(env->isolate, "hasAsyncGraph"), HasAsyncGraph, Local<Data>(), v8::DontEnum)
      .FromMaybe(false);
}

// Compiles a module's source for `object` to stand for. Without an id the module gets one of its own, a symbol of its URL's.
// Null with the exception thrown.
extern "C" void* EdgeCeeModuleCompile(napi_env env, napi_value object, const EdgeCeeSource* given, unofficial_napi_realm__* realm,
                                      EdgeCeeModuleMade* out) {
  Isolate* isolate = env->isolate;
  Modules& own = ModulesOf(isolate);
  Local<Object> self = napi_v8_unwrap_value(object).As<Object>();
  Local<String> url = napi_v8_unwrap_value(given->filename).As<String>();
  Local<v8::Symbol> id = given->id == nullptr ? v8::Symbol::New(isolate, url) : napi_v8_unwrap_value(given->id).As<v8::Symbol>();
  if (self->SetPrivate(env->main_context(), own.id.Get(isolate), id).IsNothing()) return nullptr;
  const v8::ScriptOrigin origin(url, given->line, given->column, true, -1, Local<Value>(), false, false, true, Options(isolate, id));
  ScriptCompiler::Source source(
      napi_v8_unwrap_value(given->code).As<String>(), origin,
      given->cached ? new ScriptCompiler::CachedData(given->cache, static_cast<int>(given->cache_length)) : nullptr);
  TryCatch caught(isolate);
  Local<Module> module;
  {
    Context::Scope entered(realm == nullptr ? env->main_context() : realm->context.Get(isolate));
    if (!ScriptCompiler::CompileModule(isolate, &source,
                                       given->cached ? ScriptCompiler::kConsumeCodeCache : ScriptCompiler::kNoCompileOptions)
             .ToLocal(&module)) {
      Rethrow(env, caught, true);
      return nullptr;
    }
  }
  Record* record = Stand(env, realm, self, module, v8::Undefined(isolate));
  if (record == nullptr) {
    Rethrow(env, caught, false);
    return nullptr;
  }
  Local<v8::UnboundModuleScript> script = module->GetUnboundModuleScript();
  out->source_url = napi_v8_wrap_value(env, script->GetSourceURL());
  out->source_map_url = napi_v8_wrap_value(env, script->GetSourceMappingURL());
  out->awaits = module->HasTopLevelAwait();
  out->rejected = given->cached && source.GetCachedData()->rejected;
  return record;
}

// The same for a synthetic module.
extern "C" void* EdgeCeeModuleSynthetic(napi_env env, napi_value object, napi_value url, unofficial_napi_realm__* realm,
                                        const napi_value* exports, size_t count, napi_value steps) {
  Isolate* isolate = env->isolate;
  v8::LocalVector<String> names(isolate);
  for (size_t i = 0; i < count; ++i) names.push_back(napi_v8_unwrap_value(exports[i]).As<String>());
  TryCatch caught(isolate);
  Local<Module> module;
  {
    Context::Scope entered(realm == nullptr ? env->main_context() : realm->context.Get(isolate));
    module = Module::CreateSyntheticModule(isolate, napi_v8_unwrap_value(url).As<String>(),
                                           std::span<const Local<String>>(names.data(), names.size()), Steps);
  }
  Record* record = Stand(env, realm, napi_v8_unwrap_value(object).As<Object>(), module, napi_v8_unwrap_value(steps));
  if (record == nullptr) Rethrow(env, caught, false);
  return record;
}

// The requests, each an array of its specifier, its phase, and its attributes' keys and values.
extern "C" napi_value EdgeCeeModuleRequests(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  Local<FixedArray> requests = record->module.Get(isolate)->GetModuleRequests();
  v8::LocalVector<Value> all(isolate);
  for (int i = 0; i < requests->Length(); ++i) {
    Local<v8::ModuleRequest> request = requests->Get(i).As<v8::ModuleRequest>();
    v8::LocalVector<Value> one(isolate);
    one.push_back(request->GetSpecifier());
    one.push_back(v8::Integer::New(isolate, request->GetPhase() == v8::ModuleImportPhase::kSource ? 1 : 2));
    Local<FixedArray> attributes = request->GetImportAttributes();
    for (int j = 0; j + 1 < attributes->Length(); j += 3) {
      one.push_back(attributes->Get(j).As<Value>());
      one.push_back(attributes->Get(j + 1).As<Value>());
    }
    all.push_back(v8::Array::New(isolate, one.data(), one.size()));
  }
  return napi_v8_wrap_value(record->env, v8::Array::New(isolate, all.data(), all.size()));
}

extern "C" napi_value EdgeCeeModuleArray(napi_env env, const napi_value* values, size_t count) {
  v8::LocalVector<Value> all(env->isolate);
  for (size_t i = 0; i < count; ++i) all.push_back(napi_v8_unwrap_value(values[i]));
  return napi_v8_wrap_value(env, v8::Array::New(env->isolate, all.data(), all.size()));
}

// `modules` is an array that only the module has. What V8 has instantiated stays as it was linked.
extern "C" void EdgeCeeModuleLink(void* data, napi_value modules) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  if (record->module.Get(isolate)->GetStatus() != Module::kUninstantiated) return;
  record->holder.Get(isolate)->SetInternalField(kLinked, napi_v8_unwrap_value(modules));
}

extern "C" bool EdgeCeeModuleLinked(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  v8::HandleScope scope(isolate);
  return record->module.Get(isolate)->IsSyntheticModule() ||
         record->holder.Get(isolate)->GetInternalField(kLinked).As<Value>()->IsArray();
}

// False with the exception thrown.
extern "C" bool EdgeCeeModuleInstantiate(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  TryCatch caught(isolate);
  const bool done = record->module.Get(isolate)->InstantiateModule(ContextOf(record), ResolveModule, ResolveSource).FromMaybe(false);
  Rethrow(record->env, caught, true);
  return done;
}

// How far the module is, for V8: 0 it can be evaluated; 1 it can be instantiated; 2 it can be neither, as it is being
// evaluated, or something that it imports is.
extern "C" int32_t EdgeCeeModuleReady(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  v8::HandleScope scope(isolate);
  const Module::Status status = record->module.Get(isolate)->GetStatus();
  if (ReachesRunning(record)) return 2;
  return status < Module::kInstantiated ? 1 : 0;
}

// Evaluates the module: a promise, or null with the exception thrown. With a watch the microtasks of a context that has
// its own run too, and then `over(watch)` says what stopped it all, as for EdgeCeeScriptRun().
extern "C" napi_value EdgeCeeModuleEvaluate(void* data, int32_t (*over)(void*), void* watch, int32_t* stopped) {
  const Record* record = static_cast<Record*>(data);
  napi_env env = record->env;
  Isolate* isolate = env->isolate;
  v8::EscapableHandleScope scope(isolate);
  TryCatch caught(isolate);
  int& running = ModulesOf(isolate).running;
  ++running;
  MaybeLocal<Value> result = record->module.Get(isolate)->Evaluate(ContextOf(record)).FromMaybe(Local<Promise>());
  --running;
  Local<Value> value;
  bool evaluated = result.ToLocal(&value);
  if (watch != nullptr) {
    v8::MicrotaskQueue* queue = record->realm != nullptr ? record->realm->own_microtask_queue.Get() : nullptr;
    if (evaluated && queue != nullptr) {
      // Whoever waits for a promise of the context's would have a job queued there, where nothing runs it after this. So
      // that job is queued now, for a promise of the caller's context.
      Local<Context> outer = isolate->GetCurrentContext();
      Local<Promise::Resolver> resolver;
      evaluated = Promise::Resolver::New(outer).ToLocal(&resolver) && !resolver->Resolve(outer, value).IsNothing();
      if (evaluated) value = resolver->GetPromise();
      napi_microtask_checkpoint_scope__ checkpoint(env->agent);
      queue->PerformCheckpoint(isolate);
    }
    *stopped = over(watch);
    if (*stopped != 0) {
      // process.exit() or worker.terminate() may have come as well, and that is not to be cancelled.
      if (env->agent->termination_requested.load(std::memory_order_acquire)) *stopped = 0;
      else isolate->CancelTerminateExecution();
      if (*stopped != 0) caught.Reset();
      return nullptr;
    }
  }
  if (caught.HasCaught()) {
    Rethrow(env, caught, false);
    return nullptr;
  }
  return evaluated ? napi_v8_wrap_value(env, scope.Escape(value)) : nullptr;
}

// Gives an error that a module's promise was rejected with the line that it is of; what is no object cannot keep it, and
// then the line is what this returns.
extern "C" napi_value EdgeCeeModuleErrorLine(napi_env env, napi_value error) {
  Isolate* isolate = env->isolate;
  Local<Value> value = napi_v8_unwrap_value(error);
  Local<v8::Message> message = v8::Exception::CreateMessage(isolate, value);
  AddLine(env, value, message);
  if (value->IsObject() || message.IsEmpty()) return nullptr;
  const unofficial_napi_internal::ErrorSource source = unofficial_napi_internal::GetErrorSource(env, message);
  Local<String> line;
  if (!source.attach_arrow || !String::NewFromUtf8(isolate, source.text.data(), v8::NewStringType::kNormal,
                                                   static_cast<int>(source.text.size())).ToLocal(&line)) {
    return nullptr;
  }
  return napi_v8_wrap_value(env, line);
}

extern "C" int32_t EdgeCeeModuleStatus(void* data) {
  const Record* record = static_cast<Record*>(data);
  v8::HandleScope scope(record->env->isolate);
  return record->module.Get(record->env->isolate)->GetStatus();
}

// These are of an instantiated module.
extern "C" bool EdgeCeeModuleIsAsync(void* data) {
  const Record* record = static_cast<Record*>(data);
  v8::HandleScope scope(record->env->isolate);
  return record->module.Get(record->env->isolate)->IsGraphAsync();
}

extern "C" napi_value EdgeCeeModuleNamespace(void* data) {
  const Record* record = static_cast<Record*>(data);
  return napi_v8_wrap_value(record->env, record->module.Get(record->env->isolate)->GetModuleNamespace());
}

extern "C" void EdgeCeeModulePrintAwaits(void* data) {
  const Record* record = static_cast<Record*>(data);
  v8::HandleScope scope(record->env->isolate);
  (void)PrintStalled(record->env, record->module.Get(record->env->isolate), "Error: unexpected top-level await at ");
}

// Of a module whose status is "errored".
extern "C" napi_value EdgeCeeModuleError(void* data) {
  const Record* record = static_cast<Record*>(data);
  return napi_v8_wrap_value(record->env, record->module.Get(record->env->isolate)->GetException());
}

// Of a synthetic module. False with the exception thrown.
extern "C" bool EdgeCeeModuleExport(void* data, napi_value name, napi_value value) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  return record->module.Get(isolate)
      ->SetSyntheticModuleExport(isolate, napi_v8_unwrap_value(name).As<String>(), napi_v8_unwrap_value(value))
      .FromMaybe(false);
}

// What `import source` gives. Undefined until it is set.
extern "C" napi_value EdgeCeeModuleSourceObject(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  return napi_v8_wrap_value(record->env, record->holder.Get(isolate)->GetInternalField(kSourceObject).As<Value>());
}

extern "C" void EdgeCeeModuleSetSourceObject(void* data, napi_value object) {
  const Record* record = static_cast<Record*>(data);
  record->holder.Get(record->env->isolate)->SetInternalField(kSourceObject, napi_v8_unwrap_value(object));
}

extern "C" void EdgeCeeModuleNoSource(void* data) {
  const Record* record = static_cast<Record*>(data);
  Isolate* isolate = record->env->isolate;
  NoSourceObject(isolate, isolate->GetCurrentContext(), record->module.Get(isolate));
}

// The code that V8 has of a source text module, as EdgeCeeScriptCache() gives it.
extern "C" bool EdgeCeeModuleCache(void* data, EdgeCeeCache* out) {
  const Record* record = static_cast<Record*>(data);
  v8::HandleScope scope(record->env->isolate);
  ScriptCompiler::CachedData* cache =
      ScriptCompiler::CreateCodeCache(record->module.Get(record->env->isolate)->GetUnboundModuleScript());
  if (cache == nullptr) return false;
  out->data = cache->data;
  out->length = static_cast<size_t>(cache->length);
  out->owner = cache;
  return true;
}

// The namespace of a module that has all that an evaluated one exports, and __esModule. Null with the exception thrown.
extern "C" napi_value EdgeCeeModuleFacade(void* data) {
  const Record* record = static_cast<Record*>(data);
  napi_env env = record->env;
  Isolate* isolate = env->isolate;
  Local<Context> context = isolate->GetCurrentContext();
  Local<Module> original = record->module.Get(isolate);
  // The same source and name each time, for V8 to find what it has compiled.
  const v8::ScriptOrigin origin(Text(isolate, "node:internal/require_module_default_facade"), 0, 0, true, -1, Local<Value>(),
                                false, false, true);
  ScriptCompiler::Source source(
      Text(isolate, "export * from 'original'; export { default } from 'original'; export const __esModule = true;"), origin);
  TryCatch caught(isolate);
  Modules& own = ModulesOf(isolate);
  Local<Module> facade;
  bool linked = false;
  if (ScriptCompiler::CompileModule(isolate, &source).ToLocal(&facade)) {
    own.original = &original;
    linked = facade->InstantiateModule(context, ResolveFacade).FromMaybe(false);
    own.original = nullptr;
  }
  Local<Promise> evaluated;
  if (!linked || !facade->Evaluate(context).ToLocal(&evaluated)) {
    Rethrow(env, caught, false);
    return nullptr;
  }
  return napi_v8_wrap_value(env, facade->GetModuleNamespace());
}

// Has lib/'s function answer import(), or import.meta.
extern "C" bool EdgeCeeModuleHook(napi_env env, bool meta, napi_value function) {
  Isolate* isolate = env->isolate;
  Local<Context> main = env->main_context();
  Modules& own = ModulesOf(isolate);
  if (main->GetExtrasBindingObject()
          ->SetPrivate(main, (meta ? own.meta : own.import).Get(isolate), napi_v8_unwrap_value(function))
          .IsNothing()) {
    return false;
  }
  if (meta) {
    isolate->SetHostInitializeImportMetaObjectCallback(ImportMeta);
  } else {
    isolate->SetHostImportModuleDynamicallyCallback(Import);
    isolate->SetHostImportModuleWithPhaseDynamicallyCallback(ImportWithPhase);
  }
  return true;
}

// For the runtime as it ends: whether no top-level await holds up the module that `object` stands for. It says which do
// when it is to warn.
extern "C" bool EdgeCeeModuleSettled(napi_env env, napi_value object, bool warn) {
  Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  Context::Scope entered(env->main_context());
  Local<Object> holder = HolderOf(isolate, env->main_context(), napi_v8_unwrap_value(object));
  if (holder.IsEmpty()) return true;
  Local<Module> module = ModuleIn(holder);
  if (!module->IsSourceTextModule() || module->GetStatus() < Module::kInstantiated || !module->IsGraphAsync()) return true;
  return !PrintStalled(env, module, warn ? "Warning: Detected unsettled top-level await at " : nullptr);
}
