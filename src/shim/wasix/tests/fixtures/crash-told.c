// A program whose handler of SIGSEGV ends it by the same signal, as Node.js and most crash reporters do: `crash-told jump`
// leaves the handler for good instead, and ends well.
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int leaves;
static void on_segv(int signal) {
  write(1, "handler\n", 8);
  if (leaves) _exit(0);
  raise(signal);
}

__attribute__((noinline)) static int reads_far(volatile int* at) { return *at; }

int main(int argc, char** argv) {
  leaves = argc > 1 && strcmp(argv[1], "leave") == 0;
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = on_segv;
  action.sa_flags = SA_RESETHAND;
  sigaction(SIGSEGV, &action, 0);
  return reads_far((volatile int*)0xfffffff0u);
}
