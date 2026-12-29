// An extension of the V8 provider's: V8's ValueSerializer and ValueDeserializer, for CeeSafe's messaging. What V8 does
// not know, the objects of the runtime's own, it asks CeeSafe about, and CeeSafe makes the errors; the rest is as in
// Node's node_messaging.cc. What V8 itself holds of a message (its bytes, the memory of buffers, compiled WebAssembly
// modules, shared values) is a payload, which any thread may read or free.
#include "node_api.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <new>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#if defined(__GLIBC__) || defined(__APPLE__)
#include <execinfo.h>
#endif
#include <v8.h>

#include "internal/napi_v8_env.h"

namespace {

// An index that is no host object's: an ordinary object follows. process.env is written so.
constexpr uint32_t kOrdinaryObject = UINT32_MAX;

// What the calls below return: done; an exception, or the env's termination, is pending; stopped, with nothing thrown.
enum Outcome : int32_t { kDone = 0, kPending = 1, kStopped = 2 };

using HostWrite = bool (*)(void* context, napi_value object);
using CloneError = void (*)(void* context, napi_value message);
using HostRead = napi_value (*)(void* context, uint32_t index);

struct Free {
  void operator()(uint8_t* data) const { std::free(data); }
};

struct Payload {
  // Charged to the sender's budget, if it has one, until the payload goes. First, so that it is given back last.
  NapiHostCharge charge;
  std::unique_ptr<uint8_t, Free> data;
  size_t size = 0;
  std::vector<std::shared_ptr<v8::BackingStore>> array_buffers;
  std::vector<std::shared_ptr<v8::BackingStore>> shared_array_buffers;
  std::vector<v8::CompiledWasmModule> wasm_modules;
  std::optional<v8::SharedValueConveyor> conveyor;
  bool sender_allows_webassembly = true;
  uint64_t sender_lane = 0;
};

bool AllowsWebAssembly(napi_env env) { return env->agent == nullptr || !env->agent->webassembly_restricted; }

uint64_t Lane(napi_env env) { return env->agent != nullptr ? env->agent->lane_id : 0; }

template <size_t N>
v8::Local<v8::Private> PrivateNamed(v8::Isolate* isolate, const char (&name)[N]) {
  return v8::Private::ForApi(
      isolate, v8::String::NewFromUtf8Literal(isolate, name, v8::NewStringType::kInternalized));
}

// The mark of an object that the runtime's C++ wrapped, by EdgeCeeWrap.
v8::Local<v8::Private> NativeKey(v8::Isolate* isolate) { return PrivateNamed(isolate, "ceesafe:native"); }

bool Has(v8::Local<v8::Context> context, v8::Local<v8::Object> object, v8::Local<v8::Private> key) {
  return object->HasPrivate(context, key).FromMaybe(false);
}

// Whether the object is one of the runtime's native ones, as Node's IsBaseObject: CeeSafe's, whose type tags end with
// `mark`, or the C++'s. An addon's object is not: Node clones one as a plain object.
bool IsNative(napi_env env, v8::Local<v8::Context> context, v8::Local<v8::Object> object, uint64_t mark,
              v8::Local<v8::Private> native_key) {
  if (object->InternalFieldCount() == 0) return false;
  v8::Local<v8::Value> tag;
  if (object->GetPrivate(context, env->agent->type_tag_private_key.Get(env->isolate)).ToLocal(&tag) &&
      tag->IsBigInt()) {
    int sign = 0;
    int count = 2;
    uint64_t words[2] = {0, 0};
    tag.As<v8::BigInt>()->ToWordsArray(&sign, &count, words);
    if (count == 2 && words[1] == mark) return true;
  }
  return Has(context, object, native_key);
}

// An exception that V8 threw becomes N-API's pending one; a termination stays V8's.
Outcome Failed(napi_env env, v8::TryCatch* caught) {
  if (caught->HasTerminated() || napi_v8_terminating(env)) {
    napi_v8_fail_terminating(env);
    return kPending;
  }
  if (!caught->HasCaught()) return kStopped;
  napi_v8_set_last_exception(env, caught->Exception(), caught->Message());
  return kPending;
}

class Writer final : public v8::ValueSerializer::Delegate {
 public:
  Writer(napi_env env, void* context, uint64_t mark, HostWrite write_host, CloneError clone_error)
      : env_(env),
        isolate_(env->isolate),
        context_(context),
        mark_(mark),
        write_host_(write_host),
        clone_error_(clone_error),
        native_key_(NativeKey(env->isolate)),
        mode_key_(PrivateNamed(env->isolate, "node:transfer_mode")),
        env_key_(PrivateNamed(env->isolate, "ceesafe:process.env")),
        serializer_(env->isolate, this) {
    if (env->agent != nullptr && env->agent->host_memory != nullptr) {
      charge_ = NapiHostCharge(env->agent->host_memory, NapiHostMemory::kSerializedMessage);
    }
  }

