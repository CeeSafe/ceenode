/* SPDX-License-Identifier: MIT */
#if defined(__linux__)
#define _GNU_SOURCE
#endif

#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <sys/stat.h>
#include <unistd.h>
#include "uv.h"

struct ceenode_const {
    const char *name;
    int64_t value;
};

static const struct ceenode_const dlopen_table[] = {
#ifdef RTLD_LAZY
    { "RTLD_LAZY", RTLD_LAZY },
#endif
#ifdef RTLD_NOW
    { "RTLD_NOW", RTLD_NOW },
#endif
#ifdef RTLD_GLOBAL
    { "RTLD_GLOBAL", RTLD_GLOBAL },
#endif
#ifdef RTLD_LOCAL
    { "RTLD_LOCAL", RTLD_LOCAL },
#endif
#ifdef RTLD_DEEPBIND
    { "RTLD_DEEPBIND", RTLD_DEEPBIND },
#endif
};

static const struct ceenode_const errno_table[] = {
#ifdef E2BIG
    { "E2BIG", E2BIG },
#endif
#ifdef EACCES
    { "EACCES", EACCES },
#endif
#ifdef EADDRINUSE
    { "EADDRINUSE", EADDRINUSE },
#endif
#ifdef EADDRNOTAVAIL
    { "EADDRNOTAVAIL", EADDRNOTAVAIL },
#endif
#ifdef EAFNOSUPPORT
    { "EAFNOSUPPORT", EAFNOSUPPORT },
#endif
#ifdef EAGAIN
    { "EAGAIN", EAGAIN },
#endif
#ifdef EALREADY
    { "EALREADY", EALREADY },
#endif
#ifdef EBADF
    { "EBADF", EBADF },
#endif
#ifdef EBADMSG
    { "EBADMSG", EBADMSG },
#endif
#ifdef EBUSY
    { "EBUSY", EBUSY },
#endif
#ifdef ECANCELED
    { "ECANCELED", ECANCELED },
#endif
#ifdef ECHILD
    { "ECHILD", ECHILD },
#endif
#ifdef ECONNABORTED
    { "ECONNABORTED", ECONNABORTED },
#endif
#ifdef ECONNREFUSED
    { "ECONNREFUSED", ECONNREFUSED },
#endif
#ifdef ECONNRESET
    { "ECONNRESET", ECONNRESET },
#endif
#ifdef EDEADLK
    { "EDEADLK", EDEADLK },
#endif
#ifdef EDESTADDRREQ
    { "EDESTADDRREQ", EDESTADDRREQ },
#endif
#ifdef EDOM
    { "EDOM", EDOM },
#endif
#ifdef EDQUOT
    { "EDQUOT", EDQUOT },
#endif
#ifdef EEXIST
    { "EEXIST", EEXIST },
#endif
#ifdef EFAULT
    { "EFAULT", EFAULT },
#endif
#ifdef EFBIG
    { "EFBIG", EFBIG },
#endif
#ifdef EHOSTUNREACH
    { "EHOSTUNREACH", EHOSTUNREACH },
#endif
#ifdef EIDRM
    { "EIDRM", EIDRM },
#endif
#ifdef EILSEQ
    { "EILSEQ", EILSEQ },
#endif
#ifdef EINPROGRESS
    { "EINPROGRESS", EINPROGRESS },
#endif
#ifdef EINTR
    { "EINTR", EINTR },
#endif
#ifdef EINVAL
    { "EINVAL", EINVAL },
#endif
#ifdef EIO
    { "EIO", EIO },
#endif
#ifdef EISCONN
    { "EISCONN", EISCONN },
#endif
#ifdef EISDIR
    { "EISDIR", EISDIR },
#endif
#ifdef ELOOP
    { "ELOOP", ELOOP },
#endif
#ifdef EMFILE
    { "EMFILE", EMFILE },
#endif
#ifdef EMLINK
    { "EMLINK", EMLINK },
#endif
#ifdef EMSGSIZE
    { "EMSGSIZE", EMSGSIZE },
#endif
#ifdef EMULTIHOP
    { "EMULTIHOP", EMULTIHOP },
#endif
#ifdef ENAMETOOLONG
    { "ENAMETOOLONG", ENAMETOOLONG },
#endif
#ifdef ENETDOWN
    { "ENETDOWN", ENETDOWN },
#endif
#ifdef ENETRESET
    { "ENETRESET", ENETRESET },
#endif
#ifdef ENETUNREACH
    { "ENETUNREACH", ENETUNREACH },
#endif
#ifdef ENFILE
    { "ENFILE", ENFILE },
#endif
#ifdef ENOBUFS
    { "ENOBUFS", ENOBUFS },
#endif
#ifdef ENODATA
    { "ENODATA", ENODATA },
#endif
#ifdef ENODEV
    { "ENODEV", ENODEV },
#endif
#ifdef ENOENT
    { "ENOENT", ENOENT },
#endif
#ifdef ENOEXEC
    { "ENOEXEC", ENOEXEC },
#endif
#ifdef ENOLCK
    { "ENOLCK", ENOLCK },
#endif
#ifdef ENOLINK
    { "ENOLINK", ENOLINK },
#endif
#ifdef ENOMEM
    { "ENOMEM", ENOMEM },
#endif
#ifdef ENOMSG
    { "ENOMSG", ENOMSG },
#endif
#ifdef ENOPROTOOPT
    { "ENOPROTOOPT", ENOPROTOOPT },
#endif
#ifdef ENOSPC
    { "ENOSPC", ENOSPC },
#endif
#ifdef ENOSR
    { "ENOSR", ENOSR },
#endif
#ifdef ENOSTR
    { "ENOSTR", ENOSTR },
#endif
#ifdef ENOSYS
    { "ENOSYS", ENOSYS },
#endif
#ifdef ENOTCONN
    { "ENOTCONN", ENOTCONN },
#endif
#ifdef ENOTDIR
    { "ENOTDIR", ENOTDIR },
#endif
#ifdef ENOTEMPTY
    { "ENOTEMPTY", ENOTEMPTY },
#endif
#ifdef ENOTSOCK
    { "ENOTSOCK", ENOTSOCK },
#endif
#ifdef ENOTSUP
    { "ENOTSUP", ENOTSUP },
#endif
#ifdef ENOTTY
    { "ENOTTY", ENOTTY },
#endif
#ifdef ENXIO
    { "ENXIO", ENXIO },
#endif
#ifdef EOPNOTSUPP
    { "EOPNOTSUPP", EOPNOTSUPP },
#endif
#ifdef EOVERFLOW
    { "EOVERFLOW", EOVERFLOW },
#endif
#ifdef EPERM
    { "EPERM", EPERM },
#endif
#ifdef EPIPE
    { "EPIPE", EPIPE },
#endif
#ifdef EPROTO
    { "EPROTO", EPROTO },
#endif
#ifdef EPROTONOSUPPORT
    { "EPROTONOSUPPORT", EPROTONOSUPPORT },
#endif
#ifdef EPROTOTYPE
    { "EPROTOTYPE", EPROTOTYPE },
#endif
#ifdef ERANGE
    { "ERANGE", ERANGE },
#endif
#ifdef EROFS
    { "EROFS", EROFS },
#endif
#ifdef ESPIPE
    { "ESPIPE", ESPIPE },
#endif
#ifdef ESRCH
    { "ESRCH", ESRCH },
#endif
#ifdef ESTALE
    { "ESTALE", ESTALE },
#endif
#ifdef ETIME
    { "ETIME", ETIME },
#endif
#ifdef ETIMEDOUT
    { "ETIMEDOUT", ETIMEDOUT },
#endif
#ifdef ETXTBSY
    { "ETXTBSY", ETXTBSY },
#endif
#ifdef EWOULDBLOCK
    { "EWOULDBLOCK", EWOULDBLOCK },
#endif
#ifdef EXDEV
    { "EXDEV", EXDEV },
#endif
};

