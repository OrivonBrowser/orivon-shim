// builds: exceptions
// An IPv4 address on an IPv6 socket is written ::ffff:a.b.c.d, and reaches what the IPv4 address reaches.
// `mapped-addresses <server> <client>`: each 4 or 6, the family of the sockets that serve and of those that ask. An IPv6
// socket here names every address the long way, and prints what it is told without the `::ffff:` it must begin with. So
// every pair prints the same, and a Linux without IPv6 can say what: `4 4`.
// `only` asks an IPv6 socket that takes no IPv4 (IPV6_V6ONLY). `outside <address> <port>` asks for one address, by TCP,
// by UDP and by connected UDP, on sockets of the family it is written in.

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

typedef union { struct sockaddr any; struct sockaddr_in four; struct sockaddr_in6 six; } address;

static address at(int family, const char *text, int port) {
  address a;
  char mapped[80];
  memset(&a, 0, sizeof a);
  a.any.sa_family = family;
  if (family == AF_INET) {
    a.four.sin_port = htons(port);
    inet_pton(AF_INET, text, &a.four.sin_addr);
    return a;
  }
  a.six.sin6_port = htons(port);
  snprintf(mapped, sizeof mapped, "%s%s", strchr(text, ':') ? "" : "::ffff:", text);
  inet_pton(AF_INET6, mapped, &a.six.sin6_addr);
  return a;
}

static socklen_t size(int family) { return family == AF_INET ? sizeof(struct sockaddr_in) : sizeof(struct sockaddr_in6); }
static int port(const address *a) { return ntohs(a->any.sa_family == AF_INET ? a->four.sin_port : a->six.sin6_port); }

/** The address, which on an IPv6 socket has to be a mapped one. */
static const char *name(int family, const address *a) {
  static char text[4][64];
  static int turn;
  char *out = text[turn++ % 4];
  if (a->any.sa_family != family) { snprintf(out, 64, "(family %d)", a->any.sa_family); return out; }
  if (family == AF_INET) return inet_ntop(AF_INET, &a->four.sin_addr, out, 64);
  inet_ntop(AF_INET6, &a->six.sin6_addr, out, 64);
  if (!strncmp(out, "::ffff:", 7)) return out + 7;
  static char odd[80];
  snprintf(odd, sizeof odd, "(not mapped) %s", out);
  return odd;
}

static const char *how(long result) {
  static char text[4][64];
  static int turn;
  char *out = text[turn++ % 4];
  if (result >= 0) snprintf(out, 64, "%ld", result);
  else snprintf(out, 64, "%s", errno == EADDRINUSE ? "EADDRINUSE" : errno == EADDRNOTAVAIL ? "EADDRNOTAVAIL" : errno == ECONNREFUSED ? "ECONNREFUSED"
    : errno == ENETUNREACH ? "ENETUNREACH" : errno == EINVAL ? "EINVAL" : errno == EACCES ? "EACCES" : errno == EAFNOSUPPORT ? "EAFNOSUPPORT" : strerror(errno));
  return out;
}

static address own(int s) { address a; socklen_t z = sizeof a; memset(&a, 0, sizeof a); if (getsockname(s, &a.any, &z)) perror("getsockname"); return a; }
static address peer(int s) { address a; socklen_t z = sizeof a; memset(&a, 0, sizeof a); if (getpeername(s, &a.any, &z)) perror("getpeername"); return a; }

static int bound(int family, int type, const char *text, int number, const char *what) {
  int s = socket(family, type, 0);
  address a = at(family, text, number);
  int r = bind(s, &a.any, size(family));
  if (what) printf("%s: bind %s", what, how(r));
  a = own(s);
  if (what && !r) printf(" at %s, port %s", name(family, &a), number ? (port(&a) == number ? "as asked" : "another") : port(&a) ? "given" : "none");
  if (what) puts("");
  return s;
}

