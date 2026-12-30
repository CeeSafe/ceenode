// An extension of the V8 provider's, for CeeSafe's v8, heap_utils, internal_only_v8, serdes and performance: what V8 says
// and does that N-API has no call for. Each function is one request of V8's, and what it finds goes to CeeSafe's
// functions, which make of it what Node's node_v8.cc, heap_utils.cc, node_serdes.cc and node_perf.cc do.
#include "node_api.h"

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <memory>
#include <new>
#include <string>
#include <utility>
#include <vector>

#include <cppgc/heap-statistics.h>
#include <v8-cppgc.h>
#include <v8-profiler.h>
#include <v8.h>

#include "internal/napi_v8_env.h"

extern "C" uint32_t EdgeCeeCodeTag() { return v8::ScriptCompiler::CachedDataVersionTag(); }

extern "C" bool EdgeCeeOneByte(napi_value value) {
  v8::Local<v8::Value> string = napi_v8_unwrap_value(value);
  return string->IsString() && string.As<v8::String>()->IsOneByte();
}

extern "C" uint64_t EdgeCeeHashSeed(napi_env env) { return env->isolate->GetHashSeed(); }

extern "C" void EdgeCeeHeapCode(napi_env env, double* numbers) {
  v8::HeapCodeStatistics code;
  env->isolate->GetHeapCodeAndMetadataStatistics(&code);
  numbers[0] = static_cast<double>(code.code_and_metadata_size());
  numbers[1] = static_cast<double>(code.bytecode_and_metadata_size());
  numbers[2] = static_cast<double>(code.external_script_source_size());
  numbers[3] = static_cast<double>(code.cpu_profiler_metadata_size());
}

// A snapshot of the heap, which its holder frees on the env's thread before the env's engine goes.
extern "C" const v8::HeapSnapshot* EdgeCeeSnapshotTake(napi_env env, bool internals, bool numbers) {
  v8::HeapProfiler::HeapSnapshotOptions options;
  options.snapshot_mode = internals ? v8::HeapProfiler::HeapSnapshotMode::kExposeInternals
                                    : v8::HeapProfiler::HeapSnapshotMode::kRegular;
  options.numerics_mode = numbers ? v8::HeapProfiler::NumericsMode::kExposeNumericValues
                                  : v8::HeapProfiler::NumericsMode::kHideNumericValues;
  v8::HandleScope scope(env->isolate);
  return env->isolate->GetHeapProfiler()->TakeHeapSnapshot(options);
}

// Its JSON, a piece at a time, for as long as `piece` takes them; false when one was not taken.
extern "C" bool EdgeCeeSnapshotWrite(const v8::HeapSnapshot* snapshot, void* to,
                                     bool (*piece)(void* to, const char* text, size_t length)) {
  class Stream final : public v8::OutputStream {
   public:
    Stream(void* to, bool (*piece)(void*, const char*, size_t)) : to_(to), piece_(piece) {}
    int GetChunkSize() override { return 65536; }
    void EndOfStream() override {}
    WriteResult WriteAsciiChunk(char* data, int size) override {
      taken = piece_(to_, data, static_cast<size_t>(size));
      return taken ? kContinue : kAbort;
    }
    bool taken = true;

   private:
    void* to_;
    bool (*piece_)(void*, const char*, size_t);
  } stream(to, piece);
  snapshot->Serialize(&stream, v8::HeapSnapshot::kJSON);
  return stream.taken;
}

extern "C" void EdgeCeeSnapshotFree(const v8::HeapSnapshot* snapshot) {
  const_cast<v8::HeapSnapshot*>(snapshot)->Delete();
}

// Garbage collections: `begins` and `ends` are called within each, when nothing may be made in the heap.
struct EdgeCeeGcWatch {
  v8::Isolate* isolate;
  void* data;
  void (*begins)(void* data, uint32_t type, uint32_t flags);
  void (*ends)(void* data, uint32_t type, uint32_t flags);

  static void Begins(v8::Isolate*, v8::GCType type, v8::GCCallbackFlags flags, void* data) {
    auto* watch = static_cast<EdgeCeeGcWatch*>(data);
    watch->begins(watch->data, static_cast<uint32_t>(type), static_cast<uint32_t>(flags));
  }
  static void Ends(v8::Isolate*, v8::GCType type, v8::GCCallbackFlags flags, void* data) {
    auto* watch = static_cast<EdgeCeeGcWatch*>(data);
    watch->ends(watch->data, static_cast<uint32_t>(type), static_cast<uint32_t>(flags));
  }
};