static const struct ceenode_const signal_table[] = {
#ifdef SIGHUP
    { "SIGHUP", SIGHUP },
#endif
#ifdef SIGINT
    { "SIGINT", SIGINT },
#endif
#ifdef SIGQUIT
    { "SIGQUIT", SIGQUIT },
#endif
#ifdef SIGILL
    { "SIGILL", SIGILL },
#endif
#ifdef SIGTRAP
    { "SIGTRAP", SIGTRAP },
#endif
#ifdef SIGABRT
    { "SIGABRT", SIGABRT },
#endif
#ifdef SIGIOT
    { "SIGIOT", SIGIOT },
#endif
#ifdef SIGBUS
    { "SIGBUS", SIGBUS },
#endif
#ifdef SIGFPE
    { "SIGFPE", SIGFPE },
#endif
#ifdef SIGKILL
    { "SIGKILL", SIGKILL },
#endif
#ifdef SIGUSR1
    { "SIGUSR1", SIGUSR1 },
#endif
#ifdef SIGSEGV
    { "SIGSEGV", SIGSEGV },
#endif
#ifdef SIGUSR2
    { "SIGUSR2", SIGUSR2 },
#endif
#ifdef SIGPIPE
    { "SIGPIPE", SIGPIPE },
#endif
#ifdef SIGALRM
    { "SIGALRM", SIGALRM },
#endif
#ifdef SIGTERM
    { "SIGTERM", SIGTERM },
#endif
#ifdef SIGCHLD
    { "SIGCHLD", SIGCHLD },
#endif
#ifdef SIGSTKFLT
    { "SIGSTKFLT", SIGSTKFLT },
#endif
#ifdef SIGCONT
    { "SIGCONT", SIGCONT },
#endif
#ifdef SIGSTOP
    { "SIGSTOP", SIGSTOP },
#endif
#ifdef SIGTSTP
    { "SIGTSTP", SIGTSTP },
#endif
#ifdef SIGTTIN
    { "SIGTTIN", SIGTTIN },
#endif
#ifdef SIGTTOU
    { "SIGTTOU", SIGTTOU },
#endif
#ifdef SIGURG
    { "SIGURG", SIGURG },
#endif
#ifdef SIGXCPU
    { "SIGXCPU", SIGXCPU },
#endif
#ifdef SIGXFSZ
    { "SIGXFSZ", SIGXFSZ },
#endif
#ifdef SIGVTALRM
    { "SIGVTALRM", SIGVTALRM },
#endif
#ifdef SIGPROF
    { "SIGPROF", SIGPROF },
#endif
#ifdef SIGWINCH
    { "SIGWINCH", SIGWINCH },
#endif
#ifdef SIGIO
    { "SIGIO", SIGIO },
#endif
#ifdef SIGPOLL
    { "SIGPOLL", SIGPOLL },
#endif
#ifdef SIGPWR
    { "SIGPWR", SIGPWR },
#endif
#ifdef SIGSYS
    { "SIGSYS", SIGSYS },
#endif
};

