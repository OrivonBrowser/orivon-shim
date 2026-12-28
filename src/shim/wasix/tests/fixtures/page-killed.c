// builds: asyncify
// A program killed while it passes files to the server at a socket path (page-killed.test.ts plays the server): a child
// passes a memfd it has mapped, then a pipe end, over and over; its parent kills it after a moment that differs each time.
#define _GNU_SOURCE
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define STEP (64 * 1024)
#define ROUNDS 12

static void pass(int sock, const char *text, int fd) {
  struct iovec iov = {(void *)text, strlen(text)};
  union { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control = {0};
  struct msghdr message = {.msg_iov = &iov, .msg_iovlen = 1, .msg_control = control.bytes, .msg_controllen = sizeof control.bytes};
  struct cmsghdr *head = CMSG_FIRSTHDR(&message);
  head->cmsg_level = SOL_SOCKET;
  head->cmsg_type = SCM_RIGHTS;
  head->cmsg_len = CMSG_LEN(sizeof(int));
  memcpy(CMSG_DATA(head), &fd, sizeof fd);
  if (sendmsg(sock, &message, MSG_NOSIGNAL) < 0) { perror("sendmsg"); _exit(1); }
}

static void child(void) {
  int sock = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un to = {.sun_family = AF_UNIX, .sun_path = "/run/user/1000/wayland-0"};
  if (connect(sock, (struct sockaddr *)&to, sizeof to)) { perror("connect"); _exit(1); }
  for (;;) {
    int fd = memfd_create("pool", MFD_CLOEXEC), ends[2];
    if (fd < 0 || ftruncate(fd, STEP) || pipe(ends)) { perror("files"); _exit(1); }
    char *map = mmap(0, STEP, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    strcpy(map, "drawn");
    pass(sock, "memory", fd);
    munmap(map, STEP);
    close(fd);
    pass(sock, "pipe", ends[0]);
    close(ends[0]);
    write(ends[1], "said", 4);
    close(ends[1]);
  }
}

int main(void) {
  for (int round = 0; round < ROUNDS; round++) {
    pid_t pid = fork();
    if (pid == 0) child();
    struct timespec moment = {0, (20 + 7 * round) * 1000000L};
    nanosleep(&moment, 0);
    kill(pid, SIGKILL);
    int status;
    waitpid(pid, &status, 0);
    if (!WIFSIGNALED(status)) printf("round %d: ended by itself\n", round);
  }
  puts("done");
}