  v8::ValueSerializer& serializer() { return serializer_; }

  int32_t AddBuffer(v8::Local<v8::Value> value) {
    if (!value->IsArrayBuffer()) return 0;
    v8::Local<v8::ArrayBuffer> buffer = value.As<v8::ArrayBuffer>();
    if (!buffer->IsDetachable() || buffer->WasDetached()) return 2;
    if (std::find(buffers_.begin(), buffers_.end(), buffer) != buffers_.end()) return 3;
    serializer_.TransferArrayBuffer(static_cast<uint32_t>(buffers_.size()), buffer);
    buffers_.push_back(buffer);
    return 1;
  }

  // The transferred buffers are the message's from here.
  bool Detach() {
    for (v8::Local<v8::ArrayBuffer> buffer : buffers_) {
      std::shared_ptr<v8::BackingStore> store = buffer->GetBackingStore();
      if (buffer->Detach(v8::Local<v8::Value>()).IsNothing()) return false;
      stores_.push_back(std::move(store));
    }
    return true;
  }

  Payload* End() {
    std::pair<uint8_t*, size_t> bytes = serializer_.Release();
    std::unique_ptr<uint8_t, Free> data(bytes.first);
    if (data == nullptr) return nullptr;
    if (!charge_.Grow(sizeof(Payload), true)) return nullptr;
    auto* payload = new (std::nothrow) Payload();
    if (payload == nullptr) return nullptr;
    payload->charge = std::move(charge_);
    payload->data = std::move(data);
    payload->size = bytes.second;
    payload->array_buffers = std::move(stores_);
    payload->shared_array_buffers = std::move(shared_stores_);
    payload->wasm_modules = std::move(wasm_modules_);
    payload->conveyor = std::move(conveyor_);
    payload->sender_allows_webassembly = AllowsWebAssembly(env_);
    payload->sender_lane = Lane(env_);
    return payload;
  }

  void ThrowDataCloneError(v8::Local<v8::String> message) override {
    clone_error_(context_, napi_v8_wrap_value(env_, message));
    napi_v8_rethrow_pending_exception(env_);
  }

  bool HasCustomHostObject(v8::Isolate*) override { return true; }

  v8::Maybe<bool> IsHostObject(v8::Isolate*, v8::Local<v8::Object> object) override {
    v8::Local<v8::Context> context = isolate_->GetCurrentContext();
    return v8::Just(Has(context, object, mode_key_) || IsNative(env_, context, object, mark_, native_key_));
  }

  v8::Maybe<bool> WriteHostObject(v8::Isolate*, v8::Local<v8::Object> object) override {
    v8::HandleScope scope(isolate_);
    v8::Local<v8::Context> context = isolate_->GetCurrentContext();
    if (Has(context, object, env_key_)) return WriteEnvironment(context, object);
    if (write_host_(context_, napi_v8_wrap_value(env_, object))) return v8::Just(true);
    napi_v8_rethrow_pending_exception(env_);
    return v8::Nothing<bool>();
  }

