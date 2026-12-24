// builds: exceptions asyncify
// Signals to threads that only compute, taken at their loops when the program is started with ORIVON_PREEMPT=1: a
// handler that returns, a siglongjmp out of a loop, an asynchronous cancel, and a recursion with no loop.
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <sys/time.h>
#include <unistd.h>

static volatile sig_atomic_t hits;
static volatile unsigned long spin;
static sigjmp_buf env;
static void count(int s) { hits++; }
static void leave(int s) { siglongjmp(env, s); }
static void arm(int ms) { struct itimerval it = {{0, 0}, {0, ms * 1000}}; setitimer(ITIMER_REAL, &it, 0); }
__attribute__((noinline)) static int mix(int a, int b) { return (a * 31 + 7) % 1000003 + b % 999983; }
static int recurse(int n) { return n < 2 ? (hits ? 500000 : n) : mix(recurse(n - 1), recurse(n - 2)); }
static void *forever(void *p) { pthread_setcanceltype(PTHREAD_CANCEL_ASYNCHRONOUS, 0); *(volatile int *)p = 1; for (;;) spin++; return 0; }

int main(void) {
  setvbuf(stdout, 0, _IONBF, 0);
  signal(SIGALRM, count);
  arm(100); while (!hits) spin++;
  puts("returned into the loop");

  signal(SIGALRM, leave);
  for (int i = 0; i < 2; i++) {
    if (!sigsetjmp(env, 1)) { arm(50); for (;;) spin++; }
    puts("jumped out of the loop");
  }

  signal(SIGALRM, count);
  hits = 0; int quiet = recurse(34);
  arm(5);
  int seen = recurse(34);
  printf("recursion %d %d\n", (int)hits, seen != quiet);

  pthread_t t; void *out; volatile int ready = 0;
  pthread_create(&t, 0, forever, (void *)&ready); while (!ready) spin++;
  pthread_cancel(t); pthread_join(t, &out);
  printf("cancelled %d\n", out == PTHREAD_CANCELED);
  return 0;
}
