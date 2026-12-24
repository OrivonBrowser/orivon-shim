// builds: exceptions
// The same locks through the C library's own fcntl, flock and lockf, between a program and one it spawns. It needs a C
// library that has them, as every fixture here (scripts/wasix-fixtures.mjs says which). What Linux prints for this source is
// beside it:
//
//   cc -o libc-locks libc-locks.c && ./libc-locks > libc-locks-expected

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static const char *error_name(int number) {
  if (number == EAGAIN) return "EAGAIN";
  if (number == EACCES) return "EACCES";
  return strerror(number);
}

static void said(const char *what, int result) {
  printf("%s: %s\n", what, result == 0 ? "ok" : error_name(errno));
}

static int file(void) {
  int fd = open("lockfile", O_RDWR | O_CREAT, 0600);
  if (fd < 0) exit(2);
  return fd;
}

static int record(int fd, int command, int type, off_t start) {
  struct flock lock = { .l_type = type, .l_whence = SEEK_SET, .l_start = start, .l_len = 1 };
  return fcntl(fd, command, &lock);
}

static int child(const char *mode) {
  int fd = file();
  if (strcmp(mode, "try") == 0) {
    said("child lockf", lockf(fd, F_TLOCK, 1));
    said("child lockf test", lockf(fd, F_TEST, 1));
    said("child fcntl", record(fd, F_SETLK, F_WRLCK, 0));
    said("child flock", flock(fd, LOCK_EX | LOCK_NB));
    struct flock lock = { .l_type = F_WRLCK, .l_whence = SEEK_SET };
    said("child asks", fcntl(fd, F_GETLK, &lock));
    printf("in the way: %s by its parent: %d\n", lock.l_type == F_WRLCK ? "write" : "other", lock.l_pid == getppid());
  } else {
    // Said by the parent: the two would otherwise write at the same time.
    return record(fd, F_SETLKW, F_WRLCK, 0) == 0 ? 0 : 1;
  }
  return 0;
}

static pid_t spawn(char *program, char *mode) {
  char *arguments[] = { program, mode, NULL };
  pid_t pid;
  if (posix_spawn(&pid, program, NULL, NULL, arguments, environ) != 0) exit(3);
  return pid;
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (argc > 1) return child(argv[1]);
  int fd = file();
  said("lockf", lockf(fd, F_LOCK, 1));
  said("flock", flock(fd, LOCK_EX));
  waitpid(spawn(argv[0], "try"), NULL, 0);
  int other = file();
  said("description lock beside the process's", record(other, F_OFD_SETLK, F_WRLCK, 10));
  said("another description on it", record(fd, F_OFD_SETLK, F_WRLCK, 10));
  said("flock from another description", flock(other, LOCK_SH | LOCK_NB));
  pid_t waiter = spawn(argv[0], "wait");
  usleep(200000);
  printf("it waits: %d\n", waitpid(waiter, NULL, WNOHANG) == 0);
  said("unlock", lockf(fd, F_ULOCK, 1));
  int status;
  waitpid(waiter, &status, 0);
  printf("child waited: exit %d\n", WEXITSTATUS(status));
  return 0;
}
