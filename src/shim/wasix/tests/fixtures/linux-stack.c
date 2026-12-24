// builds: exceptions asyncify dynamic
// A recursion that never ends, in the first thread or another: SIGSEGV, a handler on an alternate stack hears of it, and
// in the build with fork it may leave by siglongjmp. The argument says which.
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

static unsigned table[4096];
static sigjmp_buf back;
static volatile int leave;
static char other[1 << 16];

__attribute__((noinline)) static int down(int n) {
  volatile char frame[512];
  frame[n % 512] = 1;
  if (n < 0) return 0;
  return down(n + 1) + frame[n % 512];
}

static int intact(void) {
  for (unsigned i = 0; i < 4096; i++)
    if (table[i] != i * 3) return 0;
  return 1;
}

static void handler(int sig) {
  int here;
  int on_other = (char *)&here >= other && (char *)&here < other + sizeof other;
  if (leave) siglongjmp(back, on_other ? 1 : 2);
  const char *line = sig == SIGSEGV && on_other && intact() ? "handled on the alternate stack, data intact\n" : "something else\n";
  write(1, line, strlen(line));
  _exit(7);
}

static void handle(void) {
  stack_t stack = {.ss_sp = other, .ss_size = sizeof other};
  struct sigaction action = {.sa_handler = handler, .sa_flags = SA_ONSTACK};
  sigaltstack(&stack, NULL);
  sigaction(SIGSEGV, &action, NULL);
}

static void *thread(void *unused) {
  down(0);
  return unused;
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  for (unsigned i = 0; i < 4096; i++) table[i] = i * 3;
  const char *mode = argc > 1 ? argv[1] : "";
  if (strcmp(mode, "limit") == 0) {
    struct rlimit limit;
    getrlimit(RLIMIT_STACK, &limit);
    printf("%lu\n", (unsigned long)limit.rlim_cur);
  } else if (strcmp(mode, "plain") == 0) {
    down(0);
  } else if (strcmp(mode, "thread") == 0) {
    pthread_t t;
    pthread_create(&t, NULL, thread, NULL);
    pthread_join(t, NULL);
  } else {
    handle();
    leave = strcmp(mode, "jump") == 0;
    if (leave) {
      for (int round = 1; round <= 3; round++) {
        int how = sigsetjmp(back, 1);
        if (how == 0) down(0);
        printf("round %d: back by %d, data intact %d\n", round, how, intact());
      }
    } else {
      down(0);
    }
  }
  return 0;
}
