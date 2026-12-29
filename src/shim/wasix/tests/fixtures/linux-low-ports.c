// Whether a port under the one `ip_unprivileged_port_start` names is refused, and one from there on is not.
#include <arpa/inet.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int binds(int port) {
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  int fd = socket(AF_INET, SOCK_STREAM, 0), r = bind(fd, (struct sockaddr *)&a, sizeof a) ? errno : 0;
  close(fd);
  return r;
}

int main(void) {
  int first = -1;
  FILE *f = fopen("/proc/sys/net/ipv4/ip_unprivileged_port_start", "r");
  if (!f || fscanf(f, "%d", &first) != 1) return puts("no setting"), 1;
  printf("port 1 as the setting says: %d\n", binds(1) == (first > 1 ? EACCES : 0));
  printf("port 1023 as the setting says: %d\n", binds(1023) == (first > 1023 ? EACCES : 0));
  printf("port 40123: %s\n", strerror(binds(40123)));
  return 0;
}