  v8::Maybe<uint32_t> GetSharedArrayBufferId(v8::Isolate*, v8::Local<v8::SharedArrayBuffer> buffer) override {
    for (uint32_t i = 0; i < shared_.size(); ++i) {
      if (shared_[i] == buffer) return v8::Just(i);
    }
    if (!charge_.Grow(sizeof(std::shared_ptr<v8::BackingStore>), true)) return OutOfMemory();
    // V8's scopes close around each object, so these are held apart from them.
    shared_.emplace_back(isolate_, buffer);
    shared_stores_.push_back(buffer->GetBackingStore());
    return v8::Just(static_cast<uint32_t>(shared_.size() - 1));
  }

  v8::Maybe<uint32_t> GetWasmModuleTransferId(v8::Isolate*, v8::Local<v8::WasmModuleObject> module) override {
    if (!charge_.Grow(sizeof(v8::CompiledWasmModule), true)) return OutOfMemory();
    wasm_modules_.push_back(module->GetCompiledModule());
    return v8::Just(static_cast<uint32_t>(wasm_modules_.size() - 1));
  }

  bool AdoptSharedValueConveyor(v8::Isolate*, v8::SharedValueConveyor&& conveyor) override {
    conveyor_.emplace(std::move(conveyor));
    return true;
  }

  // Each growth is charged before it is made; V8 reports one that is refused as its out-of-memory clone error.
  void* ReallocateBufferMemory(void* old, size_t size, size_t* actual) override {
    const size_t growth = size > capacity_ ? size - capacity_ : 0;
    if (!charge_.Grow(growth, true)) return nullptr;
    void* grown = std::realloc(old, size);
    if (grown == nullptr) {
      charge_.Shrink(growth);
      return nullptr;
    }
    capacity_ = size;
    *actual = size;
    return grown;
  }

  void FreeBufferMemory(void* buffer) override { std::free(buffer); }

 private:
  // process.env goes as an ordinary object with its variables.
  v8::Maybe<bool> WriteEnvironment(v8::Local<v8::Context> context, v8::Local<v8::Object> object) {
    v8::Local<v8::Array> names;
    if (!object->GetPropertyNames(context, v8::KeyCollectionMode::kOwnOnly, v8::ONLY_ENUMERABLE, v8::IndexFilter::kSkipIndices)
             .ToLocal(&names)) {
      return v8::Nothing<bool>();
    }
    v8::Local<v8::Object> plain = v8::Object::New(isolate_);
    for (uint32_t i = 0; i < names->Length(); ++i) {
      v8::Local<v8::Value> name;
      v8::Local<v8::Value> value;
      if (!names->Get(context, i).ToLocal(&name) || !object->Get(context, name).ToLocal(&value) ||
          plain->Set(context, name, value).IsNothing()) {
        return v8::Nothing<bool>();
      }
    }
    serializer_.WriteUint32(kOrdinaryObject);
    return serializer_.WriteValue(context, plain);
  }

  v8::Maybe<uint32_t> OutOfMemory() {
    ThrowDataCloneError(v8::String::NewFromUtf8Literal(isolate_, "Data cannot be cloned, out of memory."));
    return v8::Nothing<uint32_t>();
  }

  napi_env env_;
  v8::Isolate* isolate_;
  void* context_;
  uint64_t mark_;
  HostWrite write_host_;
  CloneError clone_error_;
  v8::Local<v8::Private> native_key_;
  v8::Local<v8::Private> mode_key_;
  v8::Local<v8::Private> env_key_;
  NapiHostCharge charge_;
  size_t capacity_ = 0;
  std::vector<v8::Local<v8::ArrayBuffer>> buffers_;
  std::vector<std::shared_ptr<v8::BackingStore>> stores_;
  std::vector<v8::Global<v8::SharedArrayBuffer>> shared_;
  std::vector<std::shared_ptr<v8::BackingStore>> shared_stores_;
  std::vector<v8::CompiledWasmModule> wasm_modules_;
  std::optional<v8::SharedValueConveyor> conveyor_;
  // Last: V8 asks this delegate as it is made.
  v8::ValueSerializer serializer_;
};

class Reader final : public v8::ValueDeserializer::Delegate {
 public:
  Reader(napi_env env, Payload* payload, void* context, HostRead read_host)
      : env_(env),
        payload_(payload),
        context_(context),
        read_host_(read_host),
        deserializer_(env->isolate, payload->data.get(), payload->size, this) {}

