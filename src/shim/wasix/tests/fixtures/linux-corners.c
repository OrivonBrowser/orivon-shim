// builds: asyncify
// Corners of calls that have their own files elsewhere, each printing what the same source prints on Linux.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static const char *err(long result) {
  return result >= 0 ? "ok" : errno == ENOENT ? "ENOENT" : errno == EBADF ? "EBADF" : errno == EINVAL ? "EINVAL" : errno == EPERM ? "EPERM"
    : errno == EXDEV ? "EXDEV" : errno == ECONNREFUSED ? "ECONNREFUSED" : errno == ECONNABORTED ? "ECONNABORTED"
    : errno == EINPROGRESS ? "EINPROGRESS" : "other";
}

static void folder(void) {
  mkdir("a", 0700);
  mkdir("a/b", 0700);
  chdir("a/b");
  printf("rename %s\n", err(rename("../../a", "../../z")));
  int fd = open("new", O_CREAT | O_WRONLY, 0600);
  printf("create after %s\n", err(fd));
  char buf[256];
  printf("named %s\n", strstr(getcwd(buf, sizeof buf), "/z/b") ? "anew" : "as before");
  if (fork() == 0) {
    printf("child renames %s\n", err(rename("../../z", "../../y")));
    _exit(0);
  }
  wait(0);
  printf("parent finds it %s\n", err(access("new", F_OK)));
  unlink("new");
  printf("remove it %s\n", err(rmdir("../b")));
  printf("cwd of a removed folder %s\n", err(getcwd(buf, sizeof buf) ? 0 : -1));
}

static void times(void) {
  close(open("old", O_CREAT | O_WRONLY, 0600));
  struct timespec before[2] = { { -1, 500000000 }, { -100, 1 } };
  utimensat(AT_FDCWD, "old", before, 0);
  struct stat st;
  stat("old", &st);
  printf("%lld.%09ld %lld.%09ld\n", (long long)st.st_atim.tv_sec, st.st_atim.tv_nsec, (long long)st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
  int path = open("old", O_PATH);
  printf("accept O_PATH %s\n", err(accept(path, 0, 0)));
  printf("from proc %s\n", err(linkat(AT_FDCWD, "/proc/self/status", AT_FDCWD, "linked", 0)));
}

static void sockets(void) {
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  socklen_t length = sizeof to;
  int spare = socket(AF_INET, SOCK_STREAM, 0);
  bind(spare, (struct sockaddr *)&to, sizeof to);
  getsockname(spare, (struct sockaddr *)&to, &length);
  close(spare);
  int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0);
  for (int round = 0; round < 2; round++) {
    printf("connect %s\n", err(connect(fd, (struct sockaddr *)&to, sizeof to)));
    struct pollfd p = { fd, POLLOUT, 0 };
    poll(&p, 1, 2000);
    if (round) {
      int error = 0;
      socklen_t size = sizeof error;
      getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &size);
    }
    printf("again %s\n", err(connect(fd, (struct sockaddr *)&to, sizeof to)));
  }
}

static void sizes(void) {
  int ends[2];
  pipe(ends);
  printf("past 2^31 %s\n", err(fcntl(ends[1], F_SETPIPE_SZ, 0x80000001ul)));
  printf("past the limit %s\n", err(fcntl(ends[1], F_SETPIPE_SZ, 1 << 30)));
  syscall(SYS_ioprio_set, 1, 0, 2 << 13 | 3);
  printf("of the group %ld\n", syscall(SYS_ioprio_get, 2, 0) >> 13);
  printf("real time %s\n", err(syscall(SYS_ioprio_set, 1, 0, 1 << 13)));
}

static void events(void) {
  int fd = inotify_init1(IN_NONBLOCK);
  close(open("watched", O_CREAT | O_WRONLY, 0600));
  inotify_add_watch(fd, "watched", IN_ACCESS | IN_ATTRIB);
  int file = open("watched", O_RDWR);
  write(file, "1", 1);
  unlink("watched");
  char byte, path[64], line[256];
  pread(file, &byte, 1, 0);
  fchmod(file, 0400);
  static char buffer[1024] __attribute__((aligned(8)));
  int length = read(fd, buffer, sizeof buffer);
  for (char *at = buffer; at < buffer + length;) {
    struct inotify_event *event = (struct inotify_event *)at;
    printf("event %x\n", event->mask);
    at += sizeof *event + event->len;
  }
  snprintf(path, sizeof path, "/proc/self/fdinfo/%d", fd);
  FILE *f = fopen(path, "r");
  unsigned wd, ino, dev, mask;
  while (f && fgets(line, sizeof line, f))
    if (sscanf(line, "inotify wd:%x ino:%x sdev:%x mask:%x", &wd, &ino, &dev, &mask) == 4) printf("watch %x mask %x\n", wd, mask);
}

static int ready[2], back[2];

static char state(void) {
  char buf[512] = { 0 };
  FILE *f = fopen("/proc/self/stat", "r");
  fread(buf, 1, sizeof buf - 1, f);
  fclose(f);
  return strrchr(buf, ')')[2];
}

static void *asks(void *unused) {
  usleep(200000);
  printf("while the first thread waits %c\n", state());
  write(ready[1], "x", 1);
  return 0;
}

static int own(void *word) {
  printf("cloned with %s\n", (char *)word);
  return 7;
}

static void threads(void) {
  pipe(ready);
  pthread_t thread;
  pthread_create(&thread, 0, asks, 0);
  char byte;
  read(ready[0], &byte, 1);
  pthread_join(thread, 0);
  static char stack[65536];
  int status;
  pid_t child = clone(own, stack + sizeof stack, CLONE_VFORK | SIGCHLD, "a word");
  waitpid(child, &status, 0);
  printf("exit %d\n", WEXITSTATUS(status));
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  chdir("/tmp");
  const char *which = argv[1];
  if (!strcmp(which, "folder")) folder();
  else if (!strcmp(which, "times")) times();
  else if (!strcmp(which, "sockets")) sockets();
  else if (!strcmp(which, "sizes")) sizes();
  else if (!strcmp(which, "events")) events();
  else threads();
  return 0;
}
