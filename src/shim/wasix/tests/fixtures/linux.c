// builds: asyncify
// Record locks and flock between descriptors and processes. The same file built for Linux, against its own fcntl and
// flock, prints the same lines, which is what the test holds this host to (built and run in an empty folder):
//
//   cc -o linux-locks linux.c && ./linux-locks > linux-expected

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <unistd.h>

#ifdef __wasm__
#include <stdint.h>
#include "orivon.h"
// What this C library does not have yet, over the host call, with Linux's numbers.
#define F_GETLK 5
#define F_SETLK 6
#define F_SETLKW 7
#define F_RDLCK 0
#define F_WRLCK 1
#define F_UNLCK 2
#define F_OFD_GETLK 36
#define F_OFD_SETLK 37
#define F_OFD_SETLKW 38
static int lock_control(int fd, int command, struct flock *lock) {
  return (int)orivon_call(25, fd, command, (long long)(uintptr_t)lock);
}
int flock(int fd, int operation) { return (int)orivon_call(32, fd, operation, 0); }
#else
#define lock_control fcntl
#endif

static const char *error_name(int number) {
  if (number == EAGAIN) return "EAGAIN";
  if (number == EBADF) return "EBADF";
  if (number == EINVAL) return "EINVAL";
  if (number == EINTR) return "EINTR";
  if (number == EDEADLK) return "EDEADLK";
  return strerror(number);
}

static void said(const char *what, int result) {
  printf("%s: %s\n", what, result == 0 ? "ok" : error_name(errno));
}

static int set(int fd, int command, int type, int whence, long long start, long long length) {
  struct flock lock = { .l_type = type, .l_whence = whence, .l_start = start, .l_len = length };
  return lock_control(fd, command, &lock);
}

// What stands in the way of a lock of `type` on these bytes.
static void ask(const char *what, int fd, int command, int type, long long start, long long length, pid_t other) {
  struct flock lock = { .l_type = type, .l_whence = SEEK_SET, .l_start = start, .l_len = length };
  if (lock_control(fd, command, &lock) != 0) {
    said(what, -1);
    return;
  }
  if (lock.l_type == F_UNLCK) {
    printf("%s: free\n", what);
    return;
  }
  const char *by = lock.l_pid == -1 ? "a description" : lock.l_pid == other ? "the other process" : "someone else";
  printf("%s: %s %lld %lld by %s\n", what, lock.l_type == F_RDLCK ? "read" : "write", (long long)lock.l_start, (long long)lock.l_len, by);
}

static int file(int flags) {
  int fd = open("lockfile", flags | O_CREAT, 0600);
  if (fd < 0) {
    perror("lockfile");
    exit(2);
  }
  return fd;
}