  v8::ValueDeserializer& deserializer() { return deserializer_; }

  // V8 makes a compiled module's object, and that of a memory over a shared buffer, without asking whether the env may
  // have WebAssembly; and a module shares its compile jobs, which belong to one instance's lane. The provider's own
  // messages are refused for the same reasons.
  const char* Refusal() const {
    if (!AllowsWebAssembly(env_) &&
        (!payload_->wasm_modules.empty() ||
         (payload_->sender_allows_webassembly && !payload_->shared_array_buffers.empty()))) {
      return "This environment cannot receive WebAssembly modules or the shared memory of an environment that has "
             "WebAssembly";
    }
    if (!payload_->wasm_modules.empty() && payload_->sender_lane != Lane(env_)) {
      return "A WebAssembly.Module cannot be transferred to another instance";
    }
    return nullptr;
  }

  // The buffers' memory, and the header. A transferred buffer's is this env's from here.
  bool Begin(v8::Local<v8::Context> context) {
    for (const std::shared_ptr<v8::BackingStore>& store : payload_->shared_array_buffers) {
      shared_.push_back(v8::SharedArrayBuffer::New(env_->isolate, store));
    }
    for (uint32_t i = 0; i < payload_->array_buffers.size(); ++i) {
      deserializer_.TransferArrayBuffer(
          i, v8::ArrayBuffer::New(env_->isolate, std::move(payload_->array_buffers[i])));
    }
    payload_->array_buffers.clear();
    return deserializer_.ReadHeader(context).FromMaybe(false);
  }

  v8::MaybeLocal<v8::Object> ReadHostObject(v8::Isolate* isolate) override {
    uint32_t index = 0;
    if (!deserializer_.ReadUint32(&index)) return {};
    v8::EscapableHandleScope scope(isolate);
    v8::Local<v8::Value> value;
    if (index == kOrdinaryObject) {
      if (!deserializer_.ReadValue(isolate->GetCurrentContext()).ToLocal(&value)) return {};
    } else {
      napi_value found = read_host_(context_, index);
      if (found == nullptr) {
        napi_v8_rethrow_pending_exception(env_);
        return {};
      }
      value = napi_v8_unwrap_value(found);
    }
    if (!value->IsObject()) return {};
    return scope.Escape(value.As<v8::Object>());
  }

  v8::MaybeLocal<v8::SharedArrayBuffer> GetSharedArrayBufferFromId(v8::Isolate*, uint32_t id) override {
    if (id >= shared_.size()) return {};
    return shared_[id];
  }

  v8::MaybeLocal<v8::WasmModuleObject> GetWasmModuleFromId(v8::Isolate* isolate, uint32_t id) override {
    if (id >= payload_->wasm_modules.size()) return {};
    return v8::WasmModuleObject::FromCompiledModule(isolate, payload_->wasm_modules[id]);
  }

  const v8::SharedValueConveyor* GetSharedValueConveyor(v8::Isolate*) override {
    return payload_->conveyor.has_value() ? &*payload_->conveyor : nullptr;
  }

 private:
  napi_env env_;
  Payload* payload_;
  void* context_;
  HostRead read_host_;
  std::vector<v8::Local<v8::SharedArrayBuffer>> shared_;
  v8::ValueDeserializer deserializer_;
};

}  // namespace

// process.env, as Node's node_env_var.cc makes it: an object of V8's whose properties are the env's variables. The
// variables are the C++'s (edge_process.cc), behind these functions, which may leave an exception pending.
struct EdgeCeeEnvironment {
  bool (*get)(napi_env env, const std::string& key, std::string* value);
  void (*set)(napi_env env, const std::string& key, const std::string& value);
  void (*unset)(napi_env env, const std::string& key);
  std::vector<std::string> (*keys)(napi_env env);
  // --pending-deprecation's warning for a value that is not a string, a number or a boolean.
  void (*warn)(napi_env env, napi_value value);
};

