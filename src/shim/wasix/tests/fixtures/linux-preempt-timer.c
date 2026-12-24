// builds: exceptions asyncify dynamic
// A loop that makes no call, with nothing set in the environment: the timer the program armed still reaches its handler,
// because a program that links a timer is rewritten by itself (preempt-marked.ts).
#include <signal.h>
#include <stdio.h>
#include <unistd.h>

static volatile sig_atomic_t hit;
static volatile unsigned long spin;
static void count(int s) { hit = s; }

int main(void) {
  signal(SIGALRM, count);
  alarm(1);
  while (!hit) spin++;
  printf("caught %d\n", hit);
  return 0;
}