extern "C" EdgeCeeGcWatch* EdgeCeeGcWatchNew(napi_env env, void* data, void (*begins)(void*, uint32_t, uint32_t),
                                             void (*ends)(void*, uint32_t, uint32_t)) {
  auto* watch = new (std::nothrow) EdgeCeeGcWatch{env->isolate, data, begins, ends};
  if (watch == nullptr) return nullptr;
  watch->isolate->AddGCPrologueCallback(EdgeCeeGcWatch::Begins, watch);
  watch->isolate->AddGCEpilogueCallback(EdgeCeeGcWatch::Ends, watch);
  return watch;
}

extern "C" void EdgeCeeGcWatchFree(EdgeCeeGcWatch* watch) {
  watch->isolate->RemoveGCPrologueCallback(EdgeCeeGcWatch::Begins, watch);
  watch->isolate->RemoveGCEpilogueCallback(EdgeCeeGcWatch::Ends, watch);
  delete watch;
}

// Asks `full` for a new limit when the heap is about to reach its own, before whoever asked for that earlier.
extern "C" void EdgeCeeHeapFullWatch(napi_env env, size_t (*full)(void* data, size_t limit, size_t initial), void* data) {
  env->isolate->AddNearHeapLimitCallback(full, data);
}

extern "C" void EdgeCeeHeapFullForget(napi_env env, size_t (*full)(void* data, size_t limit, size_t initial)) {
  env->isolate->RemoveNearHeapLimitCallback(full, 0);
}

// The heap has its first limit again once it is under that share of it.
extern "C" void EdgeCeeHeapLimitRestore(napi_env env, double share) {
  env->isolate->AutomaticallyRestoreInitialHeapLimit(share);
}

// What the C++ heap says of itself, in Node's order: each list after its length.
extern "C" bool EdgeCeeCppHeap(napi_env env, bool brief, void* to, void (*number)(void* to, double value),
                               void (*text)(void* to, const char* text, size_t length)) {
  v8::CppHeap* heap = env->isolate->GetCppHeap();
  if (heap == nullptr) return false;
  const cppgc::HeapStatistics all = heap->CollectStatistics(brief ? cppgc::HeapStatistics::DetailLevel::kBrief
                                                                  : cppgc::HeapStatistics::DetailLevel::kDetailed);
  const auto count = [&](size_t value) { number(to, static_cast<double>(value)); };
  const auto counts = [&](const std::vector<size_t>& values) {
    count(values.size());
    for (const size_t value : values) count(value);
  };
  count(all.committed_size_bytes);
  count(all.resident_size_bytes);
  count(all.used_size_bytes);
  count(all.space_stats.size());
  for (const auto& space : all.space_stats) {
    text(to, space.name.data(), space.name.size());
    count(space.committed_size_bytes);
    count(space.resident_size_bytes);
    count(space.used_size_bytes);
    count(space.page_stats.size());
    for (const auto& page : space.page_stats) {
      count(page.committed_size_bytes);
      count(page.resident_size_bytes);
      count(page.used_size_bytes);
      count(page.object_statistics.size());
      for (const auto& object : page.object_statistics) {
        count(object.allocated_bytes);
        count(object.object_count);
      }
    }
    counts(space.free_list_stats.bucket_size);
    counts(space.free_list_stats.free_count);
    counts(space.free_list_stats.free_size);
  }
  count(all.type_names.size());
  for (const std::string& name : all.type_names) text(to, name.data(), name.size());
  return true;
}

