// builds: exceptions
// Random reads, writes, looks, ends and resets of connections whose two ends are both in one family of programs, by two processes of three threads, one at a
// time in an order the seed gives: what each answered, with a sum of the bytes, is in `log.0` and `log.1` at the end, so that a run on Linux and one here can be
// compared line by line. Most turns ask an epoll what there is and then read it, as an event loop does, and between the two something happens to the connection now
// and then: another thread, a child or a descriptor sent through a socket reads it, its number becomes another's, a program that was told of it ends or is replaced.
// Threads hand the turn on by a condition and processes by a pipe.
// usage: streams-model <seed> <turns>
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
#define PAIRS 4
#define SETS 2
static uint32_t seed; static int turns, me, in, out, turn; static char *logs; static size_t used, room;
// Both ends of each connection, and a copy of one of them now and then; the first descriptors are the same in both processes.
static int ends[PAIRS][2], copies[PAIRS], sets[SETS]; static uint32_t sent[PAIRS][2];
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t moved = PTHREAD_COND_INITIALIZER;
static uint32_t rnd(uint32_t *s) { uint32_t x = *s; x ^= x << 13; x ^= x >> 17; x ^= x << 5; return *s = x; }
static uint32_t mix(uint32_t a, uint32_t b) { uint32_t h = a * 2654435761u ^ (b + 0x9e3779b9u) * 40503u; h ^= h >> 15; h *= 2246822519u; h ^= h >> 13; return h ? h : 1; }
static uint32_t sum(uint32_t h, const unsigned char *p, long n) { for (long i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u; return h; }
static void put(const char *fmt, ...) { if (room - used < 400) logs = realloc(logs, room = room * 2 + 4096); va_list a; __builtin_va_start(a, fmt); used += vsnprintf(logs + used, room - used, fmt, a); __builtin_va_end(a); }
static const char *named(long r) { static __thread char n[12]; if (r >= 0) return "-"; switch (errno) { case EAGAIN: return "EAGAIN"; case EPIPE: return "EPIPE"; case ECONNRESET: return "ECONNRESET"; case EBADF: return "EBADF"; case ENOTCONN: return "ENOTCONN"; case EEXIST: return "EEXIST"; case ENOENT: return "ENOENT"; default: sprintf(n, "e%d", errno); return n; } }
static int connected(int pair[2]) {
  int server = socket(AF_INET, SOCK_STREAM, 0), one = 1; struct sockaddr_in at = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) }; socklen_t size = sizeof at;
  if (bind(server, (struct sockaddr *)&at, size) || listen(server, 1) || getsockname(server, (struct sockaddr *)&at, &size)) return -1;
  pair[0] = socket(AF_INET, SOCK_STREAM, 0); if (connect(pair[0], (struct sockaddr *)&at, size)) return -1;
  pair[1] = accept(server, 0, 0); close(server); if (pair[1] < 0) return -1;
  for (int i = 0; i < 2; i++) { fcntl(pair[i], F_SETFL, O_NONBLOCK); setsockopt(pair[i], IPPROTO_TCP, TCP_NODELAY, &one, sizeof one); }
  return 0;
}
static char said[64];
static const char *who(int step) { snprintf(said, sizeof said, "%05d.%02d p%d", turn, step, me); return said; }
static long take(int fd, uint32_t *s, int step, const char *by) {
  static unsigned char buf[40000]; static const int SIZES[] = {1, 10, 100, 1000, 5000, 65536}; int size = SIZES[rnd(s) % 6]; long r; uint32_t c = 0; if (size > (int)sizeof buf) size = sizeof buf; errno = 0;
  if (rnd(s) % 4) r = read(fd, buf, size);
  else { struct iovec v[3] = {{buf, size / 3}, {buf + size / 3, 0}, {buf + size / 3, size - size / 3}}; r = readv(fd, v, 3); }
  if (r > 0) c = sum(2166136261u, buf, r);
  put("%s read %s fd %d of %d = %ld %s %08x\n", who(step), by, fd, size, r, named(r), c);
  return r;
}
static void give(int pair, int end, uint32_t *s, int step) {
  static unsigned char buf[6000]; int size = rnd(s) % 3 ? 1 + rnd(s) % 300 : 1 + rnd(s) % 6000; for (int i = 0; i < size; i++) buf[i] = sent[pair][end] = sent[pair][end] * 1103515245u + 12345u + pair * 2 + end + me;
  errno = 0; long r = write(ends[pair][end], buf, size); put("%s write fd %d of %d = %ld %s\n", who(step), ends[pair][end], size, r, named(r));
}
static void shut(int fd, uint32_t *s, int step) {
  static const char *const HOW[] = {"reads", "writes", "both"}; int how = rnd(s) % 6; how = how < 4 ? 1 : how == 4 ? 0 : 2; errno = 0; int r = shutdown(fd, how); put("%s shutdown of %s fd %d = %d %s\n", who(step), HOW[how], fd, r, named(r));
}
// Another thread, which does what it is asked while the one that asks waits.
static pthread_mutex_t asking = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t asked = PTHREAD_COND_INITIALIZER; static struct { int what, fd, step; uint32_t *s; } job;
static void *helper(void *arg) {
  pthread_mutex_lock(&asking);
  while (job.what != 3) {
    if (job.what == 1) take(job.fd, job.s, job.step, "by another thread");
    if (job.what == 2) { struct epoll_event e[64]; int n = epoll_wait(sets[job.fd], e, 64, 0); put("%s another thread's epoll %d = %d\n", who(job.step), job.fd, n); }
    if (job.what) { job.what = 0; pthread_cond_broadcast(&asked); }
    pthread_cond_wait(&asked, &asking);
  }
  pthread_mutex_unlock(&asking); return arg;
}
static void ask(int what, int fd, uint32_t *s, int step) {
  pthread_mutex_lock(&asking); job.what = what; job.fd = fd; job.s = s; job.step = step; pthread_cond_broadcast(&asked);
  while (what != 3 && job.what) pthread_cond_wait(&asked, &asking);
  pthread_mutex_unlock(&asking);
}
// A new descriptor of the file, sent to this program by itself.
static int passed(int fd) {
  int two[2], got = -1; char c = 'x'; if (socketpair(AF_UNIX, SOCK_STREAM, 0, two)) return -1;
  union { char room[CMSG_SPACE(sizeof(int))]; struct cmsghdr h; } control; struct iovec v = {&c, 1}; struct msghdr m = {.msg_iov = &v, .msg_iovlen = 1, .msg_control = control.room, .msg_controllen = sizeof control.room};
  memset(&control, 0, sizeof control); struct cmsghdr *h = CMSG_FIRSTHDR(&m); h->cmsg_level = SOL_SOCKET; h->cmsg_type = SCM_RIGHTS; h->cmsg_len = CMSG_LEN(sizeof fd); memcpy(CMSG_DATA(h), &fd, sizeof fd);
  if (sendmsg(two[0], &m, 0) == 1 && recvmsg(two[1], &m, 0) == 1 && (h = CMSG_FIRSTHDR(&m))) memcpy(&got, CMSG_DATA(h), sizeof got);
  close(two[0]); close(two[1]); return got;
}
// A program that is told what there is to read, reads none or some of it, and ends or becomes another.
static int told(int fd, int how) {
  struct epoll_event e = {.events = EPOLLIN, .data.fd = fd}; int set = epoll_create1(0); if (set < 0 || epoll_ctl(set, EPOLL_CTL_ADD, fd, &e)) return 90; int n = epoll_wait(set, &e, 1, 0);
  unsigned char c[3] = {0}; long r = how ? read(fd, c, sizeof c) : 0;
  if (how == 1) kill(getpid(), SIGKILL);
  if (how == 2) { char number[12]; sprintf(number, "%d", fd); execl("/proc/self/exe", "streams-model", "told", number, "3", (char *)0); return 91; }
  return n * 40 + (r < 0 ? 30 : r * 7) + c[0] % 7;
}
static int from_handler; static uint32_t *handler_seed;
static void handler(int n) { (void)n; take(from_handler, handler_seed, 99, "in a handler"); }
static int by_fd(const void *a, const void *b) { const struct epoll_event *x = a, *y = b; return x->data.fd != y->data.fd ? x->data.fd - y->data.fd : (int)x->events - (int)y->events; }
static void loop(uint32_t *s, int step) {
  struct epoll_event e[64]; int set = rnd(s) % SETS; errno = 0; int n = epoll_wait(sets[set], e, 64, 0); qsort(e, n > 0 ? n : 0, sizeof *e, by_fd);
  put("%s epoll %d = %d %s", who(step), set, n, named(n)); for (int i = 0; i < n; i++) put(" %d:%x", e[i].data.fd, e[i].events); put("\n");
  for (int i = 0; i < n; i++) {
    if (!(e[i].events & EPOLLIN) || rnd(s) % 8 == 0) continue;
    int fd = e[i].data.fd, what = rnd(s) % 21;
    // Something happens between the answer and the read.
    if (what == 0) { int pair = rnd(s) % PAIRS, end = rnd(s) % 2; give(pair, end, s, step); }
    if (what == 1) { char c; errno = 0; long r = recv(fd, &c, 1, MSG_PEEK | MSG_DONTWAIT); put("%s peek fd %d = %ld %s\n", who(step), fd, r, named(r)); }
    if (what == 2) { int left = -1; ioctl(fd, FIONREAD, &left); put("%s holds fd %d = %d\n", who(step), fd, left); }
    if (what == 3) take(fd, s, step, "once more");
    if (what == 4) { from_handler = fd; handler_seed = s; raise(SIGUSR1); }
    if (what == 5) {
      pid_t child = vfork(); if (child == 0) { unsigned char c = 0; int other = open("/dev/null", O_RDONLY); dup2(other, fd); long r = read(fd, &c, 1); _exit(r == 0 ? 7 : 8); }
      int st = 0; waitpid(child, &st, 0); put("%s vfork, its own fd %d = %d\n", who(step), fd, WEXITSTATUS(st));
    }
    if (what == 6) {
      pid_t child = vfork(); if (child == 0) { unsigned char c = 0; long r = read(fd, &c, 1); _exit(r < 0 ? 100 : r == 0 ? 101 : c % 100); }
      int st = 0; waitpid(child, &st, 0); put("%s vfork, fd %d = %d\n", who(step), fd, WEXITSTATUS(st));
    }
    if (what == 7) ask(1, fd, s, step);
    if (what == 8) ask(2, rnd(s) % SETS, s, step);
    if (what == 9) { int copy = passed(fd); put("%s passed fd %d\n", who(step), fd); if (copy < 0 || dup2(copy, 160) < 0) put("no copy\n"); close(copy); take(160, s, step, "as it was passed,"); close(160); }
    if (what == 10) {
      // Its number is another connection's for a while, and its own file is open as another.
      int other = ends[rnd(s) % PAIRS][rnd(s) % 2], keep = dup(fd); dup2(other, fd); put("%s fd %d is %d\n", who(step), fd, other); take(fd, s, step, "as another,"); dup2(keep, fd); close(keep);
    }
    if (what == 11) shut(fd, s, step);
    if (what == 12) { static const int LEAST[] = {1, 1, 20, 3000}; int least = LEAST[rnd(s) % 4], r = setsockopt(fd, SOL_SOCKET, SO_RCVLOWAT, &least, sizeof least); put("%s least of fd %d is %d = %d\n", who(step), fd, least, r); }
    if (what == 13 && rnd(s) % 5 == 0) {
      char number[12], how[2] = {'0' + rnd(s) % 4, 0}; sprintf(number, "%d", fd); char *args[] = {"streams-model", "told", number, how, 0}; pid_t child = 0; int st = 0;
      if (posix_spawn(&child, "/proc/self/exe", 0, 0, args, environ)) put("no child\n"); else waitpid(child, &st, 0); put("%s a program told of fd %d, %s = %x\n", who(step), fd, how, st);
    }
    do { if (take(fd, s, step, "after the epoll") <= 0) break; } while (rnd(s) % 3 == 0);
    if (rnd(s) % 3 == 0) { char c; errno = 0; long r = recv(fd, &c, 1, MSG_PEEK | MSG_DONTWAIT); put("%s peek fd %d = %ld %s\n", who(step), fd, r, named(r)); }
  }
}
static void step_of(uint32_t *s, int step) {
  int pair = rnd(s) % PAIRS, end = rnd(s) % 2, fd = ends[pair][end], how = rnd(s) % 40; if (rnd(s) % 6 == 0) fd = copies[pair];
  if (how < 14) { loop(s, step); return; }
  if (how < 24) { give(pair, end, s, step); return; }
  if (how < 28) { take(fd, s, step, "alone"); return; }
  errno = 0;
  if (how < 30) { char c; long r = recv(fd, &c, 1, MSG_PEEK | MSG_DONTWAIT); put("%s peek fd %d = %ld %s\n", who(step), fd, r, named(r)); return; }
  if (how < 32) { struct pollfd p = {fd, POLLIN | POLLOUT | POLLRDHUP, 0}; int r = poll(&p, 1, 0); put("%s poll fd %d = %d %x\n", who(step), fd, r, p.revents); return; }
  if (how < 36) {
    static const uint32_t KINDS[] = {EPOLLIN, EPOLLIN, EPOLLIN | EPOLLOUT, EPOLLIN | EPOLLRDHUP, EPOLLIN | EPOLLET, EPOLLIN | EPOLLONESHOT}; int set = rnd(s) % SETS, op = rnd(s) % 5; struct epoll_event e = {.events = KINDS[rnd(s) % 6], .data.fd = fd};
    int r = epoll_ctl(sets[set], op == 0 ? EPOLL_CTL_DEL : op == 1 ? EPOLL_CTL_MOD : EPOLL_CTL_ADD, fd, &e); put("%s ctl %d %d fd %d %x = %d %s\n", who(step), set, op, fd, e.events, r, named(r)); return;
  }
  if (how == 36) { shut(fd, s, step); return; }
  if (how == 37) { int e = 0; socklen_t n = sizeof e; int r = getsockopt(fd, SOL_SOCKET, SO_ERROR, &e, &n); errno = e; put("%s error fd %d = %d %s\n", who(step), fd, r, named(e ? -1 : 0)); return; }
  // Both ends of this process are closed, one of them with a reset now and then, and a new connection comes in their place.
  if (rnd(s) % 3 == 0) { struct linger l = {1, 0}; setsockopt(fd, SOL_SOCKET, SO_LINGER, &l, sizeof l); }
  int first = rnd(s) % 2; int a = close(ends[pair][first]); close(copies[pair]); if (rnd(s) % 2) loop(s, step); int b = close(ends[pair][!first]);
  int c = connected(ends[pair]); copies[pair] = dup(ends[pair][rnd(s) % 2]); put("%s anew %d = %d %d %d, fd %d %d %d\n", who(step), pair, a, b, c, ends[pair][0], ends[pair][1], copies[pair]);
  struct epoll_event e = {.events = EPOLLIN, .data.fd = ends[pair][0]}; epoll_ctl(sets[0], EPOLL_CTL_ADD, ends[pair][0], &e); e.data.fd = ends[pair][1]; epoll_ctl(sets[0], EPOLL_CTL_ADD, ends[pair][1], &e);
}
static uint32_t whose(int n) { return mix(seed * 7 + 1, n) >> 5; }
static int process_of(int n) { return whose(n) % 5 == 0; }
static void *thread(void *arg) {
  int t = (int)(intptr_t)arg; pthread_mutex_lock(&lock);
  for (;;) {
    while (turn < turns && !(process_of(turn) == me && (int)(whose(turn) / 5 % 3) == t)) {
      if (process_of(turn) != me && t == 0) { int next = turn; while (next < turns && process_of(next) != me) next++; if (next < turns || me == 0) { char b; pthread_mutex_unlock(&lock); if (read(in, &b, 1) != 1) { put("the other is gone\n"); next = turns; } pthread_mutex_lock(&lock); } turn = next; pthread_cond_broadcast(&moved); }
      else pthread_cond_wait(&moved, &lock);
    }
    if (turn >= turns) break;
    uint32_t s = mix(seed, turn); int n = 1 + rnd(&s) % 12; for (int i = 0; i < n; i++) step_of(&s, i);
    turn++;
    if (turn < turns ? process_of(turn) != me : me == 1) if (write(out, "x", 1) != 1) put("nobody reads\n");
    pthread_cond_broadcast(&moved);
  }
  pthread_mutex_unlock(&lock); return 0;
}
int main(int argc, char **argv) {
  if (argc == 4 && !strcmp(argv[1], "told")) return told(atoi(argv[2]), atoi(argv[3]));
  seed = atoi(argv[1]); turns = atoi(argv[2]); pid_t child = 0; signal(SIGPIPE, SIG_IGN); signal(SIGUSR1, handler);
  if (argc == 3) {
    // The same numbers in both programs, whatever each had open.
    for (int i = 0; i < PAIRS; i++) { int pair[2]; if (connected(pair)) return 2; for (int e = 0; e < 2; e++) { if (dup2(pair[e], 100 + i * 2 + e) < 0) return 2; close(pair[e]); } }
    int to[2], from[2]; if (pipe(to) || pipe(from)) return 2; int at[4] = {to[0], to[1], from[0], from[1]}; for (int i = 0; i < 4; i++) { if (dup2(at[i], 120 + i) < 0) return 2; close(at[i]); }
    fcntl(121, F_SETFD, FD_CLOEXEC); fcntl(122, F_SETFD, FD_CLOEXEC);
    char *args[] = {argv[0], argv[1], argv[2], "child", 0}; int e = posix_spawn(&child, "/proc/self/exe", 0, 0, args, environ); if (e) { fprintf(stderr, "spawn: %s\n", strerror(e)); return 2; }
    close(120); close(123); in = 122; out = 121;
  } else { me = 1; in = 120; out = 123; }
  for (int i = 0; i < PAIRS; i++) { ends[i][0] = 100 + i * 2; ends[i][1] = 101 + i * 2; copies[i] = dup2(ends[i][i % 2], 140 + i); }
  // Taken by nobody else: a new connection gets the lowest numbers there are, the same everywhere from here on.
  for (int fd = 3; fd < 60; fd++) if (fcntl(fd, F_GETFD) < 0) dup2(2, fd);
  for (int i = 0; i < SETS; i++) { int set = epoll_create1(0); sets[i] = dup2(set, 130 + i); close(set); for (int p = 0; p < PAIRS; p++) for (int e = 0; e < 2; e++) { struct epoll_event ev = {.events = EPOLLIN, .data.fd = ends[p][e]}; epoll_ctl(sets[i], EPOLL_CTL_ADD, ends[p][e], &ev); } }
  pthread_t th[4]; pthread_create(&th[3], 0, helper, 0); for (int i = 0; i < 3; i++) pthread_create(&th[i], 0, thread, (void *)(intptr_t)i);
  for (int i = 0; i < 3; i++) pthread_join(th[i], 0);
  ask(3, 0, 0, 0); pthread_join(th[3], 0);
  // The second program keeps what it has open to the end of the first.
  if (child) close(out); else { char b; if (read(in, &b, 1) < 0) return 5; }
  if (child) { int st; waitpid(child, &st, 0); if (st) { printf("child %x\n", st); return 4; } }
  char file[8] = "log.0"; file[4] += me; int l = open(file, O_CREAT | O_WRONLY | O_TRUNC, 0644); if (write(l, logs, used) != (long)used) return 3; close(l);
  return 0;
}
