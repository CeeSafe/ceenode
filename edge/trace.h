// Trace events of the C++, which CeeSafe collects (packages/bindings/src/trace.cee): what is asked is one load of a byte
// when nothing is traced.
#ifndef EDGE_CEESAFE_TRACE_H_
#define EDGE_CEESAFE_TRACE_H_

#include <cstddef>
#include <cstdint>

// The categories of Node's own events, in the order of napi_trace_v8.cc's list, and trace.cee's.
enum EdgeCeeTraceCategory : int32_t {
  kEdgeTraceMetadata = 0,
  kEdgeTraceEnvironment = 1,
  kEdgeTraceAsyncHooks = 2,
  kEdgeTraceVmScript = 14,
};

// An argument of an event: a number, or a text of so many bytes that is copied.
struct EdgeCeeTraceArgument {
  const char* name;
  uint64_t value;
  const char* text;
  size_t length;
  uint32_t type;
};

extern "C" bool EdgeCeeTraceOn(int32_t which);
extern "C" uint64_t EdgeCeeTraceAdd(int32_t which, char phase, const char* name, size_t length, uint64_t id, int64_t at,
                                    const EdgeCeeTraceArgument* arguments, size_t count);
extern "C" void EdgeCeeTraceLasted(int32_t which, const char* name, uint64_t event);

// CeeSafe's.
extern "C" void EdgeCeeTraceBegin(void);
extern "C" void EdgeCeeTraceFirst(uint64_t env);
extern "C" const char* EdgeCeeProvider(size_t number);
extern "C" void EdgeCeeTraceTitle(const char* title);
extern "C" void EdgeCeeTraceFinish(void);
extern "C" void EdgeCeeTraceAsync(char step, const char* type, int64_t id, int64_t execution, int64_t trigger);

// An event that lasts as long as this does. The name is a literal.
class EdgeCeeTraceSpan {
 public:
  EdgeCeeTraceSpan(int32_t which, const char* name) : which_(which), name_(name) {
    if (EdgeCeeTraceOn(which)) event_ = EdgeCeeTraceAdd(which, 'X', name, __builtin_strlen(name), 0, 0, nullptr, 0);
  }
  ~EdgeCeeTraceSpan() {
    if (event_ != 0) EdgeCeeTraceLasted(which_, name_, event_);
  }
  EdgeCeeTraceSpan(const EdgeCeeTraceSpan&) = delete;
  EdgeCeeTraceSpan& operator=(const EdgeCeeTraceSpan&) = delete;

 private:
  const int32_t which_;
  const char* const name_;
  uint64_t event_ = 0;
};

#endif  // EDGE_CEESAFE_TRACE_H_
