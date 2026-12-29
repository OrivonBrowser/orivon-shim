// The two ends of a connection inside one program: the address a client bound is the one its server sees, and what either
// end finds after the other shut, closed or reset it. Built for the system with `cc`, it prints the text beside it.

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

static void check(int ok, const char *what) {
  if (ok) return;
  printf("%s: %s\n", what, strerror(errno));
  _exit(1);
}

static struct sockaddr_in at(const char *address, int port) {
  struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(port) };
  inet_pton(AF_INET, address, &a.sin_addr);
  return a;
}

static void addresses(void) {
  static const char *const from[] = { "127.0.0.1", "127.0.0.2", "0.0.0.0", "127.9.8.7" };
  int server = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in here = at("127.0.0.1", 0), peer;
  socklen_t size = sizeof here;
  check(bind(server, (struct sockaddr *)&here, size) == 0 && listen(server, 8) == 0, "listen");
  getsockname(server, (struct sockaddr *)&here, &size);
  for (int i = 0; i < 4; i++) {
    int client = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in bound = at(from[i], 0);
    check(bind(client, (struct sockaddr *)&bound, sizeof bound) == 0, "bind");
    size = sizeof bound;
    getsockname(client, (struct sockaddr *)&bound, &size);
    int port = bound.sin_port;
    check(connect(client, (struct sockaddr *)&here, sizeof here) == 0, "connect");
    size = sizeof peer;
    int accepted = accept(server, (struct sockaddr *)&peer, &size);
    check(accepted >= 0, "accept");
    size = sizeof bound;
    getsockname(client, (struct sockaddr *)&bound, &size);
    char seen[32], own[32];
    inet_ntop(AF_INET, &peer.sin_addr, seen, sizeof seen);
    inet_ntop(AF_INET, &bound.sin_addr, own, sizeof own);
    printf("bound to %s: the server sees %s, the client %s, the port is kept %d\n", from[i], seen, own, port == bound.sin_port && port == peer.sin_port);
    close(accepted);
    close(client);
  }
  close(server);
}

static int ends[2];

/** A new pair: ends[0] connected, ends[1] accepted. */
static void pair(void) {
  int server = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in here = at("127.0.0.1", 0);
  socklen_t size = sizeof here;
  check(bind(server, (struct sockaddr *)&here, size) == 0 && listen(server, 1) == 0, "listen");
  getsockname(server, (struct sockaddr *)&here, &size);
  ends[0] = socket(AF_INET, SOCK_STREAM, 0);
  check(connect(ends[0], (struct sockaddr *)&here, size) == 0, "connect");
  ends[1] = accept(server, NULL, NULL);
  check(ends[1] >= 0, "accept");
  close(server);
}

static const char *said(ssize_t n) {
  static char text[2][32];
  static int at;
  char *out = text[at++ & 1];
  if (n >= 0) snprintf(out, 32, "%d", (int)n);
  else snprintf(out, 32, "%s", errno == EPIPE ? "EPIPE" : errno == ECONNRESET ? "ECONNRESET" : errno == EAGAIN ? "EAGAIN" : errno == ENOTCONN ? "ENOTCONN" : strerror(errno));
  return out;
}

static void put(int fd, int bytes) { char *data = calloc(1, bytes); printf(" send %s", said(send(fd, data, bytes, MSG_NOSIGNAL | MSG_DONTWAIT))); free(data); }
static void get(int fd) { char data[4096]; printf(" recv %s", said(recv(fd, data, sizeof data, MSG_DONTWAIT))); }
static void look(int fd) {
  struct pollfd p = { .fd = fd, .events = POLLIN | POLLOUT | POLLRDHUP };
  poll(&p, 1, 0);
  printf(" poll%s%s%s%s%s", p.revents & POLLIN ? " IN" : "", p.revents & POLLOUT ? " OUT" : "", p.revents & POLLRDHUP ? " RDHUP" : "", p.revents & POLLHUP ? " HUP" : "", p.revents & POLLERR ? " ERR" : "");
}
static void failure(int fd) { int e = 0; socklen_t n = sizeof e; getsockopt(fd, SOL_SOCKET, SO_ERROR, &e, &n); printf(" SO_ERROR %s", e == 0 ? "0" : e == EPIPE ? "EPIPE" : e == ECONNRESET ? "ECONNRESET" : "?"); }
static void linger(int fd) { struct linger l = { 1, 0 }; setsockopt(fd, SOL_SOCKET, SO_LINGER, &l, sizeof l); }