// Every object of this context that has `prototype` in its chain of prototypes, in an array.
extern "C" napi_value EdgeCeeQueryObjects(napi_env env, napi_value prototype) {
  class Chain final : public v8::QueryObjectPredicate {
   public:
    Chain(v8::Isolate* isolate, v8::Local<v8::Context> context, v8::Local<v8::Value> search)
        : isolate_(isolate), context_(context), search_(search) {}
    bool Filter(v8::Local<v8::Object> object) override {
      v8::Local<v8::Context> made_in;
      if (!object->GetCreationContext(isolate_).ToLocal(&made_in) || made_in != context_) return false;
      for (v8::Local<v8::Value> at = object->GetPrototype(); at->IsObject(); at = at.As<v8::Object>()->GetPrototype()) {
        if (search_ == at) return true;
      }
      return false;
    }

   private:
    v8::Isolate* isolate_;
    v8::Local<v8::Context> context_;
    v8::Local<v8::Value> search_;
  };
  v8::Isolate* isolate = env->isolate;
  v8::EscapableHandleScope scope(isolate);
  v8::Local<v8::Context> context = isolate->GetCurrentContext();
  Chain chain(isolate, context, napi_v8_unwrap_value(prototype));
  std::vector<v8::Global<v8::Object>> found;
  isolate->GetHeapProfiler()->QueryObjects(context, &chain, &found);
  v8::LocalVector<v8::Value> objects(isolate);
  objects.reserve(found.size());
  for (const v8::Global<v8::Object>& object : found) objects.push_back(object.Get(isolate));
  return napi_v8_wrap_value(env, scope.Escape(v8::Array::New(isolate, objects.data(), objects.size())));
}

// serdes. What the calls below return: done; an exception, or the env's termination, is pending; and nothing, for a
// value that V8 gives none for without throwing.
namespace {

enum Outcome : int32_t { kDone = 0, kPending = 1, kNothing = 2 };

// What CeeSafe answers a question of V8's with: it is done, it threw, or the object has no such function.
enum Answer : int32_t { kYes = 0, kThrew = 1, kNoFunction = 2 };

Outcome Failed(napi_env env, v8::TryCatch* caught) {
  if (caught->HasTerminated() || napi_v8_terminating(env)) {
    napi_v8_fail_terminating(env);
    return kPending;
  }
  if (!caught->HasCaught()) return kNothing;
  napi_v8_set_last_exception(env, caught->Exception(), caught->Message());
  return kPending;
}

}  // namespace

// CeeSafe has this struct too (serdes.cee). Each is asked with the call's own context.
struct EdgeCeeSerdesHooks {
  void (*clone_error)(void* call, napi_value message);
  int32_t (*write_host)(void* call, napi_value object);
  int32_t (*shared_id)(void* call, napi_value buffer, uint32_t* id);
  int32_t (*read_host)(void* call, napi_value* object);
};

namespace {

class Writer final : public v8::ValueSerializer::Delegate {
 public:
  Writer(napi_env env, const EdgeCeeSerdesHooks* hooks)
      : env_(env), hooks_(*hooks), serializer(env->isolate, this) {}

  void ThrowDataCloneError(v8::Local<v8::String> message) override {
    hooks_.clone_error(call, napi_v8_wrap_value(env_, message));
    napi_v8_rethrow_pending_exception(env_);
  }

  v8::Maybe<bool> WriteHostObject(v8::Isolate* isolate, v8::Local<v8::Object> object) override {
    const int32_t answer = hooks_.write_host(call, napi_v8_wrap_value(env_, object));
    if (answer == kYes) return v8::Just(true);
    if (answer == kNoFunction) return v8::ValueSerializer::Delegate::WriteHostObject(isolate, object);
    napi_v8_rethrow_pending_exception(env_);
    return v8::Nothing<bool>();
  }

  v8::Maybe<uint32_t> GetSharedArrayBufferId(v8::Isolate* isolate, v8::Local<v8::SharedArrayBuffer> buffer) override {
    uint32_t id = 0;
    const int32_t answer = hooks_.shared_id(call, napi_v8_wrap_value(env_, buffer), &id);
    if (answer == kYes) return v8::Just(id);
    if (answer == kNoFunction) return v8::ValueSerializer::Delegate::GetSharedArrayBufferId(isolate, buffer);
    napi_v8_rethrow_pending_exception(env_);
    return v8::Nothing<uint32_t>();
  }

 private:
  napi_env env_;
  const EdgeCeeSerdesHooks hooks_;

 public:
  void* call = nullptr;
  v8::ValueSerializer serializer;
};

// What an object has, which goes in the collection that takes the object, as Node's own do: the finalizers of N-API wait
// for the event loop, and what this holds of memory would wait with them.
template <typename Own>
class Collected {
 public:
  Collected(napi_env env, napi_value object, std::unique_ptr<Own> own)
      : own_(std::move(own)), object_(env->isolate, napi_v8_unwrap_value(object).As<v8::Object>()) {
    object_.SetWeak(this, [](const v8::WeakCallbackInfo<Collected>& info) {
      info.GetParameter()->object_.Reset();
      info.GetParameter()->own_.reset();
    }, v8::WeakCallbackType::kParameter);
  }

