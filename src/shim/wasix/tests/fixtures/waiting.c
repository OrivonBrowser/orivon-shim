// builds: exceptions
// Pipes, joined sockets, event counters, poll and epoll, one case for each subcommand. Every line it prints is compared
// between this host and Wasmer (or, where the case says so, against POSIX).

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api.h>
#include <wasi/api_wasix.h>

#define SHOW(label, call) do { errno = 0; long long r_ = (long long)(call); printf("%s %lld %d\n", label, r_, r_ < 0 ? errno : 0); } while (0)

static char big[200000];

static volatile int piped;
static void on_pipe(int sig) { piped++; }

static long long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

static void nonblock(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

static void revents(const char* label, int fd, short events) {
  struct pollfd p = {.fd = fd, .events = events};
  errno = 0;
  int n = poll(&p, 1, 0);
  printf("%s %d %d in=%d out=%d hup=%d err=%d nval=%d\n", label, n, n < 0 ? errno : 0, !!(p.revents & POLLIN),
         !!(p.revents & POLLOUT), !!(p.revents & POLLHUP), !!(p.revents & POLLERR), !!(p.revents & POLLNVAL));
}

static void case_pipe(void) {
  int fd[2];
  struct stat st;
  char buf[64];
  SHOW("pipe", pipe(fd));
  fstat(fd[0], &st);
  printf("type %d %d\n", (int)(st.st_mode & S_IFMT), (int)st.st_size);
  SHOW("flags", fcntl(fd[0], F_GETFL) & O_NONBLOCK);
  SHOW("write", write(fd[1], "hello", 5));
  SHOW("read-short", read(fd[0], buf, 3));
  SHOW("read-rest", read(fd[0], buf, 64));
  SHOW("read-write-end", read(fd[1], buf, 1));
  SHOW("write-read-end", write(fd[0], "x", 1));
  SHOW("zero-write", write(fd[1], "x", 0));
  nonblock(fd[0]);
  SHOW("read-empty", read(fd[0], buf, 1));
  SHOW("write-last", write(fd[1], "bye", 3));
  close(fd[1]);
  SHOW("read-after-close", read(fd[0], buf, 64));
  SHOW("read-end", read(fd[0], buf, 64));
  close(fd[0]);

  signal(SIGPIPE, on_pipe);
  pipe(fd);
  close(fd[0]);
  SHOW("write-no-reader", write(fd[1], "x", 1));
  printf("sigpipe %d\n", piped);
  close(fd[1]);
  signal(SIGPIPE, SIG_IGN);
  pipe(fd);
  close(fd[0]);
  SHOW("write-ignored", write(fd[1], "x", 1));
  close(fd[1]);
}

// POSIX, not Wasmer, whose pipe holds any amount: a pipe holds 64 KiB.
static void case_pipe_full(void) {
  int fd[2];
  pipe(fd);
  nonblock(fd[1]);
  long long total = 0, n;
  while (total < (long long)sizeof big && (n = write(fd[1], big, 4000)) > 0) total += n;
  printf("held %lld %d\n", total, errno);
  SHOW("atomic-full", write(fd[1], big, 4000));
  SHOW("fill-rest", write(fd[1], big, 1536));
  SHOW("large-full", write(fd[1], big, 100000));
  revents("full-pollout", fd[1], POLLOUT);
  read(fd[0], big, 10000);
  revents("room-pollout", fd[1], POLLOUT);
  SHOW("large-partial", write(fd[1], big, 100000));
}

static void* drain(void* arg) {
  int fd = *(int*)arg;
  long long total = 0, n;
  while ((n = read(fd, big, 8192)) > 0) total += n;
  printf("drained %lld\n", total);
  return 0;
}

static void case_pipe_threads(void) {
  int fd[2];
  pthread_t t;
  static char out[150000];
  pipe(fd);
  pthread_create(&t, 0, drain, &fd[0]);
  SHOW("blocking-large", write(fd[1], out, sizeof out));
  close(fd[1]);
  pthread_join(t, 0);
}

static void case_event(void) {
  uint64_t v = 0, one = 1, five = 5;
  int fd = eventfd(3, EFD_NONBLOCK);
  SHOW("read-initial", read(fd, &v, 8));
  printf("value %llu\n", (unsigned long long)v);
  SHOW("read-zero", read(fd, &v, 8));
  SHOW("write", write(fd, &five, 8));
  SHOW("write2", write(fd, &one, 8));
  SHOW("read-sum", read(fd, &v, 8));
  printf("value %llu\n", (unsigned long long)v);
  write(fd, &one, 8);
  SHOW("read-short", read(fd, &v, 4));
  SHOW("write-short", write(fd, &one, 4));
  uint64_t max = 0xffffffffffffffffULL, nearly = 0xfffffffffffffffeULL;
  SHOW("write-max", write(fd, &max, 8));
  read(fd, &v, 8);
  SHOW("write-nearly", write(fd, &nearly, 8));
  SHOW("write-over", write(fd, &one, 8));
  revents("full", fd, POLLIN | POLLOUT);
  close(fd);

  fd = eventfd(2, EFD_NONBLOCK | EFD_SEMAPHORE);
  for (int i = 0; i < 3; i++) {
    v = 0;
    SHOW("sem", read(fd, &v, 8));
    printf("value %llu\n", (unsigned long long)v);
  }
  struct stat st;
  fstat(fd, &st);
  printf("type %d\n", (int)(st.st_mode & S_IFMT));
  revents("empty", fd, POLLIN | POLLOUT);
}

static void* wake_later(void* arg) {
  uint64_t one = 1;
  usleep(50000);
  write(*(int*)arg, &one, 8);
  return 0;
}

static void case_event_block(void) {
  uint64_t v = 0;
  int fd = eventfd(0, 0);
  pthread_t t;
  pthread_create(&t, 0, wake_later, &fd);
  SHOW("blocking-read", read(fd, &v, 8));
  printf("value %llu\n", (unsigned long long)v);
  pthread_join(t, 0);
}

static void case_poll(void) {
  int fd[2];
  pipe(fd);
  revents("empty-in", fd[0], POLLIN);
  revents("out", fd[1], POLLOUT);
  revents("in-on-write-end", fd[1], POLLIN);
  write(fd[1], "x", 1);
  revents("data-in", fd[0], POLLIN);
  close(fd[1]);
  revents("closed-with-data", fd[0], POLLIN);
  char c;
  read(fd[0], &c, 1);
  revents("closed-empty", fd[0], POLLIN);
  close(fd[0]);
  revents("nval", fd[0], POLLIN);
  pipe(fd);
  close(fd[0]);
  revents("no-reader", fd[1], POLLOUT);
  close(fd[1]);
  revents("negative", -1, POLLIN);
  int f = open("poll-file", O_CREAT | O_RDWR, 0644);
  revents("file", f, POLLIN | POLLOUT);
  close(f);
  SHOW("poll-nothing", poll(0, 0, 0));
}

static void case_clocks(void) {
  long long start = now_ms();
  SHOW("poll-timeout", poll(0, 0, 60));
  printf("waited %d\n", now_ms() - start >= 55);
  start = now_ms();
  SHOW("usleep", usleep(40000));
  printf("waited %d\n", now_ms() - start >= 35);
  struct timespec t = {0, 30000000};
  start = now_ms();
  SHOW("nanosleep", nanosleep(&t, 0));
  printf("waited %d\n", now_ms() - start >= 25);
  struct timespec at;
  int clocks[] = {CLOCK_MONOTONIC, CLOCK_REALTIME};
  for (int i = 0; i < 2; i++) {
    clock_gettime(clocks[i], &at);
    at.tv_nsec += 60000000;
    if (at.tv_nsec >= 1000000000) { at.tv_sec++; at.tv_nsec -= 1000000000; }
    start = now_ms();
    SHOW("abstime", clock_nanosleep(clocks[i], TIMER_ABSTIME, &at, 0));
    long long took = now_ms() - start;
    printf("waited %d\n", took >= 50 && took < 2000);
  }
}

static __wasi_subscription_t clock_sub(uint64_t userdata, uint64_t ns) {
  __wasi_subscription_t s = {.userdata = userdata};
  s.u.tag = __WASI_EVENTTYPE_CLOCK;
  s.u.u.clock.id = __WASI_CLOCKID_MONOTONIC;
  s.u.u.clock.timeout = ns;
  return s;
}

static void raw(const char* label, const __wasi_subscription_t* in, size_t n) {
  __wasi_event_t out[8];
  __wasi_size_t count = 99;
  __wasi_errno_t err = __wasi_poll_oneoff(in, out, n, &count);
  printf("%s %d %d", label, err, err ? 0 : (int)count);
  for (size_t i = 0; !err && i < count; i++)
    printf(" [%llu e%d t%d n%llu f%d]", (unsigned long long)out[i].userdata, out[i].error, out[i].type,
           out[i].type ? (unsigned long long)out[i].fd_readwrite.nbytes : 0ULL, out[i].type ? out[i].fd_readwrite.flags : 0);
  printf("\n");
}

static void case_raw(void) {
  __wasi_subscription_t subs[4];
  raw("zero", subs, 0);
  subs[0] = clock_sub(1, 1000000000ULL);
  subs[1] = clock_sub(2, 20000000ULL);
  raw("two-clocks", subs, 2);
  int fd[2];
  pipe(fd);
  write(fd[1], "abc", 3);
  memset(subs, 0, sizeof subs);
  subs[0].userdata = 7;
  subs[0].u.tag = __WASI_EVENTTYPE_FD_READ;
  subs[0].u.u.fd_read.file_descriptor = fd[0];
  subs[1] = clock_sub(8, 1000000000ULL);
  raw("ready-and-clock", subs, 2);
  close(fd[1]);
  raw("writer-gone", subs, 1);
  subs[0].u.u.fd_read.file_descriptor = 90;
  raw("bad-fd", subs, 1);
  subs[0] = clock_sub(9, 1);
  raw("one-ns", subs, 1);
}

static void epoll_events(const char* label, int ep, int timeout) {
  struct epoll_event ev[8];
  errno = 0;
  int n = epoll_wait(ep, ev, 8, timeout);
  printf("%s %d %d", label, n, n < 0 ? errno : 0);
  // By name: <poll.h> and so <sys/epoll.h> number these bits their own way here.
  static const struct { uint32_t bit; const char *name; } names[] = {
      {EPOLLIN, "in"}, {EPOLLOUT, "out"}, {EPOLLERR, "err"}, {EPOLLHUP, "hup"}, {EPOLLRDHUP, "rdhup"}};
  for (int i = 0; i < n; i++) {
    uint32_t left = ev[i].events;
    printf(" [%u", ev[i].data.u32);
    for (size_t b = 0; b < sizeof names / sizeof *names; b++)
      if (left & names[b].bit) { printf(" %s", names[b].name); left &= ~names[b].bit; }
    if (left) printf(" %x", left);
    printf("]");
  }
  printf("\n");
}

// The data an event carries back: a tag, since descriptor numbers depend on what a program starts with.
static int add(int ep, int op, int fd, uint32_t events, uint32_t tag) {
  struct epoll_event ev = {.events = events, .data.u32 = tag};
  return epoll_ctl(ep, op, fd, &ev);
}

static void case_epoll(void) {
  int ep = epoll_create1(0), fd[2];
  char buf[16];
  pipe(fd);
  SHOW("add", add(ep, EPOLL_CTL_ADD, fd[0], EPOLLIN, 1));
  SHOW("add-again", add(ep, EPOLL_CTL_ADD, fd[0], EPOLLIN, 1));
  SHOW("mod-absent", add(ep, EPOLL_CTL_MOD, fd[1], EPOLLOUT, 2));
  SHOW("del-absent", epoll_ctl(ep, EPOLL_CTL_DEL, fd[1], 0));
  SHOW("add-bad-fd", add(ep, EPOLL_CTL_ADD, 90, EPOLLIN, 9));
  epoll_events("empty", ep, 0);
  write(fd[1], "abc", 3);
  epoll_events("level", ep, 100);
  epoll_events("level-again", ep, 0);
  SHOW("mod-edge", add(ep, EPOLL_CTL_MOD, fd[0], EPOLLIN | EPOLLET, 1));
  epoll_events("edge", ep, 0);
  epoll_events("edge-again", ep, 0);
  write(fd[1], "d", 1);
  epoll_events("edge-new-data", ep, 0);
  SHOW("mod-oneshot", add(ep, EPOLL_CTL_MOD, fd[0], EPOLLIN | EPOLLONESHOT, 1));
  epoll_events("oneshot", ep, 0);
  write(fd[1], "e", 1);
  epoll_events("oneshot-spent", ep, 0);
  add(ep, EPOLL_CTL_MOD, fd[0], EPOLLIN, 1);
  epoll_events("rearmed", ep, 0);
  read(fd[0], buf, sizeof buf);
  epoll_events("drained", ep, 0);
  close(fd[1]);
  epoll_events("writer-gone", ep, 0);
  SHOW("del", epoll_ctl(ep, EPOLL_CTL_DEL, fd[0], 0));
  epoll_events("after-del", ep, 0);
  close(fd[0]);

  pipe(fd);
  add(ep, EPOLL_CTL_ADD, fd[1], EPOLLOUT, 2);
  epoll_events("writable", ep, 0);
  close(fd[0]);
  epoll_events("no-reader", ep, 0);
  close(fd[1]);
  epoll_events("closed-watched", ep, 0);
  close(ep);
}

// What Linux does and Wasmer does not: a file under two descriptors, an epoll in an epoll, what a file cannot do.
static void case_epoll_posix(void) {
  int ep = epoll_create1(0), outer = epoll_create1(0), fd[2];
  pipe(fd);
  add(ep, EPOLL_CTL_ADD, fd[0], EPOLLIN, 1);
  int copy = dup(fd[0]);
  close(fd[0]);
  write(fd[1], "x", 1);
  epoll_events("dup-kept", ep, 0);
  SHOW("outer-add", add(outer, EPOLL_CTL_ADD, ep, EPOLLIN, 3));
  epoll_events("nested", outer, 0);
  SHOW("loop", add(ep, EPOLL_CTL_ADD, outer, EPOLLIN, 4));
  SHOW("self", add(ep, EPOLL_CTL_ADD, ep, EPOLLIN, 3));
  close(copy);
  epoll_events("last-closed", ep, 0);
  int f = open("epoll-file", O_CREAT | O_RDWR, 0644);
  SHOW("add-file", add(ep, EPOLL_CTL_ADD, f, EPOLLIN, 6));
}

static void case_epoll_fair(void) {
  int ep = epoll_create1(0);
  int fds[4];
  uint64_t one = 1;
  for (int i = 0; i < 4; i++) {
    fds[i] = eventfd(0, 0);
    add(ep, EPOLL_CTL_ADD, fds[i], EPOLLIN, i + 1);
    write(fds[i], &one, 8);
  }
  int seen = 0;
  for (int round = 0; round < 2; round++) {
    struct epoll_event ev[2];
    int n = epoll_wait(ep, ev, 2, 0);
    for (int i = 0; i < n; i++)
      for (int j = 0; j < 4; j++)
        if (ev[i].data.u32 == (uint32_t)j + 1) seen |= 1 << j;
    printf("round %d\n", n);
  }
  printf("seen %d\n", seen);
}

static int shared_ep;
static void* add_later(void* arg) {
  uint64_t one = 1;
  usleep(50000);
  int fd = eventfd(0, 0);
  write(fd, &one, 8);
  add(shared_ep, EPOLL_CTL_ADD, fd, EPOLLIN, 5);
  return 0;
}

static void case_epoll_threads(void) {
  shared_ep = epoll_create1(0);
  pthread_t t;
  pthread_create(&t, 0, add_later, 0);
  struct epoll_event ev;
  SHOW("woken-by-add", epoll_wait(shared_ep, &ev, 1, 3000));
  pthread_join(t, 0);
  long long start = now_ms();
  SHOW("timeout", epoll_wait(epoll_create1(0), &ev, 1, 50));
  printf("waited %d\n", now_ms() - start >= 45);
  SHOW("maxevents", epoll_wait(shared_ep, &ev, 0, 0));
}

static void case_pair(void) {
  int s[2], type = 0;
  socklen_t len = sizeof type;
  char buf[64];
  SHOW("pair", socketpair(AF_UNIX, SOCK_STREAM, 0, s));
  struct stat st;
  fstat(s[0], &st);
  printf("type %d\n", (int)(st.st_mode & S_IFMT));
  SHOW("write", write(s[0], "ping", 4));
  SHOW("read", read(s[1], buf, 64));
  SHOW("back", write(s[1], "po", 2));
  write(s[1], "ng", 2);
  SHOW("read-joined", read(s[0], buf, 64));
  write(s[0], "last", 4);
  close(s[0]);
  SHOW("read-after-close", read(s[1], buf, 64));
  SHOW("read-eof", read(s[1], buf, 64));
  revents("peer-closed", s[1], POLLIN);
  signal(SIGPIPE, SIG_IGN);
  SHOW("write-after-close", write(s[1], "x", 1));
  close(s[1]);

  int ep = epoll_create1(0);
  socketpair(AF_UNIX, SOCK_STREAM, 0, s);
  add(ep, EPOLL_CTL_ADD, s[1], EPOLLIN | EPOLLOUT | EPOLLRDHUP, 1);
  epoll_events("fresh", ep, 0);
  close(s[0]);
  epoll_events("closed", ep, 0);
}

static void case_pair_dgram(void) {
  int s[2];
  char buf[64];
  SHOW("pair", socketpair(AF_UNIX, SOCK_DGRAM, 0, s));
  struct stat st;
  fstat(s[0], &st);
  printf("type %d\n", (int)(st.st_mode & S_IFMT));
  write(s[0], "one", 3);
  write(s[0], "second", 6);
  SHOW("first", read(s[1], buf, 64));
  SHOW("cut", read(s[1], buf, 3));
  nonblock(s[1]);
  SHOW("rest-gone", read(s[1], buf, 64));
}

#define PEERS 8
#define MESSAGE 40000

// An echo server as the event loops of tokio and libuv drive one: non-blocking, edge-triggered, reading and writing until
// EAGAIN, with more to echo than a socket holds, while another thread talks to every peer at once.
struct echoed { int fd; size_t held, sent; int over; char data[MESSAGE]; };

static int served[PEERS];

static void* serve(void* arg) {
  static struct echoed peers[PEERS];
  int ep = epoll_create1(0), left = PEERS;
  for (int i = 0; i < PEERS; i++) {
    peers[i].fd = served[i];
    nonblock(served[i]);
    // A tag of 0 would come back as the descriptor: the C library fills its union from the first field that is set.
    add(ep, EPOLL_CTL_ADD, served[i], EPOLLIN | EPOLLOUT | EPOLLRDHUP | EPOLLET, i + 1);
  }
  while (left > 0) {
    struct epoll_event ev[3];
    int n = epoll_wait(ep, ev, 3, 5000);
    if (n <= 0) return (void*)1;
    for (int k = 0; k < n; k++) {
      struct echoed* p = &peers[ev[k].data.u32 - 1];
      for (int moved = 1; moved && !p->over;) {
        moved = 0;
        if (p->held < MESSAGE) {
          ssize_t got = read(p->fd, p->data + p->held, MESSAGE - p->held);
          if (got > 0) p->held += got, moved = 1;
        }
        if (p->sent < p->held) {
          ssize_t put = write(p->fd, p->data + p->sent, p->held - p->sent);
          if (put > 0) p->sent += put, moved = 1;
        }
        if (p->sent == MESSAGE) {
          epoll_ctl(ep, EPOLL_CTL_DEL, p->fd, 0);
          close(p->fd);
          p->over = 1;
          left--;
        }
      }
    }
  }
  return 0;
}

static void case_echo(void) {
  static char out[MESSAGE], in[PEERS][MESSAGE];
  struct pollfd fds[PEERS];
  size_t got[PEERS] = {0}, put[PEERS] = {0}, total = 0;
  for (int i = 0; i < MESSAGE; i++) out[i] = (char)(i * 31);
  for (int i = 0; i < PEERS; i++) {
    int s[2];
    socketpair(AF_UNIX, SOCK_STREAM, 0, s);
    served[i] = s[0];
    fds[i] = (struct pollfd){.fd = s[1], .events = POLLIN | POLLOUT};
    nonblock(s[1]);
  }
  pthread_t t;
  pthread_create(&t, 0, serve, 0);
  while (total < (size_t)PEERS * MESSAGE) {
    if (poll(fds, PEERS, 5000) <= 0) break;
    for (int i = 0; i < PEERS; i++) {
      if (fds[i].revents & POLLOUT) {
        ssize_t n = write(fds[i].fd, out + put[i], MESSAGE - put[i]);
        if (n > 0) put[i] += n;
        if (put[i] == MESSAGE) fds[i].events &= ~POLLOUT;
      }
      if (fds[i].revents & POLLIN) {
        ssize_t n = read(fds[i].fd, in[i] + got[i], MESSAGE - got[i]);
        if (n > 0) got[i] += n, total += n;
      }
      if (got[i] == MESSAGE) fds[i].fd = -1;
    }
  }
  void* failed;
  pthread_join(t, &failed);
  int same = 1;
  for (int i = 0; i < PEERS; i++) same &= memcmp(in[i], out, MESSAGE) == 0;
  printf("echoed %zu same=%d server=%d\n", total, same, failed == 0);
}

// The site's input, which arrives while the program waits for it.
static void case_input(void) {
  char buf[16];
  revents("nothing-yet", 0, POLLIN);
  struct pollfd p = {.fd = 0, .events = POLLIN};
  SHOW("waited", poll(&p, 1, 5000));
  SHOW("read", read(0, buf, sizeof buf));
  SHOW("waited-end", poll(&p, 1, 5000));
  SHOW("end", read(0, buf, sizeof buf));
}

int main(int argc, char** argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  const struct { const char* name; void (*run)(void); } cases[] = {
      {"pipe", case_pipe},           {"pipe-full", case_pipe_full}, {"pipe-threads", case_pipe_threads},
      {"event", case_event},         {"event-block", case_event_block}, {"poll", case_poll},
      {"clocks", case_clocks},       {"raw", case_raw},             {"epoll", case_epoll},
      {"epoll-posix", case_epoll_posix}, {"epoll-fair", case_epoll_fair}, {"epoll-threads", case_epoll_threads},
      {"pair", case_pair},           {"pair-dgram", case_pair_dgram}, {"echo", case_echo},
      {"input", case_input}};
  for (size_t i = 0; i < sizeof cases / sizeof *cases; i++)
    if (argc > 1 && strcmp(argv[1], cases[i].name) == 0) {
      cases[i].run();
      return 0;
    }
  return 2;
}