// CeeSafe's: what the env does as one of its variables is used, or the process for a null env. 1 for --trace-env, 2 for
// --trace-env-js-stack, 4 for --trace-env-native-stack.
extern "C" uint32_t EdgeCeeTracesVariables(napi_env env);

// Node's TraceEnvVar: says what is done, with the variable unless it is null, and shows where.
extern "C" void EdgeCeeTraceVariable(napi_env env, const char* what, const char* name, size_t length) {
  const uint32_t traces = EdgeCeeTracesVariables(env);
  if ((traces & 1) != 0) {
    if (name == nullptr) {
      std::fprintf(stderr, "[--trace-env] %s\n", what);
    } else {
      std::fprintf(stderr, "[--trace-env] %s \"%.*s\"\n", what, static_cast<int>(length), name);
    }
  }
#if defined(__GLIBC__) || defined(__APPLE__)
  if ((traces & 4) != 0) {
    void* frames[256];
    const int count = backtrace(frames, 256);
    char** names = backtrace_symbols(frames, count);
    std::fprintf(stderr, "----- Native stack trace -----\n\n");
    for (int i = 1; names != nullptr && i < count; ++i) std::fprintf(stderr, "%2d: %s\n", i, names[i]);
    std::free(names);
  }
#endif
  v8::Isolate* isolate = v8::Isolate::TryGetCurrent();
  if ((traces & 2) == 0 || isolate == nullptr) return;
  v8::HandleScope scope(isolate);
  v8::Local<v8::StackTrace> stack = v8::StackTrace::CurrentStackTrace(isolate, 10, v8::StackTrace::kDetailed);
  if (stack->GetFrameCount() == 0) return;
  std::fprintf(stderr, "\n----- JavaScript stack trace -----\n\n");
  for (int i = 0; i < stack->GetFrameCount(); ++i) {
    v8::Local<v8::StackFrame> frame = stack->GetFrame(isolate, i);
    v8::String::Utf8Value function(isolate, frame->GetFunctionName());
    v8::String::Utf8Value script(isolate, frame->GetScriptName());
    const bool named = frame->IsEval() || function.length() != 0;
    const char* file = *script != nullptr ? *script : "(null)";
    std::fprintf(stderr, named ? "%d: %s (%s:%d:%d)\n" : "%d: %s%s:%d:%d\n", i + 1,
                 frame->IsEval() ? "[eval]" : named ? *function : "", file, frame->GetLineNumber(), frame->GetColumn());
    if (frame->IsEval()) break;
  }
  std::fprintf(stderr, "\n\n");
}

