// builds: asyncify
// A program that holds a stream to the page at descriptor 3, where an earlier library has one of its folders too: what the
// number is, that paths still resolve in the folders, what a child sees, and what closing it leaves there.

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

static const char *why(long result) { return result < 0 ? strerror(errno) : "ok"; }

static int listed(const char *folder) {
  DIR *dir = opendir(folder);
  if (dir == NULL) return 0;
  int found = 0;
  struct dirent *entry;
  while ((entry = readdir(dir)) != NULL) found |= strcmp(entry->d_name, "file") == 0;
  closedir(dir);
  return found;
}

/* A path resolved by the C library's table of folders, absolute and relative. */
static void paths(const char *when) {
  struct stat about;
  int absolute = open("/file", O_RDONLY);
  printf("%s: open %s", when, why(absolute));
  if (absolute >= 0) close(absolute);
  int relative = open("file", O_RDONLY);
  printf(" %s", why(relative));
  if (relative >= 0) close(relative);
  printf(", stat %s", why(stat("/file", &about)));
  printf(" %s", why(stat("file", &about)));
  printf(", readdir %d %d\n", listed("/"), listed("."));
  fflush(stdout);
}

static void stream(const char *when) {
  int flags = fcntl(3, F_GETFL);
  struct stat about;
  int told = fstat(3, &about);
  printf("%s: fd 3 %s, socket %d\n", when, (flags & O_ACCMODE) == O_RDWR ? "O_RDWR" : "not O_RDWR", told == 0 && S_ISSOCK(about.st_mode));
  fflush(stdout);
}

/* Sends back what comes, until the page ends its side. */
static long echo(void) {
  static char bytes[1 << 16];
  long total = 0;
  for (;;) {
    ssize_t got = read(3, bytes, sizeof bytes);
    if (got <= 0) return got < 0 ? -1 : total;
    for (ssize_t at = 0; at < got;) {
      ssize_t put = write(3, bytes + at, got - at);
      if (put < 0) return -1;
      at += put;
    }
    total += got;
  }
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  if (strcmp(what, "child") == 0) {
    stream("child");
    paths("child");
    printf("child: wrote %s\n", why(write(3, "from the child;", 15)));
    return 0;
  }
  stream("program");
  paths("program");
  if (strcmp(what, "echo") == 0) {
    printf("echoed %ld\n", echo());
    return 0;
  }
  if (strcmp(what, "leave") == 0) {
    write(3, "last words", 10);
    return 7;
  }
  pid_t child = fork();
  if (child == 0) {
    char *args[] = {argv[0], "child", 0};
    execv(argv[0], args);
    _exit(127);
  }
  int status = -1;
  waitpid(child, &status, 0);
  printf("child ended %d\n", WEXITSTATUS(status));
  printf("close 3: %s\n", why(close(3)));
  char byte;
  printf("read 3: %s\n", why(read(3, &byte, 1)));
  paths("closed");
  fflush(stdout);
  /* The page's end of the stream has ended; the program goes on. */
  char go[4];
  read(0, go, sizeof go);
  return 0;
}