static const struct ceenode_const fs_table[] = {
    { "UV_FS_SYMLINK_DIR", UV_FS_SYMLINK_DIR },
    { "UV_FS_SYMLINK_JUNCTION", UV_FS_SYMLINK_JUNCTION },
    { "O_RDONLY", O_RDONLY },
    { "O_WRONLY", O_WRONLY },
    { "O_RDWR", O_RDWR },
    { "UV_DIRENT_UNKNOWN", UV_DIRENT_UNKNOWN },
    { "UV_DIRENT_FILE", UV_DIRENT_FILE },
    { "UV_DIRENT_DIR", UV_DIRENT_DIR },
    { "UV_DIRENT_LINK", UV_DIRENT_LINK },
    { "UV_DIRENT_FIFO", UV_DIRENT_FIFO },
    { "UV_DIRENT_SOCKET", UV_DIRENT_SOCKET },
    { "UV_DIRENT_CHAR", UV_DIRENT_CHAR },
    { "UV_DIRENT_BLOCK", UV_DIRENT_BLOCK },
    { "S_IFMT", S_IFMT },
    { "S_IFREG", S_IFREG },
    { "S_IFDIR", S_IFDIR },
    { "S_IFCHR", S_IFCHR },
    { "S_IFBLK", S_IFBLK },
    { "S_IFIFO", S_IFIFO },
    { "S_IFLNK", S_IFLNK },
    { "S_IFSOCK", S_IFSOCK },
    { "O_CREAT", O_CREAT },
    { "O_EXCL", O_EXCL },
    { "UV_FS_O_FILEMAP", UV_FS_O_FILEMAP },
    { "O_NOCTTY", O_NOCTTY },
    { "O_TRUNC", O_TRUNC },
    { "O_APPEND", O_APPEND },
    { "O_DIRECTORY", O_DIRECTORY },
#ifdef O_NOATIME
    { "O_NOATIME", O_NOATIME },
#endif
    { "O_NOFOLLOW", O_NOFOLLOW },
    { "O_SYNC", O_SYNC },
#ifdef O_DSYNC
    { "O_DSYNC", O_DSYNC },
#endif
#ifdef O_DIRECT
    { "O_DIRECT", O_DIRECT },
#endif
    { "O_NONBLOCK", O_NONBLOCK },
#ifdef O_SYMLINK
    { "O_SYMLINK", O_SYMLINK },
#endif
    { "S_IRWXU", S_IRWXU },
    { "S_IRUSR", S_IRUSR },
    { "S_IWUSR", S_IWUSR },
    { "S_IXUSR", S_IXUSR },
    { "S_IRWXG", S_IRWXG },
    { "S_IRGRP", S_IRGRP },
    { "S_IWGRP", S_IWGRP },
    { "S_IXGRP", S_IXGRP },
    { "S_IRWXO", S_IRWXO },
    { "S_IROTH", S_IROTH },
    { "S_IWOTH", S_IWOTH },
    { "S_IXOTH", S_IXOTH },
    { "F_OK", F_OK },
    { "R_OK", R_OK },
    { "W_OK", W_OK },
    { "X_OK", X_OK },
    { "UV_FS_COPYFILE_EXCL", UV_FS_COPYFILE_EXCL },
    { "COPYFILE_EXCL", UV_FS_COPYFILE_EXCL },
    { "UV_FS_COPYFILE_FICLONE", UV_FS_COPYFILE_FICLONE },
    { "COPYFILE_FICLONE", UV_FS_COPYFILE_FICLONE },
    { "UV_FS_COPYFILE_FICLONE_FORCE", UV_FS_COPYFILE_FICLONE_FORCE },
    { "COPYFILE_FICLONE_FORCE", UV_FS_COPYFILE_FICLONE_FORCE },
};

