// builds: asyncify
// syscall(2) as programs call it: SYS_futex in full, the numbers the host answers itself, and /proc/self/maps.
#define _GNU_SOURCE
#include <errno.h>
static const char *errname(int e) {
  switch (e) {
    case 0: return "0";
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case ESRCH: return "ESRCH";
    case EINTR: return "EINTR";
    case EIO: return "EIO";
    case EBADF: return "EBADF";
    case ECHILD: return "ECHILD";
    case EAGAIN: return "EAGAIN";
    case EACCES: return "EACCES";
    case EFAULT: return "EFAULT";
    case EINVAL: return "EINVAL";
    case EMFILE: return "EMFILE";
    case ENOTTY: return "ENOTTY";
    case EFBIG: return "EFBIG";
    case ENOSYS: return "ENOSYS";
    case ETIMEDOUT: return "ETIMEDOUT";
    case EDEADLK: return "EDEADLK";
    case EEXIST: return "EEXIST";
    default: return "other";
  }
}
#include <limits.h>
#include <linux/futex.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#if defined(__orivon__) || defined(__wasi__)
#include <wasi/api.h>
#endif

#define SHOW(what, call) do { errno = 0; long r = (call); printf("%s: %ld %s\n", what, r, errname(r < 0 ? errno : 0)); } while (0)
#define FUTEX(word, op, value, time, other, third) syscall(SYS_futex, word, op, value, time, other, third)

static int word, other, lock, returned;

static long ms_since(const struct timespec *start) {
  struct timespec now;
  clock_gettime(CLOCK_MONOTONIC, &now);
  return (now.tv_sec - start->tv_sec) * 1000 + (now.tv_nsec - start->tv_nsec) / 1000000;
}

// Until the thread or the program a /proc stat file is of sleeps: a wake counts those asleep, and how long one takes
// to get there is the computer's affair. Seen many times over: the host says so a moment before it is, and on a busy
// computer that moment lasts until the sleeper gets a processor, which it has had once this program had as many turns.
static void asleep(const char *stat) {
  for (int seen = 0; seen < 20;) {
    char line[512] = "";
    FILE *file = fopen(stat, "r");
    if (!file) { perror(stat); _exit(1); }
    char *read_line = fgets(line, sizeof line, file);
    fclose(file);
    char *name_end = read_line ? strrchr(line, ')') : 0;
    seen = name_end && name_end[2] == 'S' ? seen + 1 : 0;
    usleep(1000);
  }
}

static void thread_asleep(const int *tid) {
  char path[64];
  int seen;
  while (!(seen = __atomic_load_n(tid, __ATOMIC_SEQ_CST))) usleep(1000);
  snprintf(path, sizeof path, "/proc/self/task/%d/stat", seen);
  asleep(path);
}

// What the next sleeper says it is.
static int tids[3], named;

static void name_myself(void) {
  __atomic_store_n(&tids[__atomic_fetch_add(&named, 1, __ATOMIC_SEQ_CST)], (int)syscall(SYS_gettid), __ATOMIC_SEQ_CST);
}

static void *sleeper(void *bits) {
  name_myself();
  while (__atomic_load_n(&word, __ATOMIC_SEQ_CST) == 0) {
    if (bits) FUTEX(&word, FUTEX_WAIT_BITSET_PRIVATE, 0, 0, 0, (unsigned)(long)bits);
    else FUTEX(&word, FUTEX_WAIT_PRIVATE, 0, 0, 0, 0);
  }
  __atomic_add_fetch(&returned, 1, __ATOMIC_SEQ_CST);
  return 0;
}

static void sleepers(pthread_t *threads, int count, long bits) {
  word = 0;
  returned = 0;
  named = 0;
  memset(tids, 0, sizeof tids);
  for (int i = 0; i < count; i++) pthread_create(&threads[i], 0, sleeper, (void *)bits);
  for (int i = 0; i < count; i++) thread_asleep(&tids[i]);
}

static void finish(pthread_t *threads, int count) {
  for (int i = 0; i < count; i++) pthread_join(threads[i], 0);
}

