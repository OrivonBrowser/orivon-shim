// One program with a case for each thing the socket calls do. Each case prints what it saw, so the same program run by
// `wasmer run --net` and by this host can be read against each other.

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/sendfile.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <unistd.h>
#include <wasi/api.h>

static void say(const char *what, int result) {
  if (result < 0) printf("%s: %s\n", what, strerror(errno));
  else printf("%s: %d\n", what, result);
}

static struct sockaddr_in loopback(int port) {
  struct sockaddr_in a = {0};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  inet_pton(AF_INET, "127.0.0.1", &a.sin_addr);
  return a;
}

static int port_of(int fd) {
  struct sockaddr_in a = {0};
  socklen_t n = sizeof a;
  if (getsockname(fd, (struct sockaddr *)&a, &n) < 0) return -1;
  return ntohs(a.sin_port);
}

static int listener(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a = loopback(0);
  if (bind(fd, (struct sockaddr *)&a, sizeof a) < 0) { perror("bind"); exit(1); }
  if (listen(fd, 4) < 0) { perror("listen"); exit(1); }
  return fd;
}

static int wait_for(int fd, short events) {
  struct pollfd p = {fd, events, 0};
  int n = poll(&p, 1, 3000);
  return n <= 0 ? 0 : p.revents;
}

/* A server and a client in one program over loopback, the client non-blocking. */
static void stream(void) {
  int server = listener();
  struct sockaddr_in a = loopback(port_of(server));
  int client = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0);
  int rc = connect(client, (struct sockaddr *)&a, sizeof a);
  printf("connect: %s\n", rc == 0 ? "done" : strerror(errno));
  printf("writable: %d\n", (wait_for(client, POLLOUT) & POLLOUT) != 0);
  int err = -1;
  socklen_t len = sizeof err;
  getsockopt(client, SOL_SOCKET, SO_ERROR, &err, &len);
  printf("so_error: %d\n", err);
  printf("readable listener: %d\n", (wait_for(server, POLLIN) & POLLIN) != 0);
  struct sockaddr_in peer = {0};
  socklen_t plen = sizeof peer;
  int conn = accept(server, (struct sockaddr *)&peer, &plen);
  printf("accepted: %d\n", conn >= 0);
  printf("peer is the client's port: %d\n", ntohs(peer.sin_port) == port_of(client));
  struct sockaddr_in far = {0};
  socklen_t flen = sizeof far;
  getpeername(client, (struct sockaddr *)&far, &flen);
  printf("getpeername port matches: %d\n", ntohs(far.sin_port) == ntohs(a.sin_port));
  char buf[64];
  ssize_t n = recv(client, buf, sizeof buf, 0);
  printf("early recv: %s\n", n < 0 ? strerror(errno) : "data");
  struct iovec iov[2] = {{"hel", 3}, {"lo world", 8}};
  say("writev", (int)writev(conn, iov, 2));
  wait_for(client, POLLIN);
  say("peek", (int)recv(client, buf, 5, MSG_PEEK));
  n = recv(client, buf, sizeof buf, 0);
  printf("recv: %d %.*s\n", (int)n, (int)n, buf);
  say("send", (int)send(client, "ping", 4, 0));
  say("waitall", (int)recv(conn, buf, 4, MSG_WAITALL));
  say("shutdown write", shutdown(conn, SHUT_WR));
  say("send after shutdown", (int)send(conn, "x", 1, 0));
  wait_for(client, POLLIN);
  say("recv at end", (int)recv(client, buf, sizeof buf, 0));
  say("still sends", (int)send(client, "after", 5, 0));
  n = recv(conn, buf, sizeof buf, 0);
  printf("half closed reads: %d %.*s\n", (int)n, (int)n, buf);
  close(client);
  wait_for(conn, POLLIN);
  say("recv after close", (int)recv(conn, buf, sizeof buf, 0));
  close(conn);
  close(server);
}

static void big(void) {
  int server = listener();
  struct sockaddr_in a = loopback(port_of(server));
  int client = socket(AF_INET, SOCK_STREAM, 0);
  say("connect", connect(client, (struct sockaddr *)&a, sizeof a));
  int conn = accept(server, 0, 0);
  fcntl(client, F_SETFL, O_NONBLOCK);
  static char block[65536];
  long sent = 0;
  for (int i = 0; i < 4096; i++) {
    ssize_t n = send(client, block, sizeof block, 0);
    if (n < 0) { printf("blocked with: %s\n", strerror(errno)); break; }
    sent += n;
  }
  printf("some went: %d, not everything: %d\n", sent > 0, sent < 64L * 1024 * 1024);
  printf("writable now: %d\n", (wait_for(client, POLLOUT) & POLLOUT) != 0);
  long got = 0;
  while (got < sent) {
    ssize_t n = recv(conn, block, sizeof block, 0);
    if (n <= 0) break;
    got += n;
  }
  printf("all arrived: %d\n", got == sent);
  printf("writable again: %d\n", (wait_for(client, POLLOUT) & POLLOUT) != 0);
  close(client);
  close(conn);
  close(server);
}

