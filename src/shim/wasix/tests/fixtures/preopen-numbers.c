// builds: published
// What a program does with the numbers of the folders it started with, and with a program that cannot be run.

#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

static const char *why(long result) { return result < 0 ? strerror(errno) : "ok"; }

/* A path resolved by the C library's table of folders, absolute and relative. */
static void paths(const char *when) {
  int absolute = open("/file", O_RDONLY);
  printf("%s: absolute %s", when, why(absolute));
  if (absolute >= 0) close(absolute);
  int relative = open("file", O_RDONLY);
  printf(", relative %s\n", why(relative));
  if (relative >= 0) close(relative);
  fflush(stdout);
}

static void readFrom(int fd) {
  char text[8] = {0};
  ssize_t got = read(fd, text, 5);
  printf("read %d: %s %.*s\n", fd, why(got), got > 0 ? (int)got : 0, text);
  fflush(stdout);
}

static int spawnSelf(const char *self, const char *what) {
  char *args[] = {(char *)self, (char *)what, 0};
  pid_t child;
  int result = posix_spawn(&child, self, 0, 0, args, environ);
  if (result == 0) waitpid(child, &result, 0);
  return result;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  if (strcmp(what, "inherited") == 0) {
    readFrom(3);
    paths("in a child");
  } else if (strcmp(what, "preopens") == 0) {
    int file = open("/file", O_RDONLY);
    for (int fd = 3; fd <= 5; fd++) {
      printf("dup2 onto %d: %s\n", fd, why(dup2(file, fd)));
      lseek(file, 0, SEEK_SET);
      readFrom(fd);
      paths("held");
    }
    close(file);
    lseek(3, 0, SEEK_SET);
    spawnSelf(argv[0], "inherited");
    for (int fd = 3; fd <= 5; fd++) {
      printf("close %d: %s\n", fd, why(close(fd)));
      readFrom(fd);
    }
    paths("closed");
    int next = open("/file", O_RDONLY);
    printf("next file above the folders: %s\n", next > 5 ? "yes" : "no");
  } else if (strcmp(what, "broken") == 0) {
    char *args[] = {"/cut.wasm", 0};
    pid_t child;
    int result = posix_spawn(&child, "/cut.wasm", 0, 0, args, environ);
    printf("posix_spawn: %s\n", result == 0 ? "started" : strerror(result));
    execv("/cut.wasm", args);
    printf("execv: %s\n", strerror(errno));
  }
  return 0;
}
