// An IPv6 UDP socket at `::` speaks IPv4 too, naming its peers `::ffff:a.b.c.d`; with IPV6_V6ONLY it does not.

#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static struct sockaddr_in6 six(const char *address, unsigned short port) {
  struct sockaddr_in6 at = { .sin6_family = AF_INET6, .sin6_port = port };
  inet_pton(AF_INET6, address, &at.sin6_addr);
  return at;
}

static int bound(int only) {
  int fd = socket(AF_INET6, SOCK_DGRAM, 0);
  if (only) setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
  struct sockaddr_in6 any = six("::", 0);
  printf("bind %d\n", bind(fd, (struct sockaddr *)&any, sizeof any));
  return fd;
}

static void sent(const char *what, int fd, struct sockaddr_in6 to) {
  errno = 0;
  long n = sendto(fd, "ask", 3, 0, (struct sockaddr *)&to, sizeof to);
  printf("%s: %ld %s\n", what, n, n < 0 ? (errno == ENETUNREACH ? "ENETUNREACH" : strerror(errno)) : "");
}

int main(void) {
  char data[16], name[64];
  int both = bound(0);

  // To an IPv4 socket of the same program, and back.
  int four = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in at = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  socklen_t size = sizeof at;
  bind(four, (struct sockaddr *)&at, sizeof at);
  getsockname(four, (struct sockaddr *)&at, &size);
  sent("mapped, inside", both, six("::ffff:127.0.0.1", at.sin_port));
  struct sockaddr_in asker;
  size = sizeof asker;
  long n = recvfrom(four, data, sizeof data, 0, (struct sockaddr *)&asker, &size);
  printf("IPv4 got %ld from %s\n", n, inet_ntoa(asker.sin_addr));
  sendto(four, "answer", 6, 0, (struct sockaddr *)&asker, sizeof asker);
  struct sockaddr_in6 from;
  size = sizeof from;
  n = recvfrom(both, data, sizeof data, 0, (struct sockaddr *)&from, &size);
  printf("IPv6 got %ld from %s, its port %d\n", n, inet_ntop(AF_INET6, &from.sin6_addr, name, sizeof name), from.sin6_port == at.sin_port);

  sent("mapped, outside", both, six("::ffff:192.0.2.1", htons(9)));
  sent("IPv6, outside", both, six("2001:db8::1", htons(9)));
  sent("mapped, IPv6 only", bound(1), six("::ffff:192.0.2.1", htons(9)));
  fflush(stdout);
  return 0;
}