  Own* operator->() const { return own_.get(); }

 private:
  std::unique_ptr<Own> own_;
  v8::Global<v8::Object> object_;
};

}  // namespace

struct EdgeCeeSerializer {
  Collected<Writer> own;
};

extern "C" EdgeCeeSerializer* EdgeCeeSerializerNew(napi_env env, napi_value object, const EdgeCeeSerdesHooks* hooks) {
  std::unique_ptr<Writer> writer(new (std::nothrow) Writer(env, hooks));
  if (writer == nullptr) return nullptr;
  return new (std::nothrow) EdgeCeeSerializer{{env, object, std::move(writer)}};
}

extern "C" void EdgeCeeSerializerFree(EdgeCeeSerializer* own) { delete own; }
extern "C" void EdgeCeeSerializerHeader(EdgeCeeSerializer* own) { own->own->serializer.WriteHeader(); }

extern "C" int32_t EdgeCeeSerializerValue(napi_env env, EdgeCeeSerializer* own, void* call, napi_value value,
                                          bool* wrote) {
  v8::HandleScope scope(env->isolate);
  v8::TryCatch caught(env->isolate);
  void* const before = std::exchange(own->own->call, call);
  const v8::Maybe<bool> written =
      own->own->serializer.WriteValue(env->isolate->GetCurrentContext(), napi_v8_unwrap_value(value));
  own->own->call = before;
  if (!written.To(wrote)) return Failed(env, &caught);
  return kDone;
}

// The bytes, which are the caller's to free() from now on, and which the serializer begins anew without.
extern "C" uint8_t* EdgeCeeSerializerRelease(EdgeCeeSerializer* own, size_t* size) {
  std::pair<uint8_t*, size_t> bytes = own->own->serializer.Release();
  *size = bytes.second;
  return bytes.first;
}

extern "C" bool EdgeCeeSerializerTransfer(EdgeCeeSerializer* own, uint32_t id, napi_value buffer) {
  v8::Local<v8::Value> value = napi_v8_unwrap_value(buffer);
  if (!value->IsArrayBuffer()) return false;
  own->own->serializer.TransferArrayBuffer(id, value.As<v8::ArrayBuffer>());
  return true;
}

extern "C" void EdgeCeeSerializerUint32(EdgeCeeSerializer* own, uint32_t value) { own->own->serializer.WriteUint32(value); }
extern "C" void EdgeCeeSerializerUint64(EdgeCeeSerializer* own, uint64_t value) { own->own->serializer.WriteUint64(value); }
extern "C" void EdgeCeeSerializerDouble(EdgeCeeSerializer* own, double value) {
  // This engine has a NaN of its own for undefined.
  own->own->serializer.WriteDouble(value != value ? std::numeric_limits<double>::quiet_NaN() : value);
}
extern "C" void EdgeCeeSerializerBytes(EdgeCeeSerializer* own, const void* data, size_t length) {
  own->own->serializer.WriteRawBytes(data, length);
}
extern "C" void EdgeCeeSerializerViews(EdgeCeeSerializer* own, bool as_host_objects) {
  own->own->serializer.SetTreatArrayBufferViewsAsHostObjects(as_host_objects);
}

extern "C" void EdgeCeeMemoryRelease(void* held);

namespace {

class Reader final : public v8::ValueDeserializer::Delegate {
 public:
  // It has the share of the memory that the bytes are in, or a copy of them.
  Reader(napi_env env, const EdgeCeeSerdesHooks* hooks, void* held, std::unique_ptr<uint8_t[]> copy, const uint8_t* data,
         size_t length)
      : env_(env), hooks_(*hooks), held_(held), copy_(std::move(copy)), data(data), deserializer(env->isolate, data, length, this) {}

  ~Reader() override {
    if (held_ != nullptr) EdgeCeeMemoryRelease(held_);
  }