int32_t ceenode_dlopen_count(void) { return (int32_t)(sizeof(dlopen_table) / sizeof(dlopen_table[0])); }
const char *ceenode_dlopen_name(int32_t i) { return dlopen_table[i].name; }
int64_t ceenode_dlopen_value(int32_t i) { return dlopen_table[i].value; }

int32_t ceenode_errno_count(void) { return (int32_t)(sizeof(errno_table) / sizeof(errno_table[0])); }
const char *ceenode_errno_name_at(int32_t i) { return errno_table[i].name; }
int64_t ceenode_errno_value(int32_t i) { return errno_table[i].value; }

int32_t ceenode_signal_count(void) { return (int32_t)(sizeof(signal_table) / sizeof(signal_table[0])); }
const char *ceenode_signal_name_at(int32_t i) { return signal_table[i].name; }
int64_t ceenode_signal_value(int32_t i) { return signal_table[i].value; }

int32_t ceenode_fs_count(void) { return (int32_t)(sizeof(fs_table) / sizeof(fs_table[0])); }
const char *ceenode_fs_name(int32_t i) { return fs_table[i].name; }
int64_t ceenode_fs_value(int32_t i) { return fs_table[i].value; }

const char *ceenode_errno_name(int32_t err) {
    for (int32_t i = 0; i < ceenode_errno_count(); i++) {
        if (errno_table[i].value == err) return errno_table[i].name;
    }
    return "";
}

const char *ceenode_signal_name(int32_t sig) {
    for (int32_t i = 0; i < ceenode_signal_count(); i++) {
        if (signal_table[i].value == sig) return signal_table[i].name;
    }
    return "";
}

int64_t ceenode_O_RDONLY(void) { return O_RDONLY; }
int64_t ceenode_O_WRONLY(void) { return O_WRONLY; }
int64_t ceenode_O_APPEND(void) { return O_APPEND; }
int64_t ceenode_O_CREAT(void) { return O_CREAT; }
int64_t ceenode_O_TRUNC(void) { return O_TRUNC; }
int64_t ceenode_O_DIRECTORY(void) { return O_DIRECTORY; }
int64_t ceenode_O_NOFOLLOW(void) { return O_NOFOLLOW; }
int64_t ceenode_O_CLOEXEC(void) { return O_CLOEXEC; }
size_t ceenode_dirent_name_at(void) { return offsetof(struct dirent, d_name); }
int64_t ceenode_S_IFMT(void) { return S_IFMT; }
int64_t ceenode_S_IFREG(void) { return S_IFREG; }
int64_t ceenode_S_IFDIR(void) { return S_IFDIR; }
int64_t ceenode_S_IFLNK(void) { return S_IFLNK; }
int64_t ceenode_S_IFSOCK(void) { return S_IFSOCK; }
int64_t ceenode_S_IFIFO(void) { return S_IFIFO; }
int32_t ceenode_ENOENT(void) { return ENOENT; }
int32_t ceenode_ENOTDIR(void) { return ENOTDIR; }
int32_t ceenode_EINVAL(void) { return EINVAL; }
int32_t ceenode_EEXIST(void) { return EEXIST; }
int32_t ceenode_EISDIR(void) { return EISDIR; }
int32_t ceenode_EBUSY(void) { return EBUSY; }
int32_t ceenode_EMFILE(void) { return EMFILE; }
int32_t ceenode_ENFILE(void) { return ENFILE; }
int32_t ceenode_ENOTEMPTY(void) { return ENOTEMPTY; }
int32_t ceenode_EPERM(void) { return EPERM; }
int32_t ceenode_EACCES(void) { return EACCES; }
int32_t ceenode_ELOOP(void) { return ELOOP; }
int32_t ceenode_ENOTSUP(void) { return ENOTSUP; }
int32_t ceenode_AT_REMOVEDIR(void) { return AT_REMOVEDIR; }
int32_t ceenode_SIGSEGV(void) { return SIGSEGV; }
int32_t ceenode_SIGUSR1(void) { return SIGUSR1; }
int32_t ceenode_SIGKILL(void) { return SIGKILL; }
int32_t ceenode_SIGTERM(void) { return SIGTERM; }

