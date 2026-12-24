// The TTL of a datagram as UDX sends one: set, send, set back, with the sends still waiting to leave.

#include <arpa/inet.h>
#include <netinet/in.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <wasi/api_wasix.h>

static void ttl(int fd, int value) {
  printf("set %d: %d\n", value, __wasi_sock_set_opt_size((__wasi_fd_t)fd, __WASI_SOCK_OPTION_TTL, (__wasi_filesize_t)value));
}

static unsigned long long read_ttl(int fd) {
  __wasi_filesize_t value = 0;
  __wasi_sock_get_opt_size((__wasi_fd_t)fd, __WASI_SOCK_OPTION_TTL, &value);
  return value;
}

int main(void) {
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(9) };
  inet_pton(AF_INET, "192.0.2.1", &to.sin_addr);
  const char *one = "a";
  printf("reads %llu\n", read_ttl(fd));
  sendto(fd, one, 1, 0, (struct sockaddr *)&to, sizeof to);
  ttl(fd, 5);
  sendto(fd, one, 1, 0, (struct sockaddr *)&to, sizeof to);
  ttl(fd, 64);
  sendto(fd, one, 1, 0, (struct sockaddr *)&to, sizeof to);
  ttl(fd, 0);
  sendto(fd, one, 1, 0, (struct sockaddr *)&to, sizeof to);
  printf("sent\n");
  fflush(stdout);
  close(fd);
  return 0;
}