  v8::MaybeLocal<v8::Object> ReadHostObject(v8::Isolate* isolate) override {
    v8::EscapableHandleScope scope(isolate);
    v8::Isolate::AllowJavascriptExecutionScope allowed(isolate);
    napi_value object = nullptr;
    const int32_t answer = hooks_.read_host(call, &object);
    if (answer == kYes) return scope.Escape(napi_v8_unwrap_value(object).As<v8::Object>());
    if (answer == kNoFunction) return v8::ValueDeserializer::Delegate::ReadHostObject(isolate);
    napi_v8_rethrow_pending_exception(env_);
    return {};
  }

 private:
  napi_env env_;
  const EdgeCeeSerdesHooks hooks_;
  void* const held_;
  const std::unique_ptr<uint8_t[]> copy_;

 public:
  void* call = nullptr;
  const uint8_t* const data;
  v8::ValueDeserializer deserializer;
};

}  // namespace

struct EdgeCeeDeserializer {
  Collected<Reader> own;
};

// `held` is EdgeCeeMemoryHold's of the bytes, and the deserializer's from now on when it is made; with none they are copied.
extern "C" EdgeCeeDeserializer* EdgeCeeDeserializerNew(napi_env env, napi_value object, const EdgeCeeSerdesHooks* hooks,
                                                       void* held, const uint8_t* data, size_t length) {
  std::unique_ptr<uint8_t[]> copy;
  if (held == nullptr) {
    copy.reset(new (std::nothrow) uint8_t[length + 1]);
    if (copy == nullptr) return nullptr;
    if (length != 0) memcpy(copy.get(), data, length);
    data = copy.get();
  }
  // No memory for so small a thing ends the process, as in the engine.
  return new EdgeCeeDeserializer{{env, object, std::make_unique<Reader>(env, hooks, held, std::move(copy), data, length)}};
}

extern "C" void EdgeCeeDeserializerFree(EdgeCeeDeserializer* own) { delete own; }

extern "C" int32_t EdgeCeeDeserializerHeader(napi_env env, EdgeCeeDeserializer* own, bool* read) {
  v8::HandleScope scope(env->isolate);
  v8::TryCatch caught(env->isolate);
  if (!own->own->deserializer.ReadHeader(env->isolate->GetCurrentContext()).To(read)) return Failed(env, &caught);
  return kDone;
}

extern "C" int32_t EdgeCeeDeserializerValue(napi_env env, EdgeCeeDeserializer* own, void* call, napi_value* value) {
  v8::EscapableHandleScope scope(env->isolate);
  v8::TryCatch caught(env->isolate);
  void* const before = std::exchange(own->own->call, call);
  v8::Local<v8::Value> read;
  const bool done = own->own->deserializer.ReadValue(env->isolate->GetCurrentContext()).ToLocal(&read);
  own->own->call = before;
  if (!done) return Failed(env, &caught);
  *value = napi_v8_wrap_value(env, scope.Escape(read));
  return kDone;
}

extern "C" bool EdgeCeeDeserializerTransfer(EdgeCeeDeserializer* own, uint32_t id, napi_value buffer) {
  v8::Local<v8::Value> value = napi_v8_unwrap_value(buffer);
  if (value->IsArrayBuffer()) {
    own->own->deserializer.TransferArrayBuffer(id, value.As<v8::ArrayBuffer>());
    return true;
  }
  if (!value->IsSharedArrayBuffer()) return false;
  own->own->deserializer.TransferSharedArrayBuffer(id, value.As<v8::SharedArrayBuffer>());
  return true;
}

extern "C" uint32_t EdgeCeeDeserializerVersion(EdgeCeeDeserializer* own) {
  return own->own->deserializer.GetWireFormatVersion();
}
extern "C" bool EdgeCeeDeserializerUint32(EdgeCeeDeserializer* own, uint32_t* value) {
  return own->own->deserializer.ReadUint32(value);
}
extern "C" bool EdgeCeeDeserializerUint64(EdgeCeeDeserializer* own, uint64_t* value) {
  return own->own->deserializer.ReadUint64(value);
}
extern "C" bool EdgeCeeDeserializerDouble(EdgeCeeDeserializer* own, double* value) {
  return own->own->deserializer.ReadDouble(value);
}
// Where they begin, in what the deserializer was given.
extern "C" bool EdgeCeeDeserializerBytes(EdgeCeeDeserializer* own, size_t length, size_t* at) {
  const void* found = nullptr;
  if (!own->own->deserializer.ReadRawBytes(length, &found)) return false;
  *at = static_cast<size_t>(static_cast<const uint8_t*>(found) - own->own->data);
  return true;
}
