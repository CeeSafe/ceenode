// An extension of the V8 provider's, for CeeSafe's report: the frames of the JavaScript that runs, and what V8 says of its
// heap, as Node's node_report.cc asks for them. A report may be made because the heap is full, so that nothing here makes
// anything in it that Node's does not; and the names of native code, from the dynamic linker.
#include "node_api.h"

#include <cxxabi.h>
#include <dlfcn.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#else
#include <link.h>
#endif

#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>

#include <v8.h>

#include "internal/napi_v8_agent.h"
#include "internal/napi_v8_env.h"

namespace {

using Said = bool (*)(void* to, const char* text, size_t length);

constexpr int kFrames = 10;

// Asking for the frames can be a fatal error itself, which asks again.
std::atomic<bool> asking{false};

v8::MaybeLocal<v8::StackTrace> Frames(v8::Isolate* isolate) {
  if (isolate == nullptr || !isolate->InContext() || asking.exchange(true)) return {};
  v8::EscapableHandleScope scope(isolate);
  v8::Local<v8::StackTrace> stack = v8::StackTrace::CurrentStackTrace(
      isolate, kFrames,
      static_cast<v8::StackTrace::StackTraceOptions>(v8::StackTrace::kDetailed |
                                                     v8::StackTrace::kExposeFramesAcrossSecurityOrigins));
  asking.store(false);
  return scope.Escape(stack);
}

std::string Text(v8::Isolate* isolate, v8::Local<v8::String> string) {
  v8::String::Utf8Value text(isolate, string);
  return *text != nullptr ? std::string(*text, text.length()) : std::string();
}

}  // namespace

// The env of the engine that this thread is in; null for none.
extern "C" napi_env EdgeCeeCurrentEnv() {
  v8::Isolate* isolate = v8::Isolate::TryGetCurrent();
  const napi_agent__* agent = isolate != nullptr ? napi_agent__::From(isolate) : nullptr;
  return agent != nullptr ? agent->principal_env : nullptr;
}

extern "C" bool EdgeCeeInContext(napi_env env) { return env->isolate->InContext(); }

// The frames as lines of a report; the answer is how many there are.
extern "C" int32_t EdgeCeeFrames(napi_env env, void* to, void (*each)(void* to, const char* text, size_t length)) {
  v8::Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  v8::Local<v8::StackTrace> stack;
  if (!Frames(isolate).ToLocal(&stack)) return 0;
  for (int i = 0; i < stack->GetFrameCount(); ++i) {
    v8::Local<v8::StackFrame> frame = stack->GetFrame(isolate, i);
    const std::string line = "at " + Text(isolate, frame->GetFunctionName()) + " (" + Text(isolate, frame->GetScriptName()) +
                             ":" + std::to_string(frame->GetLineNumber()) + ":" + std::to_string(frame->GetColumn()) + ")";
    each(to, line.data(), line.size());
  }
  return stack->GetFrameCount();
}

// The frames on the standard error, as Node's DumpJavaScriptBacktrace.
extern "C" void EdgeCeeSayFrames() {
  v8::Isolate* isolate = v8::Isolate::TryGetCurrent();
  if (isolate == nullptr) return;
  v8::HandleScope scope(isolate);
  v8::Local<v8::StackTrace> stack;
  if (!Frames(isolate).ToLocal(&stack) || stack->GetFrameCount() == 0) return;
  std::string all = "\n----- JavaScript stack trace -----\n\n";
  for (int i = 0; i < stack->GetFrameCount(); ++i) {
    v8::Local<v8::StackFrame> frame = stack->GetFrame(isolate, i);
    const std::string function = Text(isolate, frame->GetFunctionName());
    const std::string script = Text(isolate, frame->GetScriptName());
    const std::string place = std::to_string(frame->GetLineNumber()) + ":" + std::to_string(frame->GetColumn());
    all += std::to_string(i + 1) + ": ";
    if (frame->IsEval()) {
      all += frame->GetScriptId() == v8::Message::kNoScriptIdInfo ? "[eval]:" + place : "[eval] (" + script + ":" + place + ")";
      all += "\n";
      break;
    }
    all += function.empty() ? script + ":" + place : function + " (" + script + ":" + place + ")";
    all += "\n";
  }
  all += "\n\n";
  std::fwrite(all.data(), 1, all.size(), stderr);
  std::fflush(stderr);
}