static void refused(void) {
  struct sockaddr_in a = loopback(1);
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  say("blocking", connect(fd, (struct sockaddr *)&a, sizeof a));
  close(fd);
  fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0);
  int rc = connect(fd, (struct sockaddr *)&a, sizeof a);
  printf("nonblocking: %s\n", rc == 0 ? "done" : strerror(errno));
  int events = wait_for(fd, POLLOUT);
  printf("events: out=%d err=%d\n", (events & POLLOUT) != 0, (events & POLLERR) != 0);
  int err = 0;
  socklen_t len = sizeof err;
  getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len);
  printf("so_error: %s\n", strerror(err));
  getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len);
  printf("so_error again: %d\n", err);
  close(fd);
}

static void udp(void) {
  int one = socket(AF_INET, SOCK_DGRAM, 0), two = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in a = loopback(0);
  say("bind", bind(one, (struct sockaddr *)&a, sizeof a));
  a = loopback(port_of(one));
  say("sendto", (int)sendto(two, "datagram one", 12, 0, (struct sockaddr *)&a, sizeof a));
  say("sendto", (int)sendto(two, "second", 6, 0, (struct sockaddr *)&a, sizeof a));
  printf("readable: %d\n", (wait_for(one, POLLIN) & POLLIN) != 0);
  char buf[64];
  struct sockaddr_in from = {0};
  socklen_t flen = sizeof from;
  say("peek", (int)recvfrom(one, buf, sizeof buf, MSG_PEEK, (struct sockaddr *)&from, &flen));
  struct iovec iov = {buf, 4};
  struct msghdr msg = {0};
  msg.msg_iov = &iov;
  msg.msg_iovlen = 1;
  ssize_t n = recvmsg(one, &msg, 0);
  printf("cut: %d truncated=%d\n", (int)n, (msg.msg_flags & MSG_TRUNC) != 0);
  n = recvfrom(one, buf, sizeof buf, 0, (struct sockaddr *)&from, &flen);
  printf("next: %d %.*s from 127.0.0.1=%d\n", (int)n, (int)n, buf, from.sin_addr.s_addr == a.sin_addr.s_addr);
  say("connect", connect(two, (struct sockaddr *)&a, sizeof a));
  say("send", (int)send(two, "connected", 9, 0));
  say("read", (int)read(one, buf, sizeof buf));
  say("oversize", (int)send(two, malloc(70000), 70000, 0));
  int third = socket(AF_INET, SOCK_DGRAM, 0);
  fcntl(third, F_SETFL, O_NONBLOCK);
  say("nothing", (int)recv(third, buf, sizeof buf, 0));
  struct sockaddr_in peer;
  socklen_t plen = sizeof peer;
  say("unconnected peer", getpeername(one, (struct sockaddr *)&peer, &plen));
}

static void names(void) {
  struct addrinfo hints = {0}, *res = 0;
  hints.ai_family = AF_INET;
  hints.ai_socktype = SOCK_STREAM;
  int rc = getaddrinfo("localhost", "8080", &hints, &res);
  printf("localhost: %d\n", rc);
  for (struct addrinfo *p = res; p; p = p->ai_next) {
    struct sockaddr_in *s = (struct sockaddr_in *)p->ai_addr;
    char text[64];
    inet_ntop(AF_INET, &s->sin_addr, text, sizeof text);
    printf("  %s %d\n", text, ntohs(s->sin_port));
    break;
  }
  rc = getaddrinfo("10.1.2.3", "1", &hints, &res);
  printf("literal: %d\n", rc);
  rc = getaddrinfo("no-such-name.invalid", "1", &hints, &res);
  printf("unknown: %s\n", rc == 0 ? "found" : "failed");
}

static void flag(int fd, int level, int name, const char *label) {
  int on = 1, got = -1;
  socklen_t len = sizeof got;
  say(label, setsockopt(fd, level, name, &on, sizeof on));
  say("  get", getsockopt(fd, level, name, &got, &len));
  printf("  value %d\n", got);
}