namespace {

struct EnvironmentObject {
  napi_env env;
  const EdgeCeeEnvironment* variables;
};

template <typename Info>
const EnvironmentObject& EnvironmentOf(const Info& info) {
  return *static_cast<EnvironmentObject*>(info.DataV2().template As<v8::External>()->Value(v8::kExternalPointerTypeTagDefault));
}

std::string Text(v8::Isolate* isolate, v8::Local<v8::String> string) {
  v8::String::Utf8Value text(isolate, string);
  return *text != nullptr ? std::string(*text, text.length()) : std::string();
}

bool Get(const EnvironmentObject& own, const char* what, v8::Local<v8::Name> name, std::string* value) {
  const std::string key = Text(own.env->isolate, name.As<v8::String>());
  const bool found = own.variables->get(own.env, key, value);
  EdgeCeeTraceVariable(own.env, what, key.data(), key.size());
  return found;
}

v8::Intercepted GetVariable(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Value>& info) {
  if (name->IsSymbol()) {
    info.GetReturnValue().SetUndefined();
    return v8::Intercepted::kYes;
  }
  std::string value;
  v8::Local<v8::String> string;
  if (!Get(EnvironmentOf(info), "get", name, &value) ||
      !v8::String::NewFromUtf8(info.GetIsolate(), value.data(), v8::NewStringType::kNormal, static_cast<int>(value.size()))
           .ToLocal(&string)) {
    return v8::Intercepted::kNo;
  }
  info.GetReturnValue().Set(string);
  return v8::Intercepted::kYes;
}

v8::Intercepted SetVariable(v8::Local<v8::Name> name, v8::Local<v8::Value> value,
                            const v8::PropertyCallbackInfo<v8::Boolean>& info) {
  const EnvironmentObject& own = EnvironmentOf(info);
  v8::Isolate* isolate = info.GetIsolate();
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  own.variables->warn(own.env, napi_v8_wrap_value(own.env, value));
  if (napi_v8_rethrow_pending_exception(own.env)) return v8::Intercepted::kYes;
  v8::Local<v8::String> key;
  v8::Local<v8::String> string;
  if (!name->ToString(context).ToLocal(&key) || !value->ToString(context).ToLocal(&string)) return v8::Intercepted::kYes;
  const std::string variable = Text(isolate, key);
  own.variables->set(own.env, variable, Text(isolate, string));
  EdgeCeeTraceVariable(own.env, "set", variable.data(), variable.size());
  return v8::Intercepted::kYes;
}

v8::Intercepted QueryVariable(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Integer>& info) {
  std::string value;
  if (!name->IsString() || !Get(EnvironmentOf(info), "query", name, &value)) return v8::Intercepted::kNo;
  info.GetReturnValue().Set(v8::None);
  return v8::Intercepted::kYes;
}

v8::Intercepted DeleteVariable(v8::Local<v8::Name> name, const v8::PropertyCallbackInfo<v8::Boolean>& info) {
  if (name->IsString()) {
    const EnvironmentObject& own = EnvironmentOf(info);
    const std::string variable = Text(info.GetIsolate(), name.As<v8::String>());
    own.variables->unset(own.env, variable);
    EdgeCeeTraceVariable(own.env, "delete", variable.data(), variable.size());
  }
  info.GetReturnValue().Set(true);
  return v8::Intercepted::kYes;
}

void ListVariables(const v8::PropertyCallbackInfo<v8::Array>& info) {
  const EnvironmentObject& own = EnvironmentOf(info);
  EdgeCeeTraceVariable(own.env, "enumerate environment variables", nullptr, 0);
  v8::Isolate* isolate = info.GetIsolate();
  std::vector<v8::Local<v8::Value>> names;
  for (const std::string& key : own.variables->keys(own.env)) {
    v8::Local<v8::String> name;
    if (!v8::String::NewFromUtf8(isolate, key.data(), v8::NewStringType::kNormal, static_cast<int>(key.size())).ToLocal(&name)) {
      return;
    }
    names.push_back(name);
  }
  info.GetReturnValue().Set(v8::Array::New(isolate, names.data(), names.size()));
}

v8::Intercepted DefineVariable(v8::Local<v8::Name> name, const v8::PropertyDescriptor& given,
                               const v8::PropertyCallbackInfo<v8::Boolean>& info) {
  const bool accessor = !given.has_value() && (given.has_get() || given.has_set());
  if (given.has_value() && given.has_writable() && given.has_enumerable() && given.has_configurable() &&
      given.writable() && given.enumerable() && given.configurable()) {
    return SetVariable(name, given.value(), info);
  }
  napi_env env = EnvironmentOf(info).env;
  napi_throw_type_error(env, "ERR_INVALID_OBJECT_DEFINE_PROPERTY",
                        accessor ? "'process.env' does not accept an accessor(getter/setter) descriptor"
                                 : "'process.env' only accepts a configurable, writable, and enumerable data descriptor");
  napi_v8_rethrow_pending_exception(env);
  return v8::Intercepted::kYes;
}

}  // namespace