static const int32_t uv_errno_table[] = {
#define XX(name, msg) UV_##name,
    UV_ERRNO_MAP(XX)
#undef XX
};

int32_t ceenode_uv_errno_count(void) { return (int32_t)(sizeof(uv_errno_table) / sizeof(uv_errno_table[0])); }
int32_t ceenode_uv_errno_at(int32_t i) { return uv_errno_table[i]; }

int32_t ceenode_UV_EACCES(void) { return UV_EACCES; }
int32_t ceenode_UV_EAGAIN(void) { return UV_EAGAIN; }
int32_t ceenode_UV_EAI_NODATA(void) { return UV_EAI_NODATA; }
int32_t ceenode_UV_EALREADY(void) { return UV_EALREADY; }
int32_t ceenode_UV_EBADF(void) { return UV_EBADF; }
int32_t ceenode_UV_ECANCELED(void) { return UV_ECANCELED; }
int32_t ceenode_UV_EEXIST(void) { return UV_EEXIST; }
int32_t ceenode_UV_EINVAL(void) { return UV_EINVAL; }
int32_t ceenode_UV_ENOBUFS(void) { return UV_ENOBUFS; }
int32_t ceenode_UV_ENOENT(void) { return UV_ENOENT; }
int32_t ceenode_UV_ENOMEM(void) { return UV_ENOMEM; }
int32_t ceenode_UV_ENOSPC(void) { return UV_ENOSPC; }
int32_t ceenode_UV_ENOSYS(void) { return UV_ENOSYS; }
int32_t ceenode_UV_ENOTCONN(void) { return UV_ENOTCONN; }
int32_t ceenode_UV_ENOTDIR(void) { return UV_ENOTDIR; }
int32_t ceenode_UV_EOF(void) { return UV_EOF; }
int32_t ceenode_UV_EPERM(void) { return UV_EPERM; }
int32_t ceenode_UV_EPIPE(void) { return UV_EPIPE; }
int32_t ceenode_UV_EPROTO(void) { return UV_EPROTO; }
int32_t ceenode_UV_ESRCH(void) { return UV_ESRCH; }
int32_t ceenode_UV_ETIMEDOUT(void) { return UV_ETIMEDOUT; }
int32_t ceenode_UV_UNKNOWN(void) { return UV_UNKNOWN; }

int32_t ceenode_uv_thread_getpriority(uint64_t tid, int32_t *priority) {
    return uv_thread_getpriority((uv_thread_t)(uintptr_t)tid, priority);
}

int32_t ceenode_uv_thread_setpriority(uint64_t tid, int32_t priority) {
    return uv_thread_setpriority((uv_thread_t)(uintptr_t)tid, priority);
}

int32_t ceenode_uv_thread_create(unsigned long *tid, void (*entry)(void *), void *arg) {
    uv_thread_t t;
    int32_t rc = uv_thread_create(&t, entry, arg);
    *tid = (unsigned long)(uintptr_t)t;
    return rc;
}

int32_t ceenode_uv_thread_create_ex(unsigned long *tid, const uv_thread_options_t *params, void (*entry)(void *), void *arg) {
    uv_thread_t t;
    int32_t rc = uv_thread_create_ex(&t, params, entry, arg);
    *tid = (unsigned long)(uintptr_t)t;
    return rc;
}

int32_t ceenode_uv_thread_join(unsigned long *tid) {
    uv_thread_t t = (uv_thread_t)(uintptr_t)(*tid);
    return uv_thread_join(&t);
}
