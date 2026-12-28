// builds: exceptions asyncify dynamic
// A client of the server the page serves at a Unix socket path (page-sockets.test.ts plays the server): a memfd passed
// before and after it is mapped, grown, mapped twice and forked; a pipe each way; files the server sends; many messages
// with files; a buffer unmapped before the server read it, a file only written; and a server that never takes.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define PATH "/run/user/1000/wayland-0"
#define STEP (64 * 1024)

static int sock;

static void fail(const char *what) { printf("failed: %s: %s\n", what, strerror(errno)); exit(1); }

static void say(const char *text, const int *fds, int count) {
  struct iovec iov = {(void *)text, strlen(text)};
  union { char bytes[CMSG_SPACE(4 * sizeof(int))]; struct cmsghdr align; } control;
  struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1};
  if (count) {
    memset(&control, 0, sizeof control);
    message.msg_control = control.bytes;
    message.msg_controllen = CMSG_SPACE(count * sizeof(int));
    struct cmsghdr *head = CMSG_FIRSTHDR(&message);
    head->cmsg_level = SOL_SOCKET;
    head->cmsg_type = SCM_RIGHTS;
    head->cmsg_len = CMSG_LEN(count * sizeof(int));
    memcpy(CMSG_DATA(head), fds, count * sizeof(int));
  }
  if (sendmsg(sock, &message, MSG_NOSIGNAL) != (ssize_t)strlen(text)) fail("sendmsg");
}

// The server's answer, and the files that came with it.
static int hear(char *text, size_t room, int *fds, int most) {
  struct iovec iov = {text, room - 1};
  union { char bytes[CMSG_SPACE(4 * sizeof(int))]; struct cmsghdr align; } control;
  struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof control.bytes};
  ssize_t got = recvmsg(sock, &message, 0);
  if (got < 0) fail("recvmsg");
  text[got] = 0;
  int count = 0;
  for (struct cmsghdr *head = CMSG_FIRSTHDR(&message); head; head = CMSG_NXTHDR(&message, head)) {
    int here = (head->cmsg_len - CMSG_LEN(0)) / sizeof(int);
    for (int i = 0; i < here && count < most; i++) memcpy(&fds[count++], CMSG_DATA(head) + i * sizeof(int), sizeof(int));
  }
  return count;
}

static void expect(const char *wanted) {
  char text[64];
  hear(text, sizeof text, 0, 0);
  if (strcmp(text, wanted)) { printf("failed: heard %s, not %s\n", text, wanted); exit(1); }
}

static void memory_file(void) {
  int fd = memfd_create("pool", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, STEP)) fail("memfd");
  if (pwrite(fd, "written first", 13, 100) != 13) fail("pwrite");
  say("passed unmapped", &fd, 1);
  expect("seen");
  char *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map == MAP_FAILED) fail("mmap");
  printf("mapped, holds: %s\n", map + 100);
  strcpy(map, "through memory");
  say("mapped", 0, 0);
  expect("seen");
  if (ftruncate(fd, 4 * STEP)) fail("grow");
  map = mremap(map, STEP, 4 * STEP, MREMAP_MAYMOVE);
  if (map == MAP_FAILED) fail("mremap");
  printf("grown, holds: %s, %s\n", map, map + 100);
  strcpy(map + 3 * STEP, "at the end");
  say("grown", 0, 0);
  expect("seen");
  char *again = mmap(0, STEP, PROT_READ, MAP_SHARED, fd, 3 * STEP);
  if (again == MAP_FAILED) fail("second mapping");
  strcpy(map + 3 * STEP, "seen twice");
  printf("second mapping reads: %s\n", again);
  char back[32] = "";
  if (pread(fd, back, 10, 3 * STEP) != 10) fail("pread");
  printf("read of the file: %s\n", back);
  if (pwrite(fd, "by write", 9, 200) != 9) fail("pwrite mapped");
  printf("memory after write: %s\n", map + 200);
  fflush(stdout);
#ifndef __wasm_exception_handling__
  pid_t child = fork();
  if (child == 0) {
    printf("child has: %s\n", map);
    strcpy(map, "the child's");
    exit(0);
  }
  if (child < 0 || waitpid(child, 0, 0) != child) fail("fork");
  printf("parent keeps: %s\n", map);
#endif
  if (munmap(again, STEP) || munmap(map, 4 * STEP)) fail("munmap");
  char kept[32] = "";
  if (pread(fd, kept, 14, 0) != 14) fail("pread after");
  printf("after unmapping the file holds: %s\n", kept);
  say("unmapped", 0, 0);
  expect("seen");
  close(fd);
}

