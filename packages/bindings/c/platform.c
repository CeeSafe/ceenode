/* SPDX-License-Identifier: MIT */
#if defined(__linux__)
#define _GNU_SOURCE
#endif

#include <errno.h>
#include <grp.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <pthread.h>
#else
#include <sys/syscall.h>
#endif

#if defined(__linux__)
#include <linux/capability.h>
#include <sys/auxv.h>

extern int capget(void *header, void *data);

static int has_only(uint32_t capability) {
    uint32_t header[2] = { _LINUX_CAPABILITY_VERSION_3, (uint32_t)getpid() };
    uint32_t data[6] = { 0 };
    if (capget(header, data) != 0) return 0;
    uint32_t index = capability >> 5;
    uint32_t mask = 1u << (capability & 31);
    return data[index * 3 + 1] == mask && data[(1 - index) * 3 + 1] == 0;
}
#endif

int32_t ceenode_sockaddr_family(const void *addr) {
    return (int32_t)((const struct sockaddr *)addr)->sa_family;
}

int32_t ceenode_errno_get(void) {
    return errno;
}

void ceenode_errno_set(int32_t err) {
    errno = err;
}

int32_t ceenode_is_secure(void) {
    if (getuid() != geteuid() || getgid() != getegid()) return 1;
#if defined(__linux__)
    return (getauxval(AT_SECURE) != 0 && !has_only(CAP_NET_BIND_SERVICE)) ? 1 : 0;
#elif defined(__APPLE__)
    return issetugid() != 0 ? 1 : 0;
#else
    return 0;
#endif
}

int32_t ceenode_gettid(void) {
#if defined(__APPLE__)
    uint64_t tid = 0;
    pthread_threadid_np(NULL, &tid);
    return (int32_t)tid;
#elif defined(SYS_gettid)
    return (int32_t)syscall(SYS_gettid);
#else
    return (int32_t)getpid();
#endif
}

int32_t ceenode_setgroups(size_t count, const uint32_t *list) {
    return setgroups((int)count, (const gid_t *)list);
}

int32_t ceenode_initgroups(const char *user, uint32_t group) {
    return initgroups(user, (int)group);
}

void *ceenode_memmove(void *to, const void *from, size_t size) {
    return memmove(to, from, size);
}

uint32_t ceenode_umask(uint32_t mask) {
    return (uint32_t)umask((mode_t)mask);
}

int64_t ceenode_thread_cpu_us(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000000 + (int64_t)ts.tv_nsec / 1000;
}

int32_t ceenode_localtime(int64_t seconds, int32_t out[6]) {
    time_t t = (time_t)seconds;
    struct tm tm_val;
    if (localtime_r(&t, &tm_val) == NULL) return 0;
    out[0] = tm_val.tm_sec;
    out[1] = tm_val.tm_min;
    out[2] = tm_val.tm_hour;
    out[3] = tm_val.tm_mday;
    out[4] = tm_val.tm_mon;
    out[5] = tm_val.tm_year;
    return 1;
}

int32_t ceenode_rlimit(int32_t id, uint64_t limit[2]) {
#if defined(__linux__) && defined(SYS_prlimit64)
    return (int32_t)syscall(SYS_prlimit64, 0, id, NULL, limit);
#else
    struct rlimit rl;
    if (getrlimit(id, &rl) != 0) return -1;
    limit[0] = (uint64_t)rl.rlim_cur;
    limit[1] = (uint64_t)rl.rlim_max;
    return 0;
#endif
}

int32_t ceenode_set_rlimit(int32_t id, const uint64_t limit[2]) {
#if defined(__linux__) && defined(SYS_prlimit64)
    return (int32_t)syscall(SYS_prlimit64, 0, id, limit, NULL);
#else
    struct rlimit rl;
    rl.rlim_cur = (rlim_t)limit[0];
    rl.rlim_max = (rlim_t)limit[1];
    return setrlimit(id, &rl);
#endif
}

int32_t ceenode_format_f64(char *buf, size_t size, double v) {
    return snprintf(buf, size, "%g", v);
}

int32_t ceenode_format_frame(char *buf, size_t size, int32_t i, const void *addr) {
    return snprintf(buf, size, "%2d: %p ", i, addr);
}

int32_t ceenode_format_async_corrupted(char *buf, size_t size, double actual, double expected) {
    return snprintf(buf, size, "Error: async hook stack has become corrupted (actual: %.f, expected: %.f)\n", actual, expected);
}
