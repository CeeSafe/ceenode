// An extension of the V8 provider's, for the runtime's loop: what V8 does on its worker threads. The provider's platform
// counts the tasks that wait for the env's thread, but not the work that has yet to post one, such as the compiling of
// WebAssembly.compile(): with nothing else to do the loop would end, and the program with it, before its promise settles.
// Node's platform counts the tasks that V8 marks as user-blocking, and waits for them where its loop would end
// (WorkerThreadsTaskRunner::BlockingDrain()). So the platform that V8 has is one that counts these and leaves the rest to
// the provider's. Each env waits for what its own thread set going, not for another's as in Node.
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <mutex>
#include <utility>

#include <v8-platform.h>
#include <v8.h>

namespace {

using v8::SourceLocation;
using v8::Task;
using v8::TaskPriority;

// What one env's thread set going.
struct Work {
  std::mutex mutex;
  std::condition_variable done;
  size_t pending = 0;
  uint64_t ended = 0;
  // What had ended when the loop last asked.
  uint64_t seen = 0;
};

// The thread's own, or while it runs a task that of the thread that the task goes back to. V8 may post a task when the
// thread's variables are gone, as the process ends: that is nobody's.
std::shared_ptr<Work>& Current() {
  thread_local bool over = false;
  struct Own {
    std::shared_ptr<Work> work = std::make_shared<Work>();
    ~Own() { over = true; }
  };
  static auto* const nobody = new std::shared_ptr<Work>(std::make_shared<Work>());
  if (over) return *nobody;
  thread_local Own own;
  return own.work;
}

class CountedTask final : public Task {
 public:
  CountedTask(std::unique_ptr<Task> task, bool counts) : task_(std::move(task)), work_(Current()), counts_(counts) {
    if (!counts_) return;
    std::lock_guard<std::mutex> lock(work_->mutex);
    work_->pending += 1;
  }

  // Also when it never ran.
  ~CountedTask() override {
    task_.reset();
    if (!counts_) return;
    std::lock_guard<std::mutex> lock(work_->mutex);
    work_->pending -= 1;
    work_->ended += 1;
    work_->done.notify_all();
  }

  void Run() override {
    std::shared_ptr<Work> before = std::exchange(Current(), work_);
    task_->Run();
    task_.reset();
    Current() = std::move(before);
  }

 private:
  std::unique_ptr<Task> task_;
  std::shared_ptr<Work> work_;
  const bool counts_;
};

class CountingPlatform final : public v8::Platform {
 public:
  explicit CountingPlatform(v8::Platform* inner) : inner_(inner) {}

  v8::PageAllocator* GetPageAllocator() override { return inner_->GetPageAllocator(); }
  v8::ThreadIsolatedAllocator* GetThreadIsolatedAllocator() override { return inner_->GetThreadIsolatedAllocator(); }
  size_t GetZeroSegmentSize() override { return inner_->GetZeroSegmentSize(); }
  void OnCriticalMemoryPressure() override { inner_->OnCriticalMemoryPressure(); }
  int NumberOfWorkerThreads() override { return inner_->NumberOfWorkerThreads(); }
  std::shared_ptr<v8::TaskRunner> GetForegroundTaskRunner(v8::Isolate* isolate, TaskPriority priority) override {
    return inner_->GetForegroundTaskRunner(isolate, priority);
  }
  bool IdleTasksEnabled(v8::Isolate* isolate) override { return inner_->IdleTasksEnabled(isolate); }
  std::unique_ptr<v8::ScopedBoostablePriority> CreateBoostablePriorityScope() override {
    return inner_->CreateBoostablePriorityScope();
  }
  std::unique_ptr<v8::ScopedBlockingCall> CreateBlockingScope(v8::BlockingType type) override {
    return inner_->CreateBlockingScope(type);
  }
  double MonotonicallyIncreasingTime() override { return inner_->MonotonicallyIncreasingTime(); }
  int64_t CurrentClockTimeMilliseconds() override { return inner_->CurrentClockTimeMilliseconds(); }
  double CurrentClockTimeMillis() override { return inner_->CurrentClockTimeMillis(); }
  double CurrentClockTimeMillisecondsHighResolution() override { return inner_->CurrentClockTimeMillisecondsHighResolution(); }
  StackTracePrinter GetStackTracePrinter() override { return inner_->GetStackTracePrinter(); }
  v8::TracingController* GetTracingController() override { return inner_->GetTracingController(); }
  void DumpWithoutCrashing() override { inner_->DumpWithoutCrashing(); }
  v8::HighAllocationThroughputObserver* GetHighAllocationThroughputObserver() override {
    return inner_->GetHighAllocationThroughputObserver();
  }

 protected:
  std::unique_ptr<v8::JobHandle> CreateJobImpl(TaskPriority priority, std::unique_ptr<v8::JobTask> job,
                                               const SourceLocation& location) override {
    return inner_->CreateJob(priority, std::move(job), location);
  }
  void PostTaskOnWorkerThreadImpl(TaskPriority priority, std::unique_ptr<Task> task, const SourceLocation& location) override {
    inner_->PostTaskOnWorkerThread(priority, std::make_unique<CountedTask>(std::move(task), priority == TaskPriority::kUserBlocking),
                                   location);
  }
  void PostDelayedTaskOnWorkerThreadImpl(TaskPriority priority, std::unique_ptr<Task> task, double delay_in_seconds,
                                         const SourceLocation& location) override {
    inner_->PostDelayedTaskOnWorkerThread(priority, std::move(task), delay_in_seconds, location);
  }

 private:
  v8::Platform* const inner_;
};

}  // namespace

// The linker leads the provider's call of v8::V8::InitializePlatform() here (--wrap in the patch's CMakeLists.txt). The
// provider keeps its platform for the process, and so is this one kept.
#if defined(__APPLE__)
extern "C" v8::Platform* EdgeCeeWrapPlatform(v8::Platform* platform) {
  return new CountingPlatform(platform);
}
#else
extern "C" void __real__ZN2v82V818InitializePlatformEPNS_8PlatformE(v8::Platform* platform);
extern "C" void __wrap__ZN2v82V818InitializePlatformEPNS_8PlatformE(v8::Platform* platform) {
  __real__ZN2v82V818InitializePlatformEPNS_8PlatformE(new CountingPlatform(platform));
}
#endif

// For the loop when it has nothing left to do: whether it is to look again, as some of this thread's work ended since it
// last asked, or is not over yet. It waits a little for that, not to its end: V8 may want something of this thread first.
extern "C" bool EdgeCeeWorkGoesOn() {
  Work& own = *Current();
  std::unique_lock<std::mutex> lock(own.mutex);
  if (own.pending == 0 && own.ended == own.seen) return false;
  own.done.wait_for(lock, std::chrono::milliseconds(5), [&own] { return own.pending == 0; });
  own.seen = own.ended;
  return true;
}
