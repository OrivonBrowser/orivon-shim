// builds: exceptions
// What a UDP socket holds unread: a limit of bytes, as on Linux, not of datagrams. A program sends to its own socket and
// reads afterwards; what did not fit was dropped, and nothing says so.

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

// How many of `count` datagrams of `size` bytes are there to read, with SO_RCVBUF at `buffer` where that is not 0.
static int held(int count, int size, int buffer) {
  static char data[65536];
  struct sockaddr_in here = { .sin_family = AF_INET };
  socklen_t length = sizeof here;
  here.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  if (fd < 0 || bind(fd, (struct sockaddr *)&here, sizeof here) != 0) exit(2);
  if (getsockname(fd, (struct sockaddr *)&here, &length) != 0) exit(2);
  if (buffer != 0 && setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buffer, sizeof buffer) != 0) exit(2);
  for (int i = 0; i < count; i++) {
    if (sendto(fd, data, size, 0, (struct sockaddr *)&here, sizeof here) != size) exit(3);
  }
  if (fcntl(fd, F_SETFL, O_NONBLOCK) != 0) exit(2);
  int got = 0;
  while (recv(fd, data, sizeof data, 0) == size) got++;
  close(fd);
  return got;
}

int main(void) {
  printf("small ones: %d of 1041\n", held(1041, 24, 0));
  printf("a larger buffer: %d of 500\n", held(500, 1000, 1 << 20));
  int empty = held(10000, 0, 4096);
  printf("empty ones are bounded: %d\n", empty > 0 && empty <= 64);
  printf("a buffer past the ceiling: %d of 5000\n", held(5000, 1000, 1 << 30));
  return 0;
}