static void after(void) {
  int a, b;
#define CASE(name) printf("%s:", name); pair(); a = ends[0]; b = ends[1]
#define END printf("\n"); close(a); close(b)
  CASE("open"); look(a); get(a); put(a, 5); look(b); get(b); get(b); END;
  CASE("the peer shut its side"); shutdown(b, SHUT_WR); look(a); get(a); put(a, 5); get(b); shutdown(a, SHUT_WR); look(a); look(b); get(b); put(a, 1); failure(a); END;
  CASE("the peer closed"); put(b, 3); close(b); look(a); get(a); get(a); look(a); END;
  CASE("a write to one that closed"); close(b); put(a, 5); look(a); get(a); put(a, 5); look(a); put(a, 5); END;
  CASE("SO_ERROR after a write to one that closed"); close(b); put(a, 5); failure(a); failure(a); look(a); put(a, 5); END;
  CASE("the peer closed with input unread"); put(a, 5); put(b, 7); close(b); look(a); get(a); look(a); get(a); get(a); put(a, 1); look(a); END;
  CASE("the same, and a write is what finds it"); put(a, 5); close(b); put(a, 1); put(a, 1); get(a); END;
  CASE("the peer closed with a linger of zero"); linger(b); close(b); look(a); failure(a); get(a); look(a); END;
  CASE("reset after both sides ended"); shutdown(a, SHUT_WR); shutdown(b, SHUT_WR); linger(b); close(b); look(a); failure(a); get(a); put(a, 1); END;
  CASE("what is written behind a shut read"); shutdown(b, SHUT_RD); put(a, 5); look(b); close(b); look(a); put(a, 1); look(a); END;
  CASE("a read after the read was shut"); shutdown(b, SHUT_RD); look(b); get(b); put(a, 5); get(b); get(b); close(b); look(a); END;
  CASE("a peer whose side is over"); shutdown(a, SHUT_WR); close(b); look(a); get(a); failure(a); put(a, 1); END;
  CASE("closed before it was accepted");
  close(a); close(b);
  a = socket(AF_INET, SOCK_STREAM, 0);
  int server = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in here = at("127.0.0.1", 0);
  socklen_t size = sizeof here;
  bind(server, (struct sockaddr *)&here, size);
  listen(server, 1);
  getsockname(server, (struct sockaddr *)&here, &size);
  check(connect(a, (struct sockaddr *)&here, size) == 0, "connect");
  put(a, 9);
  close(a);
  a = accept(server, NULL, NULL);
  b = -1;
  look(a); get(a); get(a);
  close(server);
  END;
}

static void peek(int fd) { char c; printf(" peek %s", said(recv(fd, &c, 1, MSG_PEEK | MSG_DONTWAIT))); }

/** The look a client takes at a connection before it sends on it again. */
static void looks(void) {
  int a, b;
  CASE("a look at what holds nothing"); peek(a); peek(a); put(b, 5); peek(a); get(a); peek(a); put(b, 1); get(a); peek(a); END;
  CASE("by a copy of the descriptor"); int copy = dup(a); peek(copy); put(b, 2); peek(copy); get(a); peek(copy); close(a); peek(a); peek(copy); a = copy; END;
  CASE("after the peer ended"); shutdown(b, SHUT_WR); peek(a); END;
  CASE("after a reset"); linger(b); close(b); peek(a); peek(a); END;
  CASE("by a child whose descriptors are its own");
  int other[2] = { a, b };
  pair();
  put(ends[1], 7);
  fflush(stdout);
  pid_t child = vfork();
  if (child == 0) {
    char c;
    if (dup2(ends[0], other[0]) < 0) _exit(100);
    _exit(recv(other[0], &c, 1, MSG_PEEK | MSG_DONTWAIT) == 1 ? 0 : 1);
  }
  int status;
  waitpid(child, &status, 0);
  printf(" child %d, parent", WEXITSTATUS(status));
  peek(other[0]);
  close(ends[0]);
  close(ends[1]);
  END;
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  addresses();
  after();
  looks();
  return 0;
}
