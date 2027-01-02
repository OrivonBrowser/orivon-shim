// builds: asyncify
// Signals and mmap as the Open POSIX tests hold a host to them, one case per first argument.

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile int runs;
static void say(const char *text) { write(1, text, strlen(text)); }
static int told[2];
static void count(int signal) { (void)signal; write(told[1], "h", 1); }

/* A handled signal runs the handler, one that writes too, and ends the sleep. Nobody can tell from outside that the child sleeps already, so it is
   sent the signal until it has ended: a sleep of ten minutes ends by that or not in time. */
static int sleeping(void) {
  int ready[2];
  char byte;
  pipe(told);
  pipe(ready);
  int pid = fork();
  if (pid == 0) {
    signal(SIGUSR1, count);
    write(ready[1], "r", 1);
    struct timespec ask = {600, 0};
    time_t from = time(0);
    int result = nanosleep(&ask, 0);
    signal(SIGUSR1, SIG_IGN);
    if (read(told[0], &byte, 1) == 1) say("handler\n");
    printf("result=%d full=%d\n", result, time(0) - from >= 600);
    exit(0);
  }
  read(ready[0], &byte, 1);
  while (waitpid(pid, 0, WNOHANG) == 0) {
    kill(pid, SIGUSR1);
    usleep(100000);
  }
  return 0;
}

static void again(int signal) {
  if (++runs > 1) return;
  raise(signal);
  say("raised\n");
}

static void aborting(int signal) { (void)signal; abort(); }

/* A handler that raises SIGABRT goes on; one that aborts ends the program by the signal it was delivering. */
static int abort_in(void) {
  signal(SIGABRT, again);
  raise(SIGABRT);
  printf("alive runs=%d\n", runs);
  fflush(stdout);
  int pid = fork();
  if (pid == 0) {
    signal(SIGUSR2, aborting);
    signal(SIGABRT, SIG_DFL);
    raise(SIGUSR2);
    _exit(3);
  }
  int status = 0;
  waitpid(pid, &status, 0);
  printf("signaled=%d\n", WIFSIGNALED(status));
  return 0;
}

static int write_only(void) {
  int fd = open("f", O_CREAT | O_RDWR | O_TRUNC, 0600);
  if (fd < 0 || ftruncate(fd, 64) != 0) return 1;
  close(fd);
  fd = open("f", O_WRONLY);
  void *at = mmap(0, 64, PROT_READ, MAP_PRIVATE, fd, 0);
  printf("failed=%d eacces=%d\n", at == MAP_FAILED, errno == EACCES);
  return 0;
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  if (strcmp(which, "sleep") == 0) return sleeping();
  if (strcmp(which, "abort") == 0) return abort_in();
  if (strcmp(which, "mmap") == 0) return write_only();
  return 64;
}
