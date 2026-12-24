// builds: asyncify
// fork in a signal handler, and RLIMIT_NPROC: fixtures/linux-suites-expected is what Linux prints.
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile int forks;

static void handler(int sig) {
  pid_t pid = fork();
  if (pid == 0) _exit(0);
  if (pid > 0) { waitpid(pid, 0, 0); forks++; }
}

int main(void) {
  signal(SIGUSR1, handler);
  for (int i = 0; i < 3; i++) raise(SIGUSR1);
  printf("forked in the handler %d\n", forks);

  struct rlimit limit = {0, 0};
  printf("setrlimit %d\n", setrlimit(RLIMIT_NPROC, &limit));
  pid_t pid = fork();
  if (pid == 0) _exit(0);
  printf("fork past the limit %d %s\n", (int)pid, pid < 0 && errno == EAGAIN ? "EAGAIN" : strerror(errno));
  return 0;
}
