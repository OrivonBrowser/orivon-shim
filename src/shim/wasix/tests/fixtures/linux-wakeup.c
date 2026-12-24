// builds: asyncify
// Waits that must end: a deadline that is now, vfork beside threads, a signal blocked while it is in flight, one for a thread
// that is about to end; and, for the stall report, a futex whose word changes with no wake.
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __wasi__
#include <wasi/api.h>
#endif

static void napping(long ns) {
  struct timespec t = { ns / 1000000000, ns % 1000000000 };
  while (nanosleep(&t, &t)) {}
}

static void deadline(void) {
  sem_t sem;
  sem_init(&sem, 0, 0);
  long wrong = 0;
  for (long i = 0; i < 3000; i++) {
    struct timespec at;
    clock_gettime(CLOCK_REALTIME, &at);
    at.tv_nsec += (long)(i % 397 * 244.140625);
    if (at.tv_nsec >= 1000000000) { at.tv_nsec -= 1000000000; at.tv_sec++; }
    if (sem_timedwait(&sem, &at) != -1 || errno != ETIMEDOUT) wrong++;
  }
  printf("deadlines that did not time out: %ld\n", wrong);
}

static volatile int over;
static void *spinner(void *arg) {
  (void)arg;
  while (!over) napping(100000);
  return 0;
}

static void vforked(void) {
  pthread_t thread, later;
  pthread_create(&thread, 0, spinner, 0);
  int ended = 0;
  for (int i = 0; i < 4; i++) {
    pid_t p = vfork();
    if (!p) _exit(7);
    int status;
    waitpid(p, &status, 0);
    ended += WIFEXITED(status) && WEXITSTATUS(status) == 7;
  }
  // The lock a new thread takes is free.
  over = 1;
  pthread_create(&later, 0, spinner, 0);
  pthread_join(later, 0);
  pthread_join(thread, 0);
  printf("vfork children that ended: %d\n", ended);
}

static volatile sig_atomic_t handled;
static void heard(int sig) { (void)sig; handled++; }

static void blocked_in_flight(void) {
  volatile long *both = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  struct sigaction act = { .sa_handler = heard };
  sigaction(SIGUSR1, &act, 0);
  sigset_t usr;
  sigemptyset(&usr);
  sigaddset(&usr, SIGUSR1);
  pid_t child = fork();
  if (!child) {
    both[1] = 1;
    while (!both[0]) {}
    sigprocmask(SIG_BLOCK, &usr, 0);
    struct timespec second = { 1, 0 };
    int found = handled || sigtimedwait(&usr, 0, &second) == SIGUSR1;
    _exit(!found);
  }
  while (!both[1]) napping(1000000);
  kill(child, SIGUSR1);
  both[0] = 1;
  int status;
  waitpid(child, &status, 0);
  printf("the signal blocked in flight was %s\n", WEXITSTATUS(status) ? "lost" : "kept");
}

static unsigned word;
static int unwoken_tid;
static void *unwoken(void *arg) {
  (void)arg;
  __atomic_store_n(&unwoken_tid, (int)syscall(SYS_gettid), __ATOMIC_SEQ_CST);
#ifdef __wasi__
  __wasi_option_timestamp_t none = { .tag = __WASI_OPTION_NONE };
  __wasi_bool_t woken;
  __wasi_futex_wait(&word, 0, &none, &woken);
#endif
  return 0;
}

// Until the thread sleeps, as /proc tells it.
static void asleep(const int *tid) {
  char path[64], line[512];
  int seen;
  while (!(seen = __atomic_load_n(tid, __ATOMIC_SEQ_CST))) napping(1000000);
  snprintf(path, sizeof path, "/proc/self/task/%d/stat", seen);
  for (;;) {
    FILE *file = fopen(path, "r");
    if (!file) { perror(path); _exit(1); }
    char *got = fgets(line, sizeof line, file);
    fclose(file);
    char *name_end = got ? strrchr(line, ')') : 0;
    if (name_end && name_end[2] == 'S') return;
    napping(1000000);
  }
}

// The fault a stall report is for, made on purpose: the word changes and nobody wakes its sleeper until the program is
// told to, which whoever reads the report does.
static void stalled(void) {
  pthread_t thread;
  pthread_create(&thread, 0, unwoken, 0);
  asleep(&unwoken_tid);
  word = 1;
  char told;
  if (read(0, &told, 1) != 1) return;
#ifdef __wasi__
  __wasi_bool_t woken;
  __wasi_futex_wake(&word, &woken);
#endif
  pthread_join(thread, 0);
  puts("woken at last");
}

// A new thread's mask is its own from its first call, and a thread that only computed takes what was marked for it
// before it can be joined.
static volatile sig_atomic_t heard_count;
static void count_heard(int sig) { (void)sig; heard_count++; }
static volatile int thread_up, thread_gone;

static void *takes_it(void *usr) {
  pthread_sigmask(SIG_UNBLOCK, usr, 0);
  thread_up = 1;
  while (!thread_gone) {}
  return 0;
}

static void thread_end(void) {
  struct sigaction act = { .sa_handler = count_heard };
  sigaction(SIGUSR1, &act, 0);
  sigset_t usr;
  sigemptyset(&usr);
  sigaddset(&usr, SIGUSR1);
  sigprocmask(SIG_BLOCK, &usr, 0);
  int missed = 0;
  for (int i = 0; i < 100; i++) {
    sig_atomic_t before = heard_count;
    pthread_t thread;
    thread_up = thread_gone = 0;
    pthread_create(&thread, 0, takes_it, &usr);
    while (!thread_up) napping(100000);
    kill(getpid(), SIGUSR1);
    thread_gone = 1;
    pthread_join(thread, 0);
    if (heard_count == before) {
      struct timespec second = { 1, 0 };
      missed++;
      sigtimedwait(&usr, 0, &second);
    }
  }
  printf("handlers that had not run when their thread was joined: %d\n", missed);
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  const char *mode = argc > 1 ? argv[1] : "";
  if (!strcmp(mode, "deadline")) deadline();
  else if (!strcmp(mode, "vfork")) vforked();
  else if (!strcmp(mode, "blocked")) blocked_in_flight();
  else if (!strcmp(mode, "stall")) stalled();
  else if (!strcmp(mode, "thread-end")) thread_end();
  else return 2;
  return 0;
}