static void limits(void) {
  struct timespec brief = { 0, 30000000 }, bad = { 0, 1000000000 }, negative = { -1, 0 }, start, at;
  SHOW("wrong value", FUTEX(&word, FUTEX_WAIT_PRIVATE, 5, 0, 0, 0));
  SHOW("wrong value, shared", FUTEX(&word, FUTEX_WAIT, 5, 0, 0, 0));
  clock_gettime(CLOCK_MONOTONIC, &start);
  SHOW("relative timeout", FUTEX(&word, FUTEX_WAIT_PRIVATE, 0, &brief, 0, 0));
  printf("waited that long: %d\n", ms_since(&start) >= 29);
  SHOW("bad nanoseconds", FUTEX(&word, FUTEX_WAIT_PRIVATE, 0, &bad, 0, 0));
  SHOW("negative seconds", FUTEX(&word, FUTEX_WAIT_PRIVATE, 0, &negative, 0, 0));
  int clocks[2] = { CLOCK_MONOTONIC, CLOCK_REALTIME }, flags[2] = { 0, FUTEX_CLOCK_REALTIME };
  for (int i = 0; i < 2; i++) {
    clock_gettime(clocks[i], &at);
    SHOW("absolute, now", FUTEX(&word, FUTEX_WAIT_BITSET_PRIVATE | flags[i], 0, &at, 0, FUTEX_BITSET_MATCH_ANY));
    clock_gettime(clocks[i], &at);
    at.tv_nsec += 30000000;
    if (at.tv_nsec >= 1000000000) at.tv_sec++, at.tv_nsec -= 1000000000;
    clock_gettime(CLOCK_MONOTONIC, &start);
    SHOW("absolute, later", FUTEX(&word, FUTEX_WAIT_BITSET_PRIVATE | flags[i], 0, &at, 0, FUTEX_BITSET_MATCH_ANY));
    printf("waited that long: %d\n", ms_since(&start) >= 29);
  }
  SHOW("bitset of nothing", FUTEX(&word, FUTEX_WAIT_BITSET_PRIVATE, 0, 0, 0, 0));
  SHOW("wake bitset of nothing", FUTEX(&word, FUTEX_WAKE_BITSET_PRIVATE, 1, 0, 0, 0));
  SHOW("unaligned", FUTEX((char *)&word + 1, FUTEX_WAIT_PRIVATE, 0, 0, 0, 0));
  SHOW("unaligned wake", FUTEX((char *)&word + 1, FUTEX_WAKE_PRIVATE, 1, 0, 0, 0));
  SHOW("null", FUTEX(0, FUTEX_WAIT_PRIVATE, 0, 0, 0, 0));
  SHOW("clock flag on a wake", FUTEX(&word, FUTEX_WAKE_PRIVATE | FUTEX_CLOCK_REALTIME, 1, 0, 0, 0));
  SHOW("no such operation", FUTEX(&word, 99, 0, 0, 0, 0));
  SHOW("wake nobody", FUTEX(&word, FUTEX_WAKE_PRIVATE, INT_MAX, 0, 0, 0));
  SHOW("requeue nobody", FUTEX(&word, FUTEX_REQUEUE_PRIVATE, 1, 1, &other, 0));
  SHOW("cmp_requeue wrong value", FUTEX(&word, FUTEX_CMP_REQUEUE_PRIVATE, 1, 1, &other, 7));
}

static void wakes(void) {
  pthread_t threads[3];
  sleepers(threads, 3, 0);
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
  SHOW("wake one", FUTEX(&word, FUTEX_WAKE_PRIVATE, 1, 0, 0, 0));
  while (!__atomic_load_n(&returned, __ATOMIC_SEQ_CST)) usleep(1000);
  printf("returned: %d\n", returned);
  SHOW("wake the rest", FUTEX(&word, FUTEX_WAKE_PRIVATE, INT_MAX, 0, 0, 0));
  finish(threads, 3);

  sleepers(threads, 2, 5);
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
  SHOW("wake the bitset", FUTEX(&word, FUTEX_WAKE_BITSET_PRIVATE, INT_MAX, 0, 0, 4));
  finish(threads, 2);

  // As a condition variable does it: the value changes, one is woken and the rest are moved to the lock's word.
  sleepers(threads, 3, 0);
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
  SHOW("cmp_requeue", FUTEX(&word, FUTEX_CMP_REQUEUE_PRIVATE, 1, INT_MAX, &other, 1));
  FUTEX(&other, FUTEX_WAKE_PRIVATE, INT_MAX, 0, 0, 0);
  finish(threads, 3);
  printf("all returned: %d\n", returned);

  sleepers(threads, 2, 0);
  other = 3;
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
  SHOW("wake_op that passes", FUTEX(&word, FUTEX_WAKE_OP | FUTEX_PRIVATE_FLAG, 5, 5, &other, FUTEX_OP(FUTEX_OP_ADD, 4, FUTEX_OP_CMP_EQ, 3)));
  printf("other: %d\n", other);
  finish(threads, 2);
  SHOW("wake_op that does not", FUTEX(&word, FUTEX_WAKE_OP | FUTEX_PRIVATE_FLAG, 1, 1, &other, FUTEX_OP(FUTEX_OP_SET, -2, FUTEX_OP_CMP_GT, 100)));
  printf("other: %d\n", other);
  SHOW("wake_op shifted", FUTEX(&word, FUTEX_WAKE_OP | FUTEX_PRIVATE_FLAG, 1, 1, &other, FUTEX_OP(FUTEX_OP_SET | FUTEX_OP_OPARG_SHIFT, 4, FUTEX_OP_CMP_EQ, 0)));
  printf("other: %d\n", other);
}