static void streams(int sf, int cf, const char *here, const char *to) {
  printf("-- stream, server at %s, asked at %s\n", here, to);
  int s = bound(sf, SOCK_STREAM, here, 0, "server"), one = 1;
  address a = own(s);
  int number = port(&a);
  printf("listen %s\n", how(listen(s, 5)));
  int again = bound(cf, SOCK_STREAM, here, number, "the same port, by the other family");
  close(again);
  int c = socket(cf, SOCK_STREAM, 0);
  setsockopt(c, IPPROTO_TCP, 1, &one, sizeof one);
  address where = at(cf, to, number);
  printf("connect %s\n", how(connect(c, &where.any, size(cf))));
  address p = peer(c), o = own(c);
  printf("the client is %s, its peer %s, the port %s\n", name(cf, &o), name(cf, &p), port(&p) == number ? "right" : "wrong");
  address from;
  socklen_t z = sizeof from;
  int t = accept(s, &from.any, &z);
  printf("accept %s from %s, size %s, the port %s\n", t < 0 ? how(t) : "ok", name(sf, &from), z == size(sf) ? "right" : "wrong", port(&from) == port(&o) ? "right" : "wrong");
  p = peer(t); o = own(t);
  printf("the server's end is %s, its peer %s\n", name(sf, &o), name(sf, &p));
  char data[16] = "";
  write(c, "ask", 3);
  read(t, data, sizeof data);
  write(t, "answer", 6);
  printf("heard %s, ", data);
  memset(data, 0, sizeof data);
  read(c, data, sizeof data);
  printf("and %s\n", data);
  close(t); close(c); close(s);
  c = socket(cf, SOCK_STREAM, 0);
  printf("connect once it is closed %s\n", how(connect(c, &where.any, size(cf))));
  close(c);
}

/** One datagram with where it was sent to. */
static void told(int family, int s) {
  char data[16] = "", control[128];
  address from;
  struct iovec part = { data, sizeof data };
  struct msghdr m = { .msg_name = &from, .msg_namelen = sizeof from, .msg_iov = &part, .msg_iovlen = 1, .msg_control = control, .msg_controllen = sizeof control };
  memset(&from, 0, sizeof from);
  long n = recvmsg(s, &m, 0);
  printf("heard %s: %s from %s", how(n), data, name(family, &from));
  for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) {
    address to = { .any.sa_family = family };
    if (family == AF_INET && c->cmsg_type == IP_PKTINFO) {
      struct in_pktinfo info;
      memcpy(&info, CMSG_DATA(c), sizeof info);
      to.four.sin_addr = info.ipi_addr;
      printf(", sent to %s on card %d", name(family, &to), info.ipi_ifindex);
    } else if (family == AF_INET6 && c->cmsg_type == IPV6_PKTINFO && c->cmsg_len == CMSG_LEN(sizeof(struct in6_pktinfo))) {
      struct in6_pktinfo info;
      memcpy(&info, CMSG_DATA(c), sizeof info);
      to.six.sin6_addr = info.ipi6_addr;
      printf(", sent to %s on card %d", name(family, &to), info.ipi6_ifindex);
    } else printf(", something of level %d, type %d, length %d", c->cmsg_level, c->cmsg_type, (int)c->cmsg_len);
  }
  puts("");
}

