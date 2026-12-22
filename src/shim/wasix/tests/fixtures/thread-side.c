// builds: exceptions asyncify
// What a thread's own side of the host must get right: contexts, vfork, signals while the program only reads the clock,
// a signal handler below call_dynamic. One subcommand for each case.

#include <errno.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api_wasix.h>
#include <wasix/call_dynamic.h>
#include <wasix/context.h>

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

/* A context destroyed while it is inside call_dynamic, then others: each must keep its own stack. */
static wasix_context_id_t doomed, pings[4];
static uintptr_t starts[4];
static int wrong;
__attribute__((noinline)) static uintptr_t here(void) { volatile char x[16]; x[0] = 1; return (uintptr_t)&x[0]; }
static int32_t inside(int32_t x) { wasix_context_switch(wasix_context_main); return x; }
static void doomed_fn(void) {
  int32_t in = 1, out = 0;
  wasix_call_dynamic((uintptr_t)inside, &in, 4, &out, 4, true);
  wasix_context_switch(wasix_context_main);
}
static void ping(int me) {
  uintptr_t first = here();
  starts[me] = first;
  for (int i = 0; i < 20; i++) {
    wasix_context_switch(me == 3 ? wasix_context_main : pings[me + 1]);
    if (here() != first) wrong++;
  }
  for (;;) wasix_context_switch(wasix_context_main);
}
static void p0(void) { ping(0); }
static void p1(void) { ping(1); }
static void p2(void) { ping(2); }
static void p3(void) { ping(3); }

static int destroy(void) {
  void (*entries[4])(void) = { p0, p1, p2, p3 };
  uintptr_t first = here();
  if (wasix_context_create(&doomed, doomed_fn)) return perror("create"), 1;
  wasix_context_switch(doomed);
  for (int i = 0; i < 4; i++) wasix_context_create(&pings[i], entries[i]);
  wasix_context_destroy(doomed);
  for (int i = 0; i < 10; i++) {
    wasix_context_switch(pings[0]);
    if (here() != first) wrong++;
  }
  // Stacks are at least 128 KiB apart unless two contexts were given the same one.
  int shared = 0;
  for (int i = 0; i < 4; i++)
    for (int j = i + 1; j < 4; j++)
      if (starts[i] - starts[j] + 65536 < 2 * 65536) shared++;
  printf("wrong %d, shared %d\n", wrong, shared);
  return 0;
}

static volatile sig_atomic_t got;
static void note(int s) { got = 1; }

static void *killer(void *unused) {
  usleep(100000);
  kill(getpid(), SIGUSR1);
  return NULL;
}

static int clock_loop(void) {
  signal(SIGUSR1, note);
  pthread_t t;
  pthread_create(&t, NULL, killer, NULL);
  double start = now();
  while (!got && now() - start < 3000) {
  }
  printf("handler ran %d\n", (int)got);
  return 0;
}

/* A thread that only retries a futex whose value is another makes no other call. */
static int futex_loop(void) {
  signal(SIGUSR1, note);
  pthread_t t;
  pthread_create(&t, NULL, killer, NULL);
  uint32_t word = 0;
  __wasi_option_timestamp_t never = { .tag = 0 };
  __wasi_bool_t woken;
  for (int i = 0; i < 20000000 && !got; i++) __wasi_futex_wait(&word, 1, &never, &woken);
  printf("handler ran %d\n", (int)got);
  return 0;
}

static jmp_buf again;
static volatile int seen;
static void jumps(int s) {
  if (setjmp(again) == 0) longjmp(again, 1);
  seen++;
}
static int32_t signalled(int32_t x) {
  kill(getpid(), SIGUSR1);
  usleep(1000);
  return x + seen;
}

/* A handler that uses setjmp, below a call_dynamic, many times over: the stack pointer must come back each time. */
static int handler_below_dynamic(void) {
  signal(SIGUSR1, jumps);
  uintptr_t first = here();
  int bad = 0;
  for (int i = 1; i <= 200; i++) {
    int32_t in = 20, out = -1;
    int rc = wasix_call_dynamic((uintptr_t)signalled, &in, 4, &out, 4, true);
    if (rc != 0 || out != 20 + i || here() != first) bad++;
  }
  printf("bad %d, handled %d\n", bad, (int)seen);
  return 0;
}

extern char **environ;

/* Children that each touch 100 MB, one after another. */
static int children(int many) {
  for (int i = 0; i < many; i++) {
    char *arguments[] = { "thread-side", "big", NULL };
    pid_t child;
    if (posix_spawn(&child, "/thread-side.wasm", NULL, NULL, arguments, environ) != 0) return perror("spawn"), 1;
    int status;
    waitpid(child, &status, 0);
    if (status != 0) return printf("child status %d\n", status), 1;
  }
  puts("done");
  return 0;
}

static int big(void) {
  size_t size = 100u << 20;
  volatile char *bytes = malloc(size);
  for (size_t i = 0; i < size; i += 4096) bytes[i] = 1;
  return bytes[4096] - 1;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IONBF, 0);
  if (strcmp(what, "children") == 0) return children(atoi(argv[2]));
  if (strcmp(what, "big") == 0) return big();
  if (strcmp(what, "destroy") == 0) return destroy();
  if (strcmp(what, "clock") == 0) return clock_loop();
  if (strcmp(what, "futex") == 0) return futex_loop();
  if (strcmp(what, "handler") == 0) return handler_below_dynamic();
  if (strcmp(what, "vfork-return") == 0) {
    if (vfork() == 0) return 0;
    wait(NULL);
    return 0;
  }
  if (strcmp(what, "vfork-signal") == 0) {
    if (vfork() == 0) {
      kill(getppid(), SIGTERM);
      usleep(1000);
      _exit(4);
    }
    wait(NULL);
    return 0;
  }
  return 2;
}