static void *contender(void *unused) {
  SHOW("trylock of another's", FUTEX(&lock, FUTEX_TRYLOCK_PI_PRIVATE, 0, 0, 0, 0));
  SHOW("unlock of another's", FUTEX(&lock, FUTEX_UNLOCK_PI_PRIVATE, 0, 0, 0, 0));
  SHOW("lock after the owner", FUTEX(&lock, FUTEX_LOCK_PI_PRIVATE, 0, 0, 0, 0));
  printf("now mine: %d\n", (lock & FUTEX_TID_MASK) == syscall(SYS_gettid));
  SHOW("unlock", FUTEX(&lock, FUTEX_UNLOCK_PI_PRIVATE, 0, 0, 0, 0));
  return 0;
}

static void priority_lock(void) {
  pthread_t thread;
  SHOW("lock", FUTEX(&lock, FUTEX_LOCK_PI_PRIVATE, 0, 0, 0, 0));
  printf("holds my id: %d\n", lock == syscall(SYS_gettid));
  SHOW("lock twice", FUTEX(&lock, FUTEX_LOCK_PI_PRIVATE, 0, 0, 0, 0));
  pthread_create(&thread, 0, contender, 0);
  while (!(__atomic_load_n(&lock, __ATOMIC_SEQ_CST) & FUTEX_WAITERS)) usleep(1000);
  printf("marked waited for: %d\n", (lock & FUTEX_WAITERS) != 0);
  errno = 0;
  long unlocked = FUTEX(&lock, FUTEX_UNLOCK_PI_PRIVATE, 0, 0, 0, 0);
  int why = errno;
  pthread_join(thread, 0);
  printf("unlock while waited for: %ld %s\n", unlocked, errname(unlocked < 0 ? why : 0));
  printf("free: %d\n", lock == 0);
}

// The wait and the wake the library's own locks use, which on Linux are the same call.
static void *library_sleeper(void *unused) {
  name_myself();
  while (__atomic_load_n(&word, __ATOMIC_SEQ_CST) == 0) {
#if defined(__orivon__) || defined(__wasi__)
    __wasi_option_timestamp_t forever = { .tag = __WASI_OPTION_NONE };
    __wasi_bool_t woken;
    (void)!__wasi_futex_wait((uint32_t *)&word, 0, &forever, &woken);
#else
    FUTEX(&word, FUTEX_WAIT_PRIVATE, 0, 0, 0, 0);
#endif
  }
  return 0;
}

static void shared_with_the_library(void) {
  pthread_t thread;
  word = 0;
  named = 0;
  tids[0] = 0;
  pthread_create(&thread, 0, library_sleeper, 0);
  thread_asleep(&tids[0]);
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
  SHOW("wake a library wait", FUTEX(&word, FUTEX_WAKE_PRIVATE, 1, 0, 0, 0));
  pthread_join(thread, 0);
  pthread_t mine;
  sleepers(&mine, 1, 0);
  __atomic_store_n(&word, 1, __ATOMIC_SEQ_CST);
#if defined(__orivon__) || defined(__wasi__)
  __wasi_bool_t woken;
  (void)!__wasi_futex_wake((uint32_t *)&word, &woken);
#else
  FUTEX(&word, FUTEX_WAKE_PRIVATE, 1, 0, 0, 0);
#endif
  pthread_join(mine, 0);
  printf("a library wake ends a wait: %d\n", returned);
}