static void datagrams(int sf, int cf, const char *here, const char *to) {
  printf("-- datagrams, server at %s, asked at %s\n", here, to);
  int s = bound(sf, SOCK_DGRAM, here, 0, "server"), one = 1;
  if (sf == AF_INET) setsockopt(s, IPPROTO_IP, IP_PKTINFO, &one, sizeof one);
  else setsockopt(s, IPPROTO_IPV6, IPV6_RECVPKTINFO, &one, sizeof one);
  address a = own(s);
  int number = port(&a);
  close(bound(cf, SOCK_DGRAM, here, number, "the same port, by the other family"));
  int c = bound(cf, SOCK_DGRAM, "127.0.0.1", 0, "client");
  address where = at(cf, to, number), asker = own(c);
  printf("sendto %s\n", how(sendto(c, "ask", 3, 0, &where.any, size(cf))));
  told(sf, s);
  address back = at(sf, "127.0.0.1", port(&asker));
  printf("sendto %s\n", how(sendto(s, "answer", 6, 0, &back.any, size(sf))));
  char data[16] = "";
  address from;
  socklen_t z = sizeof from;
  memset(&from, 0, sizeof from);
  long n = recvfrom(c, data, sizeof data, 0, &from.any, &z);
  printf("heard %s: %s from %s, the port %s\n", how(n), data, name(cf, &from), port(&from) == number ? "right" : "wrong");
  close(c);

  c = socket(cf, SOCK_DGRAM, 0);
  printf("connect %s\n", how(connect(c, &where.any, size(cf))));
  address p = peer(c), o = own(c);
  printf("the client is %s, its peer %s\n", name(cf, &o), name(cf, &p));
  printf("send %s\n", how(send(c, "more", 4, 0)));
  told(sf, s);
  back = at(sf, "127.0.0.1", port(&o));
  sendto(s, "again", 5, 0, &back.any, size(sf));
  memset(data, 0, sizeof data);
  printf("heard %s", how(recv(c, data, sizeof data, 0)));
  printf(": %s\n", data);
  close(c); close(s);
}

static void only(void) {
  for (int type = SOCK_STREAM; type <= SOCK_DGRAM; type++) {
    int one = 1, s = socket(AF_INET6, type, 0);
    setsockopt(s, IPPROTO_IPV6, IPV6_V6ONLY, &one, sizeof one);
    address a = at(AF_INET6, "127.0.0.1", 0), to = at(AF_INET6, "127.0.0.1", 9);
    printf("%s: bind %s", type == SOCK_STREAM ? "stream" : "datagram", how(bind(s, &a.any, sizeof a.six)));
    printf(", connect %s", how(connect(s, &to.any, sizeof to.six)));
    if (type == SOCK_DGRAM) printf(", sendto %s", how(sendto(s, "ask", 3, 0, &to.any, sizeof to.six)));
    puts("");
    close(s);
  }
}

static void outside(const char *text, int number) {
  int family = strchr(text, ':') ? AF_INET6 : AF_INET;
  address to = at(family, text, number);
  int s = socket(family, SOCK_STREAM, 0);
  printf("connect %s\n", how(connect(s, &to.any, size(family))));
  s = socket(family, SOCK_DGRAM, 0);
  printf("sendto %s", how(sendto(s, "ask", 3, 0, &to.any, size(family))));
  usleep(50000);
  printf(", and again %s\n", how(sendto(s, "ask", 3, 0, &to.any, size(family))));
  s = socket(family, SOCK_DGRAM, 0);
  printf("connected %s", how(connect(s, &to.any, size(family))));
  printf(", send %s", how(send(s, "ask", 3, 0)));
  usleep(50000);
  printf(", and again %s\n", how(send(s, "ask", 3, 0)));
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  if (argc > 3 && !strcmp(argv[1], "outside")) { outside(argv[2], atoi(argv[3])); return 0; }
  if (argc > 1 && !strcmp(argv[1], "only")) { only(); return 0; }
  int sf = argc > 1 && *argv[1] == '6' ? AF_INET6 : AF_INET, cf = argc > 2 && *argv[2] == '6' ? AF_INET6 : AF_INET;
  streams(sf, cf, "127.0.0.1", "127.0.0.1");
  streams(sf, cf, "0.0.0.0", "127.0.0.1");
  streams(sf, cf, "0.0.0.0", "0.0.0.0");
  datagrams(sf, cf, "127.0.0.1", "127.0.0.1");
  datagrams(sf, cf, "0.0.0.0", "127.0.0.1");
  return 0;
}
