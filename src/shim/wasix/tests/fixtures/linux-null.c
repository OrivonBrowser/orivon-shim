// builds: exceptions
// A read and a write through a null pointer: the handler leaves by siglongjmp each time, and one that returns, set
// to run once, ends the program by SIGSEGV. The host checks for them only with ORIVON_NULL_CHECKS=1.
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static sigjmp_buf back;
static volatile int seen;
static int *volatile nowhere;

static void jump(int signal) {
  seen += signal == SIGSEGV;
  siglongjmp(back, 1);
}

static void say(int signal) {
  (void)signal;
  (void)!write(1, "handled\n", 8);
}

int main(void) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = jump;
  sigaction(SIGSEGV, &action, 0);
  if (!sigsetjmp(back, 1)) printf("value %d\n", *nowhere);
  printf("read %d\n", seen);
  if (!sigsetjmp(back, 1)) nowhere[5] = 1;
  printf("write %d\n", seen);
  action.sa_handler = say;
  action.sa_flags = SA_RESETHAND;
  sigaction(SIGSEGV, &action, 0);
  fflush(stdout);
  *(volatile int *)nowhere = 1;
  printf("still here\n");
  return 0;
}