static void options(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  flag(fd, SOL_SOCKET, SO_REUSEADDR, "reuseaddr");
  flag(fd, SOL_SOCKET, SO_REUSEPORT, "reuseport");
  flag(fd, SOL_SOCKET, SO_KEEPALIVE, "keepalive");
  flag(fd, IPPROTO_TCP, TCP_NODELAY, "nodelay");
  int size = 100000, got = 0;
  socklen_t len = sizeof got;
  say("rcvbuf", setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &size, sizeof size));
  say("  get", getsockopt(fd, SOL_SOCKET, SO_RCVBUF, &got, &len));
  printf("  value %d\n", got);
  struct timeval tv = {1, 500000}, out = {0};
  len = sizeof out;
  say("rcvtimeo", setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv));
  say("  get", getsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &out, &len));
  printf("  value %lld %lld\n", (long long)out.tv_sec, (long long)out.tv_usec);
  len = sizeof got;
  say("type", getsockopt(fd, SOL_SOCKET, SO_TYPE, &got, &len));
  printf("  value %d\n", got);
  say("acceptconn", getsockopt(fd, SOL_SOCKET, SO_ACCEPTCONN, &got, &len));
  printf("  value %d\n", got);
  say("bad level", setsockopt(fd, 6, 99, &size, sizeof size));
  close(fd);
}

static void timeouts(void) {
  int server = listener();
  struct sockaddr_in a = loopback(port_of(server));
  int client = socket(AF_INET, SOCK_STREAM, 0);
  connect(client, (struct sockaddr *)&a, sizeof a);
  struct timeval tv = {0, 200000};
  setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  char buf[8];
  say("recv", (int)recv(client, buf, sizeof buf, 0));
  setsockopt(server, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  int first = accept(server, 0, 0);
  say("accept the pending", first >= 0);
  close(client);
  close(server);
}

static void errors(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  char buf[8];
  say("accept without listen", accept(fd, 0, 0));
  struct sockaddr_in peer;
  socklen_t len = sizeof peer;
  say("getpeername", getpeername(fd, (struct sockaddr *)&peer, &len));
  say("recv unconnected", (int)recv(fd, buf, sizeof buf, 0));
  say("send unconnected", (int)send(fd, "a", 1, 0));
  say("shutdown unconnected", shutdown(fd, SHUT_RDWR));
  say("not a socket", listen(1, 1));
  int udp_fd = socket(AF_INET, SOCK_DGRAM, 0);
  say("listen udp", listen(udp_fd, 1));
  struct ip_mreq m = {0};
  inet_pton(AF_INET, "239.1.1.1", &m.imr_multiaddr);
  say("join", __wasi_sock_join_multicast_v4(udp_fd, (__wasi_addr_ip4_t *)&m.imr_multiaddr, (__wasi_addr_ip4_t *)&m.imr_interface));
  int unix_fd = socket(AF_UNIX, SOCK_STREAM, 0);
  printf("unix socket: %d\n", unix_fd >= 0);
  struct sockaddr_un_probe { unsigned short family; char path[20]; } u = {AF_UNIX, "/tmp/x"};
  say("unix bind", bind(unix_fd, (struct sockaddr *)&u, sizeof u));
}

/* What the port looks like in memory, which decides how the C library reads it. */
static void raw(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a = loopback(0x1234);
  say("bind", bind(fd, (struct sockaddr *)&a, sizeof a));
  __wasi_addr_port_t out;
  say("local", __wasi_sock_addr_local(fd, &out));
  unsigned char *p = (unsigned char *)&out;
  for (int i = 0; i < 8; i++) printf("%02x ", p[i]);
  printf("\nport %d\n", port_of(fd));
}

static void v6(void) {
  int fd = socket(AF_INET6, SOCK_STREAM, 0);
  struct sockaddr_in6 a = {0};
  a.sin6_family = AF_INET6;
  inet_pton(AF_INET6, "::1", &a.sin6_addr);
  say("bind", bind(fd, (struct sockaddr *)&a, sizeof a));
  say("listen", listen(fd, 1));
  socklen_t len = sizeof a;
  getsockname(fd, (struct sockaddr *)&a, &len);
  int c = socket(AF_INET6, SOCK_STREAM, 0);
  say("connect", connect(c, (struct sockaddr *)&a, sizeof a));
  int conn = accept(fd, 0, 0);
  say("send", (int)send(conn, "six", 3, 0));
  char buf[8];
  say("recv", (int)recv(c, buf, sizeof buf, 0));
}

static void file(const char *path) {
  int in = open(path, O_CREAT | O_RDWR | O_TRUNC, 0600);
  write(in, "0123456789", 10);
  int server = listener();
  struct sockaddr_in a = loopback(port_of(server));
  int client = socket(AF_INET, SOCK_STREAM, 0);
  connect(client, (struct sockaddr *)&a, sizeof a);
  int conn = accept(server, 0, 0);
  off_t offset = 2;
  say("sendfile", (int)sendfile(client, in, &offset, 5));
  char buf[16];
  ssize_t n = recv(conn, buf, sizeof buf, MSG_WAITALL > 0 ? 0 : 0);
  printf("got %d %.*s\n", (int)n, (int)n, buf);
}

/* A peer that has closed: the next write is taken and lost, the one after fails. Then two sockets on one UDP port, the
   address no stream reaches, and a receive that waits for all it asked. */
static void edges(void) {
  int server = listener();
  struct sockaddr_in a = loopback(port_of(server));
  int client = socket(AF_INET, SOCK_STREAM, 0);
  connect(client, (struct sockaddr *)&a, sizeof a);
  int conn = accept(server, 0, 0);
  send(client, "abc", 3, 0);
  send(client, "def", 3, 0);
  char buf[16];
  say("waitall", (int)recv(conn, buf, 6, MSG_WAITALL));
  close(conn);
  usleep(100000);
  say("first write after close", (int)send(client, "x", 1, 0));
  usleep(100000);
  int n = (int)send(client, "y", 1, 0);
  printf("second write fails: %d\n", n < 0);

  int one = socket(AF_INET, SOCK_DGRAM, 0), two = socket(AF_INET, SOCK_DGRAM, 0), on = 1;
  setsockopt(one, SOL_SOCKET, SO_REUSEPORT, &on, sizeof on);
  setsockopt(two, SOL_SOCKET, SO_REUSEPORT, &on, sizeof on);
  struct sockaddr_in any = loopback(0);
  say("bind one", bind(one, (struct sockaddr *)&any, sizeof any));
  any = loopback(port_of(one));
  say("bind two", bind(two, (struct sockaddr *)&any, sizeof any));

  struct sockaddr_in all = loopback(9);
  all.sin_addr.s_addr = htonl(INADDR_BROADCAST);
  int b = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0);
  say("broadcast connect", connect(b, (struct sockaddr *)&all, sizeof all));
}

