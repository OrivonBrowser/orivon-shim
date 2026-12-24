// Numbers written where a program means a name: open()'s flags, fcntl's commands, shutdown()'s argument, the socket flags.
// Built with the system's compiler on Linux it prints what Linux answers.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/socket.h>
#include <unistd.h>

int main(void) {
  char c;
  close(open("f", 1 | 64 | 512, 0600));
  int fd = open("f", 2);
  printf("flags &3=%d reads=%d writes=%d\n", fcntl(fd, 3) & 3, read(fd, &c, 1) >= 0, write(fd, "x", 1) == 1);
  fd = open("f", 1);
  printf("write only reads=%d\n", read(fd, &c, 1) >= 0);
  printf("dup at %d\n", fcntl(fd, 0, 30));

  int ends[2];
  socketpair(AF_UNIX, SOCK_STREAM | 2048, 0, ends);
  printf("nonblock %d\n", !!(fcntl(ends[0], 3) & 2048));
  write(ends[1], "a", 1);
  printf("shutdown 0: %d\n", shutdown(ends[0], 0));
  long first = recv(ends[0], &c, 1, 0), then = recv(ends[0], &c, 1, 0);
  printf("reads %ld %ld writes %ld\n", first, then, (long)send(ends[0], "b", 1, MSG_NOSIGNAL));
  printf("shutdown 1: %d\n", shutdown(ends[0], 1));
  int sent = send(ends[0], "b", 1, MSG_NOSIGNAL);
  printf("writes %d %s\n", sent, errno == EPIPE ? "EPIPE" : "?");
  return 0;
}
