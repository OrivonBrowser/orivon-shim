// builds: asyncify
// What fork, threads and memory leave behind, where the host has a part. One case for each argument:
//   killed    a computing child that shares memory is killed: a new mapping made after the wait is not written by it
//   altstack  a handler on an alternate stack below the thread's own leaves by siglongjmp
//   vfork     a thread raises a signal while another's vfork child waits for it: its handler runs at once
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <setjmp.h>
#include <stdatomic.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

#define SIZE 65536

static char alternate[65536];
static sigjmp_buf back;
static _Atomic int in_child, got, done;

static void jump(int sig) { siglongjmp(back, 1); }
static void note(int sig) { got = 1; }

static void *jumps(void *arg) {
  stack_t stack = {.ss_sp = alternate, .ss_size = sizeof alternate};
  struct sigaction a = {.sa_handler = jump, .sa_flags = SA_ONSTACK};
  sigaltstack(&stack, 0);
  sigaction(SIGUSR1, &a, 0);
  if (!sigsetjmp(back, 1)) raise(SIGUSR1);
  else puts("jumped out of the handler");
  return 0;
}

static void *raises(void *arg) {
  while (!in_child) sched_yield();
  raise(SIGUSR2);
  puts(got ? "the handler ran during the vfork" : "the handler waits");
  done = 1;
  return 0;
}

static int killed(void) {
  volatile unsigned *s = mmap(0, SIZE, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  pid_t pid = fork();
  if (pid == 0) for (;;) s[1]++;
  while (!s[1]) sched_yield();
  kill(pid, SIGKILL);
  if (waitpid(pid, 0, 0) != pid) return 1;
  usleep(500000);  // past the moment the host asks the Worker to end
  munmap((void *)s, SIZE);
  volatile unsigned *p = mmap(0, SIZE, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  p[1] = 0;
  int written = 0;
  for (int i = 0; i < 100 && !written; i++) {
    usleep(10000);
    written = p[1] != 0;
  }
  printf("a new mapping after the wait: %s\n", written ? "written by the killed child" : "its own");
  return 0;
}

int main(int argc, char **argv) {
  pthread_t t;
  setvbuf(stdout, 0, _IOLBF, 0);
  if (!strcmp(argv[1], "killed")) return killed();
  if (!strcmp(argv[1], "altstack")) {
    pthread_create(&t, 0, jumps, 0);
    pthread_join(t, 0);
    return 0;
  }
  signal(SIGUSR2, note);
  pthread_create(&t, 0, raises, 0);
  if (vfork() == 0) {
    in_child = 1;
    while (!done) sched_yield();
    _exit(0);
  }
  pthread_join(t, 0);
  return 0;
}
