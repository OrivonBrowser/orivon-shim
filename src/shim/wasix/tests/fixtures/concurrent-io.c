// Sockets, pipes and epoll where more than one thing happens at once. A subcommand for each case.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <unistd.h>
#include <wasi/api.h>

static struct sockaddr_in here(int port) {
  struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  return a;
}

// A connected pair over loopback: out[0] the client, out[1] what the listener accepted.
static void pair(int *out) {
  struct sockaddr_in a = here(0);
  socklen_t l = sizeof a;
  int s = socket(AF_INET, SOCK_STREAM, 0);
  bind(s, (void *)&a, l);
  listen(s, 5);
  getsockname(s, (void *)&a, &l);
  out[0] = socket(AF_INET, SOCK_STREAM, 0);
  connect(out[0], (void *)&a, l);
  out[1] = accept(s, 0, 0);
}

static int shared;
static void *reader(void *who) {
  char buf[8] = "zzz";
  ssize_t n = recv(shared, buf, 3, 0);
  printf("got %ld %.3s\n", (long)n, buf);
  return 0;
}

// Two threads wait on one socket; each of two messages goes to one of them, and neither is told of an end.
static void two(int udp) {
  int out;
  if (udp) {
    struct sockaddr_in a = here(0);
    socklen_t l = sizeof a;
    shared = socket(AF_INET, SOCK_DGRAM, 0);
    bind(shared, (void *)&a, l);
    getsockname(shared, (void *)&a, &l);
    out = socket(AF_INET, SOCK_DGRAM, 0);
    connect(out, (void *)&a, l);
  } else {
    int fds[2];
    pair(fds);
    out = fds[0];
    shared = fds[1];
  }
  pthread_t t[2];
  for (long i = 0; i < 2; i++) pthread_create(&t[i], 0, reader, (void *)i);
  usleep(100000);
  send(out, "one", 3, 0);
  usleep(100000);
  puts("second message");
  send(out, "two", 3, 0);
  for (int i = 0; i < 2; i++) pthread_join(t[i], 0);
}

// Writes `size` bytes to a server outside, then shuts, closes, or only ends.
static void sends(int port, size_t size, const char *how) {
  struct sockaddr_in a = here(port);
  int c = socket(AF_INET, SOCK_STREAM, 0);
  if (connect(c, (void *)&a, sizeof a)) { perror("connect"); exit(1); }
  static char buf[65536];
  size_t sent = 0;
  while (sent < size) {
    ssize_t n = send(c, buf, size - sent < sizeof buf ? size - sent : sizeof buf, 0);
    if (n <= 0) break;
    sent += n;
  }
  printf("sent %zu\n", sent);
  if (strstr(how, "shut")) shutdown(c, SHUT_WR);
  if (strstr(how, "close")) printf("close = %d\n", close(c));
  if (strstr(how, "linger")) usleep(200000);
}

// close() of a socket whose peer in the same program does not read answers at once.
static void closehang(void) {
  int fds[2];
  pair(fds);
  static char buf[65536];
  fcntl(fds[0], F_SETFL, O_NONBLOCK);
  size_t sent = 0;
  ssize_t n;
  while ((n = send(fds[0], buf, sizeof buf, 0)) > 0) sent += n;
  printf("filled %d\n", sent >= 65536);
  printf("close = %d\n", close(fds[0]));
  // What was written still arrives, and then the end.
  size_t got = 0;
  while ((n = recv(fds[1], buf, sizeof buf, 0)) > 0) got += n;
  printf("all arrived %d, then %ld\n", got == sent, (long)n);
}

static int peer;
static size_t got;
static int wrong;
static void *drain(void *x) {
  static unsigned char b[65536];
  ssize_t n;
  while ((n = recv(peer, b, sizeof b, 0)) > 0) {
    for (ssize_t i = 0; i < n; i++) {
      size_t at = got + i;
      if (b[i] != (unsigned char)((at >> 8) ^ at)) wrong++;
    }
    got += n;
    usleep(1000);
  }
  return 0;
}

// sendfile on a non-blocking socket: what it answers is what went, from a file or from a pipe.
static void sendfiles(int from_pipe) {
  size_t size = from_pipe ? 60000 : 2 << 20;
  unsigned char *d = malloc(size);
  for (size_t i = 0; i < size; i++) d[i] = (i >> 8) ^ i;
  int in, p[2];
  if (from_pipe) {
    pipe(p);
    write(p[1], d, size);
    close(p[1]);
    in = p[0];
  } else {
    in = open("big", O_RDWR | O_CREAT | O_TRUNC, 0644);
    for (size_t w = 0; w < size;) w += write(in, d + w, size - w);
  }
  int fds[2], small = 4096;
  pair(fds);
  peer = fds[1];
  setsockopt(fds[0], SOL_SOCKET, SO_SNDBUF, &small, sizeof small);
  fcntl(fds[0], F_SETFL, O_NONBLOCK);
  pthread_t t;
  pthread_create(&t, 0, drain, 0);
  off_t at = 0;
  size_t told = 0;
  while (told < size) {
    off_t start = at;
    ssize_t n;
    if (from_pipe) {
      // The C library's sendfile asks a source for its position, so a pipe goes through the call itself.
      __wasi_filesize_t part = 0;
      __wasi_errno_t e = __wasi_sock_send_file(fds[0], in, 0, size - told, &part);
      n = e ? -1 : (ssize_t)part;
      errno = e;
    } else {
      n = sendfile(fds[0], in, &start, size - told);
    }
    if (n < 0 && errno == EAGAIN) { usleep(1000); continue; }
    if (n <= 0) break;
    told += n;
    at += n;
  }
  shutdown(fds[0], SHUT_WR);
  pthread_join(t, 0);
  printf("told %d, arrived %d, wrong %d\n", told == size, got == size, wrong);
}