/* A server meant for others: it listens on every address. */
static void anyserver(void) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a = loopback(0);
  a.sin_addr.s_addr = htonl(INADDR_ANY);
  say("bind", bind(fd, (struct sockaddr *)&a, sizeof a));
  say("listen", listen(fd, 1));
}

/* Connects to a server outside the program, says ping, and prints what comes back until the end. */
static void client(int port) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in a = loopback(port);
  say("connect", connect(fd, (struct sockaddr *)&a, sizeof a));
  say("send", (int)send(fd, "ping", 4, 0));
  char buf[64];
  for (;;) {
    ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n < 0) { printf("recv: %s\n", strerror(errno)); break; }
    if (n == 0) { puts("end"); break; }
    printf("got %.*s\n", (int)n, buf);
  }
  close(fd);
}

/* Listens on a port it prints, and answers one outside client. */
static void server(void) {
  int fd = listener();
  printf("port %d\n", port_of(fd));
  fflush(stdout);
  int conn = accept(fd, 0, 0);
  char buf[64];
  ssize_t n = recv(conn, buf, sizeof buf, 0);
  printf("heard %.*s\n", (int)n, buf);
  send(conn, "pong", 4, 0);
  close(conn);
  close(fd);
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  // A send that may not go on is asked for its errno, as servers do.
  signal(SIGPIPE, SIG_IGN);
  const char *which = argc > 1 ? argv[1] : "";
  if (!strcmp(which, "stream")) stream();
  else if (!strcmp(which, "big")) big();
  else if (!strcmp(which, "refused")) refused();
  else if (!strcmp(which, "udp")) udp();
  else if (!strcmp(which, "names")) names();
  else if (!strcmp(which, "options")) options();
  else if (!strcmp(which, "timeouts")) timeouts();
  else if (!strcmp(which, "errors")) errors();
  else if (!strcmp(which, "raw")) raw();
  else if (!strcmp(which, "v6")) v6();
  else if (!strcmp(which, "edges")) edges();
  else if (!strcmp(which, "anyserver")) anyserver();
  else if (!strcmp(which, "client")) client(atoi(argv[2]));
  else if (!strcmp(which, "server")) server();
  else if (!strcmp(which, "file")) file(argc > 2 ? argv[2] : "f");
  else { puts("no such case"); return 2; }
  return 0;
}
