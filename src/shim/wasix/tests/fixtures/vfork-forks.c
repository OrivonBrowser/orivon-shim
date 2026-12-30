// builds: asyncify exceptions
// A vfork child that makes children of its own. One case for each argument:
//   fork      it forks: the grandchild has a copy, and outlives it (asyncify alone)
//   nested    it vforks, and that one does: each goes on as itself when its child has gone
//   held      a signal for it comes while its own vfork child runs, for longer than an untaken signal is waited for
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile int seen[6], phase;
static volatile pid_t child;
static volatile sig_atomic_t caught;

static int wait_for (pid_t pid) {
  int status = 0;
  while (waitpid(pid, &status, 0) < 0) if (errno != EINTR) return -1;
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1000 + WTERMSIG(status);
}

#ifndef __wasm_exception_handling__
static int forks (void) {
  int p[2];
  if (pipe(p) != 0) return 1;
  pid_t pid = vfork();
  if (pid == 0) {
    pid_t self = getpid(), grand = fork();
    if (grand == 0) {
      seen[0] = 50;
      while (getppid() == self) usleep(1000);
      write(p[1], "still here", 10);
      _exit(0);
    }
    seen[1] = grand > 0 && getpid() == self;
    _exit(5);
  }
  close(p[1]);
  int status = wait_for(pid);
  char text[20] = "";
  read(p[0], text, sizeof text - 1);
  printf("child %d %d, copy kept its write %d, %s\n", status, seen[1], seen[0], text);
  return 0;
}
#endif

static int nested (void) {
  pid_t me = getpid(), pid = vfork();
  if (pid == 0) {
    pid_t self = getpid(), grand = vfork();
    if (grand == 0) {
      pid_t mine = getpid(), great = vfork();
      if (great == 0) _exit(1);
      seen[0] = wait_for(great) == 1 && getpid() == mine && getppid() == self;
      _exit(2);
    }
    seen[1] = wait_for(grand) == 2 && getpid() == self && getppid() == me;
    _exit(3);
  }
  printf("%d %d %d\n", seen[0], seen[1], wait_for(pid) == 3 && getpid() == me);
  return 0;
}

static void on_term (int s) { (void)s; caught = phase; }
static void *sends (void *arg) {
  while (phase == 0) usleep(1000);
  kill(child, SIGTERM);
  return arg;
}
static int held (void) {
  pthread_t t;
  pthread_create(&t, NULL, sends, NULL);
  pid_t pid = vfork();
  if (pid == 0) {
    child = getpid();
    signal(SIGTERM, on_term);
    pid_t grand = vfork();
    if (grand == 0) { phase = 1; usleep(3500000); phase = 2; _exit(0); }
    wait_for(grand);
    _exit(caught);
  }
  int status = wait_for(pid);
  pthread_join(t, NULL);
  printf("the handler ran in phase %d\n", status);
  return 0;
}

int main (int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
#ifndef __wasm_exception_handling__
  if (strcmp(which, "fork") == 0) return forks();
#endif
  if (strcmp(which, "nested") == 0) return nested();
  if (strcmp(which, "held") == 0) return held();
  return 1;
}