static void ranges(void) {
  int a = file(O_RDWR), b = file(O_RDWR);
  said("write 0-100", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 0, 100));
  ask("the whole", b, F_OFD_GETLK, F_RDLCK, 50, 10, 0);
  said("unlock 20-30", set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 20, 10));
  ask("split, before", b, F_OFD_GETLK, F_WRLCK, 0, 100, 0);
  ask("split, the hole", b, F_OFD_GETLK, F_WRLCK, 20, 10, 0);
  ask("split, after", b, F_OFD_GETLK, F_WRLCK, 25, 50, 0);
  said("write 20-30", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 20, 10));
  ask("joined", b, F_OFD_GETLK, F_WRLCK, 50, 1, 0);
  said("read 40-50", set(a, F_OFD_SETLK, F_RDLCK, SEEK_SET, 40, 10));
  ask("downgraded, a reader", b, F_OFD_GETLK, F_RDLCK, 45, 1, 0);
  ask("downgraded, a writer", b, F_OFD_GETLK, F_WRLCK, 45, 1, 0);
  said("another writes there", set(b, F_OFD_SETLK, F_WRLCK, SEEK_SET, 45, 1));
  said("another reads there", set(b, F_OFD_SETLK, F_RDLCK, SEEK_SET, 45, 1));
  set(b, F_OFD_SETLK, F_UNLCK, SEEK_SET, 0, 0);
  said("unlock all", set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 0, 0));
  said("write to the end", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 1000, 0));
  ask("far past the end", b, F_OFD_GETLK, F_RDLCK, 1 << 30, 1, 0);
  set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 0, 0);
  said("a length backwards", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 30, -10));
  ask("backwards", b, F_OFD_GETLK, F_WRLCK, 0, 0, 0);
  set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 0, 0);
  if (ftruncate(a, 0) != 0 || write(a, "0123456789", 10) != 10) exit(2);
  said("from the position", set(a, F_OFD_SETLK, F_WRLCK, SEEK_CUR, -2, 4));
  ask("position", b, F_OFD_GETLK, F_WRLCK, 0, 0, 0);
  set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 0, 0);
  said("from the end", set(a, F_OFD_SETLK, F_WRLCK, SEEK_END, -3, 0));
  ask("end", b, F_OFD_GETLK, F_WRLCK, 0, 0, 0);
  said("before the start", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, -1, 1));
  said("an unknown whence", set(a, F_OFD_SETLK, F_WRLCK, 9, 0, 1));
  int readable = file(O_RDONLY);
  said("write through a reader", set(readable, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
  said("no such descriptor", set(99, F_SETLK, F_RDLCK, SEEK_SET, 0, 1));
  close(readable);
  close(a);
  close(b);
}

static void owners(void) {
  int a = file(O_RDWR), b = file(O_RDWR);
  said("process write", set(a, F_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  said("the same process again", set(b, F_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  said("its own description", set(b, F_OFD_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  close(file(O_RDONLY));
  said("after any close of the file", set(b, F_OFD_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  int copy = dup(b);
  close(b);
  said("the description lives on in a copy", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  close(copy);
  said("and goes with the last", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  close(a);
}

static void whole_files(void) {
  int a = file(O_RDWR), b = file(O_RDWR);
  said("flock exclusive", flock(a, LOCK_EX));
  said("flock again", flock(a, LOCK_EX));
  said("another flock", flock(b, LOCK_SH | LOCK_NB));
  said("fcntl does not see it", set(b, F_SETLK, F_WRLCK, SEEK_SET, 0, 0));
  set(b, F_SETLK, F_UNLCK, SEEK_SET, 0, 0);
  said("downgrade", flock(a, LOCK_SH));
  said("two readers", flock(b, LOCK_SH | LOCK_NB));
  said("upgrade past a reader", flock(a, LOCK_EX | LOCK_NB));
  said("the old lock is gone", flock(b, LOCK_EX | LOCK_NB));
  said("unlock", flock(b, LOCK_UN));
  said("free", flock(a, LOCK_EX | LOCK_NB));
  int copy = dup(a);
  close(a);
  said("held by a copy", flock(b, LOCK_EX | LOCK_NB));
  close(copy);
  said("gone with the last", flock(b, LOCK_EX | LOCK_NB));
  said("no such operation", flock(b, 0));
  close(b);
}

static void tell(int fd) {
  if (write(fd, "x", 1) != 1) _exit(3);
}

static void hear(int fd) {
  char byte;
  if (read(fd, &byte, 1) != 1) exit(3);
}

static void ended(const char *what, pid_t child) {
  int status;
  waitpid(child, &status, 0);
  if (WIFSIGNALED(status)) printf("%s: signal %d\n", what, WTERMSIG(status));
  else printf("%s: exit %d\n", what, WEXITSTATUS(status));
}

static int running(pid_t child) {
  usleep(150000);
  return waitpid(child, NULL, WNOHANG) == 0;
}

static void caught(int signal) {}

static void forked(void) {
  int a = file(O_RDWR);
  pid_t parent = getpid();
  said("parent process lock", set(a, F_SETLK, F_WRLCK, SEEK_SET, 0, 10));
  said("parent description lock", set(a, F_OFD_SETLK, F_WRLCK, SEEK_SET, 20, 10));
  pid_t child = fork();
  if (child == 0) {
    int b = file(O_RDWR);
    ask("child sees the process lock", b, F_GETLK, F_WRLCK, 0, 10, parent);
    said("child does not own it", set(a, F_SETLK, F_WRLCK, SEEK_SET, 0, 10));
    said("child shares the description", set(a, F_OFD_SETLK, F_UNLCK, SEEK_SET, 20, 10));
    _exit(0);
  }
  ended("child", child);
  int b = file(O_RDWR);
  ask("unlocked by the child", b, F_OFD_GETLK, F_WRLCK, 20, 10, 0);
  close(b);
  close(a);
}

// One holds the lock, the next waits for it, and goes on when the first is killed.
static void killed(const char *what, int whole) {
  int up[2];
  if (pipe(up) != 0) exit(2);
  pid_t holder = fork();
  if (holder == 0) {
    int fd = file(O_RDWR);
    said("holder", whole ? flock(fd, LOCK_EX) : set(fd, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
    tell(up[1]);
    for (;;) sleep(1);
  }
  hear(up[0]);
  int fd = file(O_RDWR);
  said("without waiting", whole ? flock(fd, LOCK_EX | LOCK_NB) : set(fd, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
  pid_t waiter = fork();
  if (waiter == 0) {
    int own = file(O_RDWR);
    _exit((whole ? flock(own, LOCK_EX) : set(own, F_SETLKW, F_WRLCK, SEEK_SET, 0, 1)) == 0 ? 0 : errno);
  }
  printf("the second waits: %d\n", running(waiter));
  kill(holder, SIGKILL);
  ended("holder", holder);
  ended(what, waiter);
  close(fd);
  close(up[0]);
  close(up[1]);
}

static void interrupted(void) {
  int a = file(O_RDWR), up[2];
  if (pipe(up) != 0) exit(2);
  said("held", set(a, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
  pid_t waiter = fork();
  if (waiter == 0) {
    struct sigaction action = { .sa_handler = caught };
    sigaction(SIGUSR1, &action, NULL);
    tell(up[1]);
    said("a signal ends the wait", set(a, F_SETLKW, F_WRLCK, SEEK_SET, 0, 1));
    _exit(0);
  }
  hear(up[0]);
  printf("it waits: %d\n", running(waiter));
  // Again until it has ended: one that arrives before the wait begins ends nothing.
  int status;
  while (waitpid(waiter, &status, WNOHANG) == 0) {
    kill(waiter, SIGUSR1);
    usleep(20000);
  }
  printf("waiter: exit %d\n", WEXITSTATUS(status));
  close(a);
  close(up[0]);
  close(up[1]);
}

static void cycle(void) {
  int a = file(O_RDWR), up[2];
  if (pipe(up) != 0) exit(2);
  said("first byte", set(a, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
  pid_t child = fork();
  if (child == 0) {
    said("second byte", set(a, F_SETLK, F_WRLCK, SEEK_SET, 1, 1));
    tell(up[1]);
    _exit(set(a, F_SETLKW, F_WRLCK, SEEK_SET, 0, 1) == 0 ? 0 : errno);
  }
  hear(up[0]);
  // Only a child that waits already makes a cycle, and nothing outside tells that it does: time is given to it.
  usleep(500000);
  printf("it waits: %d\n", running(child));
  said("parent asks for the second", set(a, F_SETLKW, F_WRLCK, SEEK_SET, 1, 1));
  said("unlock the first", set(a, F_SETLK, F_UNLCK, SEEK_SET, 0, 1));
  ended("child, once the first byte is free", child);
  close(a);
  close(up[0]);
  close(up[1]);
}

// The program a process becomes keeps its record locks, except on a file one of whose descriptors `exec` closed.
static void after_exec(int ready) {
  tell(ready);
  for (;;) sleep(1);
}

static void replaced(void) {
  int up[2];
  if (pipe(up) != 0) exit(2);
  int probe = file(O_RDWR);
  pid_t child = fork();
  if (child == 0) {
    int kept = file(O_RDWR);
    int dropped = open("other", O_RDWR | O_CREAT, 0600);
    int closing = open("other", O_RDWR | O_CLOEXEC);
    said("locks before exec", set(kept, F_SETLK, F_WRLCK, SEEK_SET, 0, 1) || set(dropped, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
    char number[12];
    snprintf(number, sizeof number, "%d", up[1]);
    execl("/proc/self/exe", "linux", "after-exec", number, (char *)NULL);
    said("exec", -1);
    _exit(1);
  }
  hear(up[0]);
  ask("kept across exec", probe, F_GETLK, F_WRLCK, 0, 1, child);
  int other = open("other", O_RDWR);
  ask("closed by exec", other, F_GETLK, F_WRLCK, 0, 1, child);
  kill(child, SIGKILL);
  ended("replaced", child);
  close(other);
  close(probe);
  close(up[0]);
  close(up[1]);
}

// One side of a lock two programs that share no kernel want.
static void beside(const char *mode) {
  int fd = file(O_RDWR);
  char byte;
  if (strcmp(mode, "hold") == 0) {
    said("holds", set(fd, F_SETLK, F_WRLCK, SEEK_SET, 0, 1));
    // Until the input ends.
    while (read(0, &byte, 1) > 0) {}
  } else if (strcmp(mode, "try") == 0) {
    said("other bytes", set(fd, F_SETLK, F_WRLCK, SEEK_SET, 100, 1));
    said("flock", flock(fd, LOCK_SH | LOCK_NB));
    ask("probe", fd, F_GETLK, F_RDLCK, 100, 1, 0);
  } else {
    printf("asks\n");
    said("waited", set(fd, F_SETLKW, F_WRLCK, SEEK_SET, 100, 1));
  }
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (argc > 2) after_exec(atoi(argv[2]));
  if (argc > 1) {
    beside(argv[1]);
    return 0;
  }
  ranges();
  owners();
  whole_files();
  forked();
  killed("record lock after the kill", 0);
  killed("flock after the kill", 1);
  interrupted();
  cycle();
  replaced();
  return 0;
}