static void pipes(void) {
  int out[2], in[2];
  if (pipe(out) || pipe(in)) fail("pipe");
  // The server reads what is written here, and writes what is read there.
  say("read this", &out[0], 1);
  close(out[0]);
  say("write here", &in[1], 1);
  close(in[1]);
  if (write(out[1], "from the program", 16) != 16) fail("write");
  close(out[1]);
  char text[64] = "";
  size_t got = 0;
  for (ssize_t n; (n = read(in[0], text + got, sizeof text - 1 - got)) > 0;) got += n;
  printf("pipe in: %s\n", text);
  close(in[0]);
  expect("piped");
}

static void sent_files(void) {
  int fds[4];
  char text[64];
  say("send me files", 0, 0);
  int count = hear(text, sizeof text, fds, 4);
  if (count != 3) { printf("failed: %d files\n", count); exit(1); }
  struct stat about;
  if (fstat(fds[0], &about)) fail("fstat");
  int seals = fcntl(fds[0], F_GET_SEALS);
  char *map = mmap(0, about.st_size, PROT_READ, MAP_PRIVATE, fds[0], 0);
  if (map == MAP_FAILED) fail("mmap private");
  printf("sent memfd: %.*s, sealed %d\n", (int)about.st_size, map, (seals & F_SEAL_WRITE) != 0);
  char line[64] = "";
  for (ssize_t n, got = 0; (n = read(fds[1], line + got, sizeof line - 1 - got)) > 0;) got += n;
  printf("sent pipe read: %s\n", line);
  if (write(fds[2], "into the server", 15) != 15) fail("write sent");
  for (int i = 0; i < 3; i++) close(fds[i]);
  expect("done");
}

static void many(void) {
  char text[32];
  for (int i = 0; i < 1000; i++) {
    int fd = memfd_create("one", MFD_CLOEXEC);
    if (fd < 0 || write(fd, &i, sizeof i) != sizeof i) fail("memfd many");
    say("one", &fd, 1);
    close(fd);
  }
  say("counted?", 0, 0);
  hear(text, sizeof text, 0, 0);
  printf("server counted: %s\n", text);
}

static double now(int clock) {
  struct timespec at;
  clock_gettime(clock, &at);
  return at.tv_sec * 1e6 + at.tv_nsec / 1e3;
}

static int ascending(const void *a, const void *b) { double d = *(const double *)a - *(const double *)b; return (d > 0) - (d < 0); }

// Draws, hands the buffer over and takes it back at once, as a program that resizes does: the server still sees what was drawn.
static void gone(void) {
  int fd = memfd_create("gone", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, STEP)) fail("memfd gone");
  char *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map == MAP_FAILED) fail("mmap gone");
  strcpy(map, "drawn and gone");
  say("drawn", &fd, 1);
  if (munmap(map, STEP)) fail("munmap gone");
  char *next = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (next == MAP_FAILED) fail("mmap next");
  memset(next, 'x', STEP);
  expect("seen");
  say("look again", 0, 0);
  expect("seen");
  if (munmap(next, STEP)) fail("munmap next");
  // A pool that grows by unmapping and mapping longer, as libwayland-cursor's does.
  if (ftruncate(fd, 2 * STEP)) fail("grow gone");
  map = mmap(0, 2 * STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map == MAP_FAILED) fail("mmap longer");
  printf("mapped longer, holds: %s\n", map);
  fflush(stdout);
  if (munmap(map, 2 * STEP)) fail("munmap longer");
#ifndef __wasm_exception_handling__
  fflush(stdout);
  pid_t child = fork();
  if (child == 0) {
    char *mine = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (mine == MAP_FAILED) _exit(1);
    strcpy(mine, "the child's last");
    _exit(0);
  }
  int status;
  if (child < 0 || waitpid(child, &status, 0) != child || status) fail("fork gone");
  say("after the child", 0, 0);
  expect("seen");
#endif
  say("let go", 0, 0);
  expect("seen");
  close(fd);
}

static void only_written(void) {
  int fd = memfd_create("written", MFD_CLOEXEC);
  if (fd < 0 || pwrite(fd, "never mapped", 12, 70000) != 12) fail("memfd written");
  say("written only", &fd, 1);
  expect("seen");
  close(fd);
}

// A question that makes no sense ends the connection it is about, and no other.
static void bad_read(void) {
  struct sockaddr_un address = {.sun_family = AF_UNIX, .sun_path = PATH};
  int before = sock, fd = memfd_create("bad", MFD_CLOEXEC);
  sock = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (fd < 0 || connect(sock, (struct sockaddr *)&address, sizeof address)) fail("connect again");
  say("ask too much", &fd, 1);
  char text[8];
  printf("bad read: %s\n", recv(sock, text, sizeof text, 0) == 0 ? "closed" : "not closed");
  close(sock);
  close(fd);
  sock = before;
}

