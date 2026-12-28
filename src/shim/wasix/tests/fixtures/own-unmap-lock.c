// builds: exceptions
// A thread unmaps a memfd that a server of the page holds and is behind on: it waits for the server, and meanwhile
// another thread's mmap goes through (page-unmap.test.ts plays a server that never takes).
#define _GNU_SOURCE
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <time.h>
#include <unistd.h>

#define PATH "/run/user/1000/wayland-0"
#define STEP (64 * 1024)

static atomic_int unmapping;

static void fail(const char *what) { perror(what); exit(1); }

static long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static void *other(void *none) {
  while (!atomic_load(&unmapping)) usleep(1000);
  usleep(10000);
  long start = now_ms();
  void *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (map == MAP_FAILED || munmap(map, STEP)) fail("the other mapping");
  *(long *)none = now_ms() - start;
  return 0;
}

int main(void) {
  int sock = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un at = {.sun_family = AF_UNIX};
  strcpy(at.sun_path, PATH);
  if (connect(sock, (struct sockaddr *)&at, sizeof at)) fail("connect");
  int fd = memfd_create("pool", MFD_CLOEXEC);
  if (fd < 0 || ftruncate(fd, STEP)) fail("memfd");
  char *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map == MAP_FAILED) fail("mmap");
  strcpy(map, "drawn");

  char byte = 'x';
  struct iovec iov = {&byte, 1};
  union { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control;
  memset(&control, 0, sizeof control);
  struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof control.bytes};
  struct cmsghdr *head = CMSG_FIRSTHDR(&message);
  head->cmsg_level = SOL_SOCKET;
  head->cmsg_type = SCM_RIGHTS;
  head->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(head), &fd, sizeof fd);
  if (sendmsg(sock, &message, 0) != 1) fail("sendmsg");

  long elapsed = -1;
  pthread_t thread;
  if (pthread_create(&thread, 0, other, &elapsed)) fail("thread");
  long start = now_ms();
  atomic_store(&unmapping, 1);
  if (munmap(map, STEP)) fail("munmap");
  long waited = now_ms() - start;
  pthread_join(thread, 0);
  printf("the unmapping thread waited for the server: %s\n", waited >= 80 ? "yes" : "no");
  printf("another thread's mmap waited for it too: %s\n", elapsed >= 50 ? "yes" : "no");
  return 0;
}