static void processes(void) {
  int *shared = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  pid_t child = fork();
  if (child == 0) {
    while (__atomic_load_n(shared, __ATOMIC_SEQ_CST) == 0) FUTEX(shared, FUTEX_WAIT, 0, 0, 0, 0);
    _exit(7);
  }
  char path[64];
  snprintf(path, sizeof path, "/proc/%d/stat", (int)child);
  asleep(path);
  __atomic_store_n(shared, 1, __ATOMIC_SEQ_CST);
  SHOW("wake another process", FUTEX(shared, FUTEX_WAKE, 1, 0, 0, 0));
  int status;
  waitpid(child, &status, 0);
  printf("child: %d\n", WEXITSTATUS(status));
}

static void futexes(void) {
  limits();
  wakes();
  priority_lock();
  shared_with_the_library();
  processes();
}

#include <fcntl.h>
#include <signal.h>
#include <string.h>

#define SAYS(name, ...) do { errno = 0; long r = syscall(SYS_##name, ##__VA_ARGS__); printf(#name ": %s\n", r < 0 ? errname(errno) : "ok"); } while (0)

static void descriptors_of_another(void) {
  int ends[2], go[2];
  if (pipe(ends) || pipe(go)) return;
  pid_t child = fork();
  if (child == 0) {
    char byte;
    dup2(ends[0], 50);
    write(go[1], "r", 1);
    pause();
    _exit(0);
  }
  char byte, text[8] = "";
  read(go[0], &byte, 1);
  int handle = syscall(SYS_pidfd_open, child, 0);
  int taken = syscall(SYS_pidfd_getfd, handle, 50, 0);
  write(ends[1], "taken", 5);
  read(taken, text, 5);
  printf("pidfd_getfd reads: %s\n", text);
  SAYS(pidfd_getfd, handle, 999, 0);
  SAYS(pidfd_getfd, handle, 50, 1);
  SAYS(pidfd_getfd, -1, 0, 0);
  kill(child, SIGKILL);
  waitpid(child, 0, 0);
}

static void host_answers(void) {
  siginfo_t info = { 0 };
  SAYS(rt_sigqueueinfo, 999999999, 0, &info);
  SAYS(ptrace, 2, 999999999, 0, 0);
  SAYS(kcmp, 999999999, 999999999, 0, 0, 0);
  SAYS(process_vm_readv, 999999999, 0, 0L, 0, 0L, 0L);
  SAYS(set_robust_list, 0, 1L);
  SAYS(eventfd2, 0, -1);
  SAYS(epoll_ctl, -1, 1, 0, 0);
  SAYS(pipe2, 0, -1);
  SAYS(tkill, 999999999, 0);
  SAYS(tgkill, 999999999, 999999999, 0);
}
// The line that starts at `at`: its permissions, offset, whether it has an inode, and the end of its name.
static void line_of(const void *at, const char *what) {
  char line[512], perms[8] = "", name[256] = "";
  unsigned long long from, to, offset = 0, inode = 0;
  unsigned major, minor;
  FILE *file = fopen("/proc/self/maps", "r");
  while (file && fgets(line, sizeof line, file)) {
    name[0] = 0;
    if (sscanf(line, "%llx-%llx %7s %llx %x:%x %llu %255[^\n]", &from, &to, perms, &offset, &major, &minor, &inode, name) < 7) continue;
    if (from != (unsigned long long)(unsigned long)at) continue;
    const char *end = strrchr(name, '/');
    printf("%s: %s offset %llu, inode %d, %s\n", what, perms, offset, inode != 0, end ? end + 1 : name);
    fclose(file);
    return;
  }
  if (file) fclose(file);
  printf("%s: not listed\n", what);
}

static void mappings(void) {
  int fd = open("mapped-file", O_RDWR | O_CREAT | O_TRUNC, 0600);
  if (ftruncate(fd, 4 * 65536)) return;
  char *whole = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  char *part = mmap(0, 65536, PROT_READ, MAP_SHARED, fd, 2 * 65536);
  char *none = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  line_of(whole, "written");
  line_of(part, "read only");
  line_of(none, "anonymous");
  munmap(part, 65536);
  line_of(part, "unmapped");
}

int main(void) {
  setvbuf(stdout, 0, _IOLBF, 0);
  futexes();
  host_answers();
  descriptors_of_another();
  mappings();
  return 0;
}