// What `munmap` of a drawn buffer of `megabytes` costs, the server told `held` ("keep": it holds the file, "one": it released it).
static void unmap_cost(int megabytes, int rounds, const char *held) {
  size_t size = (size_t)megabytes << 20;
  static double took[64];
  if (rounds > 64) rounds = 64;
  for (int i = 0; i < rounds; i++) {
    int fd = memfd_create("cost", MFD_CLOEXEC);
    if (fd < 0 || ftruncate(fd, size)) fail("memfd cost");
    char *map = mmap(0, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (map == MAP_FAILED) fail("mmap cost");
    memset(map, i, size);
    say(held, &fd, 1);
    // The server's answer to a release is on its way before the buffer goes.
    say("counted?", 0, 0);
    char text[16];
    hear(text, sizeof text, 0, 0);
    double start = now(CLOCK_MONOTONIC);
    if (munmap(map, size)) fail("munmap cost");
    took[i] = now(CLOCK_MONOTONIC) - start;
    close(fd);
  }
  qsort(took, rounds, sizeof *took, ascending);
  printf("munmap of %d MB, %s, %d times: median %.0f us, 90th %.0f us\n", megabytes, held, rounds, took[rounds / 2], took[rounds * 9 / 10]);
}

static void never_taken(void) {
  static char block[32 * 1024];
  if (fcntl(sock, F_SETFL, O_NONBLOCK)) fail("nonblock");
  size_t went = 0;
  ssize_t n;
  while ((n = send(sock, block, sizeof block, MSG_NOSIGNAL)) > 0 && went < 4 * 1024 * 1024) went += n;
  printf("held after %zu KiB: %s\n", went / 1024, n < 0 && errno == EAGAIN ? "EAGAIN" : "not held");
  struct pollfd writable = {sock, POLLOUT, 0};
  printf("poll while held: %d\n", poll(&writable, 1, 50));
  if (send(sock, "take", 4, MSG_NOSIGNAL) != -1) fail("send while held");
}

// Round trips of 64 bytes, with a passed memfd where asked. The server writes back how long the bytes took to reach it.
static void echo(int rounds, int with_file) {
  static double trip[20000], there[20000];
  double bytes[8] = {0};
  int fd = with_file ? memfd_create("echo", 0) : -1;
  if (rounds > 20000) rounds = 20000;
  for (int i = 0; i < rounds; i++) {
    double start = now(CLOCK_MONOTONIC);
    bytes[0] = now(CLOCK_REALTIME);
    struct iovec iov = {bytes, 64};
    union { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control = {0};
    struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1};
    if (fd >= 0) {
      message.msg_control = control.bytes;
      message.msg_controllen = sizeof control.bytes;
      struct cmsghdr *head = CMSG_FIRSTHDR(&message);
      head->cmsg_level = SOL_SOCKET;
      head->cmsg_type = SCM_RIGHTS;
      head->cmsg_len = CMSG_LEN(sizeof(int));
      memcpy(CMSG_DATA(head), &fd, sizeof(int));
    }
    if (sendmsg(sock, &message, 0) != 64) fail("send");
    for (int got = 0; got < 64;) {
      ssize_t n = recv(sock, (char *)bytes + got, 64 - got, 0);
      if (n <= 0) fail("recv");
      got += n;
    }
    trip[i] = now(CLOCK_MONOTONIC) - start;
    there[i] = bytes[0];
  }
  qsort(trip, rounds, sizeof *trip, ascending);
  qsort(there, rounds, sizeof *there, ascending);
  printf("%d round trips of 64 bytes%s: median %.0f us, 90th %.0f us; sendmsg to data: median %.0f us, 90th %.0f us\n",
         rounds, with_file ? " with a file" : "", trip[rounds / 2], trip[rounds * 9 / 10], there[rounds / 2], there[rounds * 9 / 10]);
}

int main(int argc, char **argv) {
  struct sockaddr_un address = {.sun_family = AF_UNIX, .sun_path = PATH};
  struct stat about;
  if (stat(PATH, &about)) fail("stat");
  printf("path is a socket: %d\n", S_ISSOCK(about.st_mode));
  sock = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (connect(sock, (struct sockaddr *)&address, sizeof address)) fail("connect");
  if (argc > 2 && !strcmp(argv[1], "echo")) {
    echo(atoi(argv[2]), argc > 3);
    return 0;
  }
  if (argc > 2 && !strcmp(argv[1], "unmap")) {
    unmap_cost(atoi(argv[2]), 32, argc > 3 ? argv[3] : "keep");
    return 0;
  }
  memory_file();
  pipes();
  sent_files();
  many();
  gone();
  only_written();
  bad_read();
  never_taken();
  return 0;
}