extern "C" void EdgeCeeHeap(napi_env env, uint64_t* numbers) {
  v8::HeapStatistics heap;
  env->isolate->GetHeapStatistics(&heap);
  const uint64_t all[] = {heap.total_heap_size(),          heap.total_heap_size_executable(),
                          heap.total_physical_size(),      heap.total_available_size(),
                          heap.total_global_handles_size(), heap.used_global_handles_size(),
                          heap.used_heap_size(),           heap.heap_size_limit(),
                          heap.malloced_memory(),          heap.external_memory(),
                          heap.peak_malloced_memory(),     heap.number_of_native_contexts(),
                          heap.number_of_detached_contexts(), heap.does_zap_garbage()};
  for (const uint64_t number : all) *numbers++ = number;
}

// One space of the heap; null when there is none of that number. The name lives as long as V8.
extern "C" const char* EdgeCeeHeapSpace(napi_env env, size_t index, uint64_t* numbers) {
  if (index >= env->isolate->NumberOfHeapSpaces()) return nullptr;
  v8::HeapSpaceStatistics space;
  if (!env->isolate->GetHeapSpaceStatistics(&space, index)) return nullptr;
  numbers[0] = space.space_size();
  numbers[1] = space.physical_space_size();
  numbers[2] = space.space_used_size();
  numbers[3] = space.space_available_size();
  return space.space_name();
}

// Symbol(text), which no conversion to a string gives.
extern "C" void EdgeCeeSymbolText(napi_env env, napi_value value, void* to, Said said) {
  v8::Isolate* isolate = env->isolate;
  v8::HandleScope scope(isolate);
  v8::Local<v8::Value> symbol = napi_v8_unwrap_value(value);
  v8::Local<v8::Value> description = symbol.As<v8::Symbol>()->Description(isolate);
  const std::string text =
      "Symbol(" + (description->IsString() ? Text(isolate, description.As<v8::String>()) : std::string()) + ")";
  (void)said(to, text.data(), text.size());
}

// What native code is at an address, and in which file; nothing when nothing is known.
extern "C" void EdgeCeeSymbol(const void* address, void* to, Said said) {
  Dl_info info;
  if (dladdr(address, &info) == 0) return;
  std::string text;
  if (info.dli_sname != nullptr) {
    char* plain = abi::__cxa_demangle(info.dli_sname, nullptr, nullptr, nullptr);
    text = plain != nullptr ? plain : info.dli_sname;
    std::free(plain);
  }
  if (info.dli_fname != nullptr) text += " [" + std::string(info.dli_fname) + "]";
  (void)said(to, text.data(), text.size());
}

extern "C" void EdgeCeeLibraries(void* to, void (*each)(void* to, const char* name, const char* none)) {
#if defined(__APPLE__)
  const uint32_t count = _dyld_image_count();
  for (uint32_t i = 0; i < count; ++i) {
    const char* name = _dyld_get_image_name(i);
    if (name != nullptr && *name != '\0') each(to, name, "");
  }
#else
  struct Taker {
    void* to;
    void (*each)(void* to, const char* name, const char* none);
  } taker{to, each};
  dl_iterate_phdr(
      [](dl_phdr_info* info, size_t, void* data) {
        const Taker* taker = static_cast<Taker*>(data);
        if (*info->dlpi_name != '\0') taker->each(taker->to, info->dlpi_name, "");
        return 0;
      },
      &taker);
#endif
}