// The object, which is the env's as long as it lives; null when it cannot be made.
extern "C" napi_value EdgeCeeEnvironmentObject(napi_env env, const EdgeCeeEnvironment* variables) {
  v8::Isolate* isolate = env->isolate;
  v8::EscapableHandleScope scope(isolate);
  v8::Local<v8::Context> context = env->context();
  auto* own = new (std::nothrow) EnvironmentObject{env, variables};
  if (own == nullptr) return nullptr;
  v8::Local<v8::ObjectTemplate> template_ = v8::ObjectTemplate::New(isolate, v8::FunctionTemplate::New(isolate));
  template_->SetHandler(v8::NamedPropertyHandlerConfiguration(
      GetVariable, SetVariable, QueryVariable, DeleteVariable, ListVariables, DefineVariable, nullptr,
      v8::External::New(isolate, own, v8::kExternalPointerTypeTagDefault), v8::PropertyHandlerFlags::kHasNoSideEffect));
  v8::Local<v8::Object> object;
  if (!template_->NewInstance(context).ToLocal(&object) ||
      object->SetPrivate(context, PrivateNamed(isolate, "ceesafe:process.env"), v8::True(isolate)).IsNothing()) {
    delete own;
    return nullptr;
  }
  // The object can be asked for as long as the env runs JavaScript, and what it asks goes after that.
  napi_value result = napi_v8_wrap_value(env, scope.Escape(object));
  if (napi_add_finalizer(env, result, own, [](napi_env, void* data, void*) { delete static_cast<EnvironmentObject*>(data); },
                         nullptr, nullptr) != napi_ok) {
    delete own;
    return nullptr;
  }
  return result;
}

// What messaging has to know of a value that is an object or a function; zeros for any other.
struct EdgeCeeMessageLook {
  uint32_t object;
  // One of the runtime's native objects.
  uint32_t native;
  // It has a transfer mode, as lib/'s markTransferMode gives one.
  uint32_t marked;
  uint32_t mode;
  // markAsUntransferable's.
  uint32_t untransferable;
  int32_t hash;
};

extern "C" void EdgeCeeMessageLookAt(napi_env env, napi_value value, uint64_t mark, EdgeCeeMessageLook* look) {
  *look = {};
  v8::Local<v8::Value> raw = napi_v8_unwrap_value(value);
  if (raw.IsEmpty() || !raw->IsObject()) return;
  v8::Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  v8::Local<v8::Context> context = env->context();
  v8::Local<v8::Object> object = raw.As<v8::Object>();
  look->object = 1;
  look->hash = object->GetIdentityHash();
  look->native = IsNative(env, context, object, mark, NativeKey(isolate));
  look->untransferable = Has(context, object, PrivateNamed(isolate, "node:untransferableObject"));
  v8::Local<v8::Private> key = PrivateNamed(isolate, "node:transfer_mode");
  look->marked = Has(context, object, key);
  v8::Local<v8::Value> mode;
  if (look->marked && object->GetPrivate(context, key).ToLocal(&mode) && mode->IsUint32()) {
    look->mode = mode.As<v8::Uint32>()->Value();
  }
}

// The name of the function that made the object, as V8 knows it.
extern "C" napi_value EdgeCeeConstructorName(napi_env env, napi_value value) {
  v8::Local<v8::Value> raw = napi_v8_unwrap_value(value);
  if (raw.IsEmpty() || !raw->IsObject()) return nullptr;
  return napi_v8_wrap_value(env, raw.As<v8::Object>()->GetConstructorName());
}

// napi_wrap, by the name that the runtime's own C++ is compiled to call: it marks the object as the runtime's.
extern "C" napi_status EdgeCeeWrap(napi_env env, napi_value value, void* data, node_api_basic_finalize finalize,
                                   void* hint, napi_ref* result) {
  const napi_status status = napi_wrap(env, value, data, finalize, hint, result);
  if (status != napi_ok) return status;
  v8::HandleScope scope(env->isolate);
  (void)napi_v8_unwrap_value(value).As<v8::Object>()->SetPrivate(
      env->context(), NativeKey(env->isolate), v8::True(env->isolate));
  return napi_ok;
}

// A native object that Node has as V8's own, not a BaseObject: a message has it as a plain object.
extern "C" void EdgeCeeWrappedPlain(napi_env env, napi_value value) {
  v8::HandleScope scope(env->isolate);
  (void)napi_v8_unwrap_value(value).As<v8::Object>()->DeletePrivate(env->context(), NativeKey(env->isolate));
}

