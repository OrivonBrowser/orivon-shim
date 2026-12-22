// builds: asyncify
// The corners of signals and mmap that the Open POSIX tests hold a host to, one per first argument.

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
static void count(int signal) { (void)signal; say("handler\n"); }

/* A handler that writes is interrupting a sleep, which must not go on as if nothing had happened. */
static int sleeping(void) {
  int pid = fork();
  if (pid == 0) {
    signal(SIGUSR1, count);
    struct timespec ask = {20, 0};
    time_t from = time(0);
    int result = nanosleep(&ask, 0);
    printf("result=%d short=%d\n", result, time(0) - from < 10);
    exit(0);
  }
  sleep(1);
  kill(pid, SIGUSR1);
  waitpid(pid, 0, 0);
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
