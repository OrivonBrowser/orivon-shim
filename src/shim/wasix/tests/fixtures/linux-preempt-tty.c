// builds: exceptions asyncify
// A loop that makes no call, in a terminal: ^C reaches its handler at the head of the loop (preempt-checks.ts).
#include <signal.h>
#include <stdio.h>
#include <unistd.h>

static volatile sig_atomic_t hit;
static volatile unsigned long spin;
static void count(int s) { hit = s; }

int main(void) {
  setvbuf(stdout, 0, _IONBF, 0);
  signal(SIGINT, count);
  puts("computing");
  while (!hit) spin++;
  printf("caught %d\n", (int)hit);
  return 0;
}