// Sets nested as deep as Linux allows, each with many descriptors of the one below.
static void nested(void) {
  int p[2];
  pipe(p);
  int inner = p[0];
  for (int d = 0; d < 5; d++) {
    int e = epoll_create1(0);
    for (int i = 0; i < 60; i++) {
      struct epoll_event v = { .events = EPOLLIN, .data.fd = i };
      if (epoll_ctl(e, EPOLL_CTL_ADD, dup(inner), &v)) { printf("add at %d: %s\n", d + 1, strerror(errno)); return; }
    }
    inner = e;
    struct epoll_event out;
    int before = epoll_wait(e, &out, 1, 0);
    write(p[1], "x", 1);
    int after = epoll_wait(e, &out, 1, 0);
    char c;
    read(p[0], &c, 1);
    printf("%d deep: %d %d\n", d + 1, before, after);
  }
}

static int status(int fd) {
  __wasi_sock_status_t s = 9;
  __wasi_errno_t e = __wasi_sock_status(fd, &s);
  return e ? -1 : s;
}

static void statuses(void) {
  struct sockaddr_in a = here(0);
  int u = socket(AF_INET, SOCK_DGRAM, 0);
  printf("new udp %d\n", status(u));
  bind(u, (void *)&a, sizeof a);
  printf("bound udp %d\n", status(u));
}

// Accepts on a listener others reach until accept says why it cannot.
static void broken(void) {
  struct sockaddr_in a = here(0);
  int s = socket(AF_INET, SOCK_STREAM, 0);
  bind(s, (void *)&a, sizeof a);
  listen(s, 5);
  for (int i = 0; i < 2; i++) printf("accept = %d %s\n", accept(s, 0, 0), strerror(errno));
}

static void *binder(void *x) {
  struct sockaddr_in a = here(0);
  bind(shared, (void *)&a, sizeof a);
  return 0;
}

// Two threads bind one socket; a bound socket then connects. No listener may be left.
static void listeners(int port) {
  shared = socket(AF_INET, SOCK_STREAM, 0);
  pthread_t t[2];
  for (int i = 0; i < 2; i++) pthread_create(&t[i], 0, binder, 0);
  for (int i = 0; i < 2; i++) pthread_join(t[i], 0);
  close(shared);
  int c = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in any = { .sin_family = AF_INET }, to = here(port);
  bind(c, (void *)&any, sizeof any);
  printf("connect = %d\n", connect(c, (void *)&to, sizeof to));
  usleep(100000);
}

// A blocked write of much more than the pipe holds, read in the end by a child thread.
static int ends[2];
static char much[1 << 22];
static void *writer(void *x) {
  for (size_t i = 0; i < sizeof much; i++) much[i] = i % 251;
  printf("wrote %d\n", write(ends[1], much, sizeof much) == (ssize_t)sizeof much);
  close(ends[1]);
  return 0;
}
static void pieces(void) {
  pipe(ends);
  pthread_t t;
  pthread_create(&t, 0, writer, 0);
  static unsigned char b[70000];
  size_t total = 0;
  int bad = 0;
  ssize_t n;
  while ((n = read(ends[0], b, sizeof b)) > 0) {
    for (ssize_t i = 0; i < n; i++) bad += b[i] != (total + i) % 251;
    total += n;
  }
  pthread_join(t, 0);
  printf("read %d wrong %d\n", total == sizeof much, bad);
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  const char *which = argc > 1 ? argv[1] : "";
  if (!strcmp(which, "two")) two(!strcmp(argv[2], "udp"));
  else if (!strcmp(which, "sends")) sends(atoi(argv[2]), strtoul(argv[3], 0, 0), argv[4]);
  else if (!strcmp(which, "closehang")) closehang();
  else if (!strcmp(which, "sendfile")) sendfiles(argc > 2);
  else if (!strcmp(which, "nested")) nested();
  else if (!strcmp(which, "status")) statuses();
  else if (!strcmp(which, "broken")) broken();
  else if (!strcmp(which, "listeners")) listeners(atoi(argv[2]));
  else if (!strcmp(which, "pieces")) pieces();
  else { puts("no such case"); return 2; }
  return 0;
}
