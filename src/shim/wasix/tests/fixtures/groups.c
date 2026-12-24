// builds: asyncify
// kill() of a process group, as the kernel answers it. Never build and run this on a computer: kill(-1) there signals
// every process the user has.

#ifndef __wasm__
#error "only for the WASIX host"
#endif

#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static int heard[2];
static char me = 'P';

static void said(int signal) {
  int before = errno;
  if (write(heard[1], &me, 1) != 1) _exit(3);
  errno = before;
}

// The C library of the toolchain hands the errno back as the result; a fixed one answers -1.
static const char *send(pid_t pid, int signal) {
  int result = kill(pid, signal);
  int error = result == 0 ? 0 : result == -1 ? errno : result;
  return error == 0 ? "ok" : error == ESRCH ? "ESRCH" : strerror(error);
}

// Who heard of it: as many as are waited for, and whoever else does within a moment.
static void told(const char *what, pid_t pid, int expected) {
  const char *answer = send(pid, SIGUSR1);
  char names[16];
  int count = 0;
  struct pollfd ready = { .fd = heard[0], .events = POLLIN };
  while (count < (int)sizeof names - 1) {
    int found = poll(&ready, 1, count < expected ? 5000 : 200);
    if (found < 0 && errno == EINTR) continue;
    if (found <= 0 || read(heard[0], names + count, 1) != 1) break;
    count++;
  }
  for (int i = 1; i < count; i++) {
    for (int j = i; j > 0 && names[j - 1] > names[j]; j--) {
      char swapped = names[j];
      names[j] = names[j - 1];
      names[j - 1] = swapped;
    }
  }
  names[count] = 0;
  printf("%s: %s [%s]\n", what, answer, names);
}

// A process that waits for signals, with one of its own under it where `child` names one.
static pid_t start(char name, char child) {
  int ready[2];
  char byte;
  if (pipe(ready) != 0) exit(2);
  pid_t pid = fork();
  if (pid == 0) {
    me = name;
    // One that has a child of its own leads a group that child is born into.
    if (child != 0) {
      setpgid(0, 0);
      start(child, 0);
    }
    if (write(ready[1], "x", 1) != 1) _exit(3);
    for (;;) sleep(1);
  }
  if (read(ready[0], &byte, 1) != 1) exit(3);
  close(ready[0]);
  close(ready[1]);
  return pid;
}

int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (pipe(heard) != 0) return 2;
  struct sigaction action = { .sa_handler = said };
  sigaction(SIGUSR1, &action, NULL);
  printf("a group that is not there: %s, %s\n", send(-12345, 0), send(-12345, SIGUSR1));
  printf("every other program, where there is none: %s\n", send(-1, 0));
  pid_t a = start('A', 'a');
  pid_t b = start('B', 0);
  setpgid(b, b);
  told("own group", 0, 1);
  told("the first program's group, by number", -getpid(), 1);
  told("every other program", -1, 3);
  told("the group of one that has a child", -a, 2);
  told("the group of one that has made one", -b, 1);
  printf("asked only: %s %s %s\n", send(-a, 0), send(0, 0), send(-1, 0));
  printf("end one group: %s\n", send(-a, SIGKILL));
  int status;
  waitpid(a, &status, 0);
  printf("its leader: signal %d\n", WIFSIGNALED(status) ? WTERMSIG(status) : 0);
  told("who is left", -1, 1);
  send(b, SIGKILL);
  waitpid(b, &status, 0);
  return 0;
}