// A writer lives within one call from JavaScript, in whose handle scope it is made.
extern "C" void* EdgeCeeMessageWriterNew(napi_env env, void* context, uint64_t mark, HostWrite write_host,
                                         CloneError clone_error) {
  return new (std::nothrow) Writer(env, context, mark, write_host, clone_error);
}

extern "C" void EdgeCeeMessageWriterFree(void* writer) { delete static_cast<Writer*>(writer); }

// Adds an ArrayBuffer that is transferred: 1, or 0 for any other value, 2 for one that cannot be, 3 for one added before.
extern "C" int32_t EdgeCeeMessageWriterBuffer(void* writer, napi_value value) {
  return static_cast<Writer*>(writer)->AddBuffer(napi_v8_unwrap_value(value));
}

extern "C" void EdgeCeeMessageWriterIndex(void* writer, uint32_t index) {
  static_cast<Writer*>(writer)->serializer().WriteUint32(index);
}

// Writes a value, after the header when it is the first.
extern "C" int32_t EdgeCeeMessageWriterValue(napi_env env, void* writer, napi_value value, bool first) {
  if (napi_v8_terminating(env)) {
    napi_v8_fail_terminating(env);
    return kPending;
  }
  v8::HandleScope scope(env->isolate);
  v8::Local<v8::Context> context = env->context();
  v8::Context::Scope context_scope(context);
  v8::TryCatch caught(env->isolate);
  v8::ValueSerializer& serializer = static_cast<Writer*>(writer)->serializer();
  if (first) serializer.WriteHeader();
  if (serializer.WriteValue(context, napi_v8_unwrap_value(value)).FromMaybe(false)) return kDone;
  return Failed(env, &caught);
}

extern "C" int32_t EdgeCeeMessageWriterDetach(napi_env env, void* writer) {
  v8::HandleScope scope(env->isolate);
  v8::TryCatch caught(env->isolate);
  return static_cast<Writer*>(writer)->Detach() ? kDone : Failed(env, &caught);
}

// What was written, or null when there is no memory for it. The writer is still to be freed.
extern "C" void* EdgeCeeMessageWriterEnd(void* writer) { return static_cast<Writer*>(writer)->End(); }

extern "C" void EdgeCeeMessagePayloadFree(void* payload) { delete static_cast<Payload*>(payload); }

// A reader lives within one call into the env, in whose handle scope it is made, and as long as its payload at most.
extern "C" void* EdgeCeeMessageReaderNew(napi_env env, void* payload, void* context, HostRead read_host) {
  return new (std::nothrow) Reader(env, static_cast<Payload*>(payload), context, read_host);
}

extern "C" void EdgeCeeMessageReaderFree(void* reader) { delete static_cast<Reader*>(reader); }

// Takes the buffers and reads the header: once, before the values.
extern "C" int32_t EdgeCeeMessageReaderBegin(napi_env env, void* reader) {
  if (napi_v8_terminating(env)) {
    napi_v8_fail_terminating(env);
    return kPending;
  }
  auto* own = static_cast<Reader*>(reader);
  if (const char* refusal = own->Refusal()) {
    napi_throw_error(env, nullptr, refusal);
    return kPending;
  }
  v8::Local<v8::Context> context = env->context();
  v8::Context::Scope context_scope(context);
  v8::TryCatch caught(env->isolate);
  return own->Begin(context) ? kDone : Failed(env, &caught);
}

extern "C" int32_t EdgeCeeMessageReaderValue(napi_env env, void* reader, napi_value* result) {
  if (napi_v8_terminating(env)) {
    napi_v8_fail_terminating(env);
    return kPending;
  }
  v8::EscapableHandleScope scope(env->isolate);
  v8::Local<v8::Context> context = env->context();
  v8::Context::Scope context_scope(context);
  v8::TryCatch caught(env->isolate);
  v8::Local<v8::Value> value;
  if (!static_cast<Reader*>(reader)->deserializer().ReadValue(context).ToLocal(&value)) return Failed(env, &caught);
  *result = napi_v8_wrap_value(env, scope.Escape(value));
  return kDone;
}
