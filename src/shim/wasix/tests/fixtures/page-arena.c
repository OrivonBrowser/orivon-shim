// builds: exceptions
// A program that has the arena anyway (it can reach `shm_open`) passes a memfd to the page's server: the views the server
// is told of are the arena's (page-sockets.test.ts).
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

#define STEP (64 * 1024)

static int sock;

static void say(const char *text, int fd) {
  struct iovec iov = {(void *)text, strlen(text)};
  union { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control;
  struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1};
  if (fd >= 0) {
    memset(&control, 0, sizeof control);
    message.msg_control = control.bytes;
    message.msg_controllen = sizeof control.bytes;
    struct cmsghdr *head = CMSG_FIRSTHDR(&message);
    head->cmsg_level = SOL_SOCKET;
    head->cmsg_type = SCM_RIGHTS;
    head->cmsg_len = CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(head), &fd, sizeof(int));
  }
  char back[16];
  if (sendmsg(sock, &message, 0) < 0 || recv(sock, back, sizeof back, 0) <= 0) exit(2);
}

int main(int argc, char **argv) {
  struct sockaddr_un address = {.sun_family = AF_UNIX, .sun_path = "/run/user/1000/wayland-0"};
  sock = socket(AF_UNIX, SOCK_STREAM, 0);
  if (connect(sock, (struct sockaddr *)&address, sizeof address)) return 1;
  if (argc > 5) shm_unlink(argv[1]);
  int fd = memfd_create("pool", 0);
  if (ftruncate(fd, STEP)) return 1;
  char *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map == MAP_FAILED) return 1;
  strcpy(map, "in the arena");
  say("mapped", fd);
  if (ftruncate(fd, 2 * STEP)) return 1;
  map = mremap(map, STEP, 2 * STEP, MREMAP_MAYMOVE);
  if (map == MAP_FAILED) return 1;
  strcpy(map + STEP, "further on");
  say("grown", -1);
  if (munmap(map, 2 * STEP)) return 1;
  say("unmapped", -1);
  puts("done");
  return 0;
}
