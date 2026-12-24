// builds: asyncify
// Job control as a shell does it, in a terminal, and what a program without one asks: posix_spawn's group and session,
// a pidfd under poll, and daemon().
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

extern char **environ;

static const char *how(int status) {
  static char text[32];
  if (WIFEXITED(status)) sprintf(text, "exited %d", WEXITSTATUS(status));
  else if (WIFSIGNALED(status)) sprintf(text, "killed %d", WTERMSIG(status));
  else if (WIFSTOPPED(status)) sprintf(text, "stopped %d", WSTOPSIG(status));
  else sprintf(text, "continued");
  return text;
}

// A job: its own group, which reads lines from the terminal until one says stop.
static pid_t job(void) {
  pid_t pid = fork();
  if (pid != 0) {
    setpgid(pid, pid);
    return pid;
  }
  setpgid(0, 0);
  signal(SIGINT, SIG_DFL);
  signal(SIGTSTP, SIG_DFL);
  signal(SIGTTIN, SIG_DFL);
  signal(SIGTTOU, SIG_DFL);
  char line[64];
  while (tcgetpgrp(0) != getpgrp()) usleep(1000);
  printf("job ready\n");
  ssize_t length;
  while ((length = read(0, line, sizeof line - 1)) > 0) {
    line[length - 1] = 0;
    printf("job read %s\n", line);
    if (!strcmp(line, "done")) exit(3);
  }
  printf("job read error %d\n", errno);
  exit(4);
}

static int shell(void) {
  int status;
  signal(SIGINT, SIG_IGN);
  signal(SIGTSTP, SIG_IGN);
  signal(SIGTTOU, SIG_IGN);
  signal(SIGTTIN, SIG_IGN);
  printf("shell leads %d %d %d\n", getpgrp() == getpid(), tcgetsid(0) == getsid(0), tcgetpgrp(0) == getpgrp());
  pid_t child = job();
  tcsetpgrp(0, child);
  waitpid(child, &status, WUNTRACED);
  tcsetpgrp(0, getpgrp());
  printf("after Ctrl-Z: %s\n", how(status));
  // In the background it stops as it asks for input.
  kill(-child, SIGCONT);
  waitpid(child, &status, WUNTRACED);
  printf("in the background: %s\n", how(status));
  tcsetpgrp(0, child);
  kill(-child, SIGCONT);
  waitpid(child, &status, WUNTRACED);
  tcsetpgrp(0, getpgrp());
  printf("in the foreground: %s\n", how(status));

  child = job();
  tcsetpgrp(0, child);
  waitpid(child, &status, WUNTRACED);
  tcsetpgrp(0, getpgrp());
  printf("after Ctrl-C: %s\n", how(status));
  return 0;
}

static int spawned(char *self) {
  posix_spawnattr_t attributes;
  posix_spawnattr_init(&attributes);
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETPGROUP);
  pid_t pid;
  char *args[] = { self, "report", 0 };
  int status, error = posix_spawn(&pid, "/proc/self/exe", 0, &attributes, args, environ);
  waitpid(pid, &status, 0);
  printf("own group: %d %s\n", error, how(status));
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSID);
  error = posix_spawn(&pid, "/proc/self/exe", 0, &attributes, args, environ);
  waitpid(pid, &status, 0);
  printf("own session: %d %s\n", error, how(status));
  sigset_t mask;
  sigemptyset(&mask);
  sigaddset(&mask, SIGUSR1);
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSIGMASK);
  posix_spawnattr_setsigmask(&attributes, &mask);
  error = posix_spawn(&pid, "/proc/self/exe", 0, &attributes, args, environ);
  waitpid(pid, &status, 0);
  printf("with a mask: %d %s\n", error, how(status));

  pid = fork();
  if (pid == 0) {
    usleep(100000);
    _exit(0);
  }
  int fd = syscall(SYS_pidfd_open, pid, 0);
  struct pollfd watched = { fd, POLLIN, 0 };
  int before = poll(&watched, 1, 0), after = poll(&watched, 1, 5000);
  printf("pidfd: %d %d %d\n", fd >= 0, before, after);
  siginfo_t info;
  int waited = waitid(P_PIDFD, fd, &info, WEXITED);
  printf("waited by pidfd: %d %d\n", waited, info.si_pid == pid);
  return 0;
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  if (argc > 1 && !strcmp(argv[1], "shell")) return shell();
  if (argc > 1 && !strcmp(argv[1], "spawn")) return spawned(argv[0]);
  if (argc > 1 && !strcmp(argv[1], "report")) {
    sigset_t mask;
    sigprocmask(SIG_BLOCK, 0, &mask);
    return (getpgrp() == getpid()) | (getsid(0) == getpid()) << 1 | sigismember(&mask, SIGUSR1) << 2;
  }
  if (argc > 1 && !strcmp(argv[1], "daemon")) {
    printf("starting\n");
    fflush(stdout);
    if (daemon(1, 1) != 0) return 2;
    usleep(200000);
    printf("daemon runs on: leads its session %d, parent gone %d\n", getsid(0) == getpid(), getppid() == 1);
    return 0;
  }
  return 64;
}
