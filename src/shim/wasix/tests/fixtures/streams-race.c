// builds: exceptions
// What is read of connections while others read, write, map memory, take signals and end at the same time: each byte comes to one reader and none is lost or comes twice,
// in order to one that reads alone, however small the buffers; and what a program leaves unread when it is ended or replaced is all there for the next.
// usage: streams-race <kilobytes>
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static char *self; static long all;
static uint32_t rnd(uint32_t *s) { uint32_t x = *s; x ^= x << 13; x ^= x >> 17; x ^= x << 5; return *s = x; }
/** The byte at a place of the stream. */
static unsigned char at(long n) { uint32_t h = (uint32_t)n * 2654435761u; return h >> 24 ^ h >> 9; }
static int connected(int pair[2]) {
  int server = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in to = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) }; socklen_t size = sizeof to;
  if (bind(server, (struct sockaddr *)&to, size) || listen(server, 1) || getsockname(server, (struct sockaddr *)&to, &size)) return -1;
  pair[0] = socket(AF_INET, SOCK_STREAM, 0); if (connect(pair[0], (struct sockaddr *)&to, size)) return -1;
  pair[1] = accept(server, 0, 0); close(server); if (pair[1] < 0) return -1;
  for (int i = 0, one = 1; i < 2; i++) setsockopt(pair[i], IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
  return 0;
}
typedef struct { long bytes; uint64_t sum; } Got;
typedef struct { int fd, edge; uint32_t seed; Got got; long next; } Reader;
static _Thread_local Reader *mine;
static void counts(Reader *r, const unsigned char *p, long n) { r->got.bytes += n; for (long i = 0; i < n; i++) r->got.sum += p[i] * 31 + 1; }
// A handler reads too, in the middle of whatever its thread does.
static void handler(int n) { (void)n; int e = errno; unsigned char b[40]; if (mine) { long r = recv(mine->fd, b, sizeof b, MSG_DONTWAIT); if (r > 0) counts(mine, b, r); r = read(mine->fd, b, 7); if (r > 0) counts(mine, b, r); } errno = e; }
static void *reads(void *arg) {
  static _Thread_local unsigned char b[20000]; Reader *r = arg; mine = r; int set = epoll_create1(0), one = -1; struct epoll_event e = {.events = EPOLLIN | (r->edge ? EPOLLET : 0)}; epoll_ctl(set, EPOLL_CTL_ADD, r->fd, &e);
  for (;;) {
    int n = epoll_wait(set, &e, 1, 1000); if (n < 0 && errno != EINTR) break;
    if (n <= 0) continue;
    if (rnd(&r->seed) % 50 == 0) { one = dup(r->fd); long got = read(one, b, 30); if (got > 0) counts(r, b, got); close(one); }
    long got; do { got = read(r->fd, b, 1 + rnd(&r->seed) % (rnd(&r->seed) % 4 ? 200 : sizeof b)); if (got > 0) counts(r, b, got); } while (got > 0 && (r->edge || rnd(&r->seed) % 2));
    if (got == 0) break;
  }
  mine = 0; close(set); return 0;
}
typedef struct { int fd; uint32_t seed; long size, most; } Writer;
static void *writes(void *arg) {
  Writer *w = arg; static _Thread_local unsigned char b[60000];
  for (long n = 0; n < w->size;) { long size = 1 + rnd(&w->seed) % w->most; if (size > w->size - n) size = w->size - n; for (long i = 0; i < size; i++) b[i] = at(n + i); for (long i = 0; i < size;) { long r = write(w->fd, b + i, size - i); if (r < 0) { perror("write"); return 0; } i += r; } n += size; }
  shutdown(w->fd, SHUT_WR); return 0;
}
static atomic_int over; static pthread_t threads[3];
// Memory grows, and signals come.
static void *stirs(void *arg) { (void)arg; uint32_t s = 7; while (!over) { char *p = malloc(200000 + rnd(&s) % 3000000); if (p) memset(p, 1, 200000); for (int i = 0; i < 3; i++) pthread_kill(threads[i], SIGUSR1); usleep(1000); if (rnd(&s) % 8) free(p); } return 0; }
static int spawned(pid_t *child, const char *how, int fd, int out) { char a[12], b[12]; sprintf(a, "%d", fd); sprintf(b, "%d", out); char *args[] = {self, (char *)how, a, b, 0}; return posix_spawn(child, "/proc/self/exe", 0, 0, args, environ); }
static void every_byte_once(void) {
  int c[2], out[2]; pid_t child; if (connected(c) || pipe(out)) { puts("no connection"); return; }
  fcntl(c[1], F_SETFL, O_NONBLOCK); fcntl(c[0], F_SETFD, FD_CLOEXEC); if (spawned(&child, "reads", c[1], out[1])) puts("no child"); close(out[1]);
  Reader r[3]; Writer w = {c[0], 5, all, 700}; pthread_t writer, stirrer; for (int i = 0; i < 3; i++) { r[i] = (Reader){.fd = c[1], .edge = 0, .seed = 11 + i}; pthread_create(&threads[i], 0, reads, &r[i]); }
  pthread_create(&writer, 0, writes, &w); pthread_create(&stirrer, 0, stirs, 0);
  Got got = {0}, other = {0}; pthread_join(writer, 0); usleep(20000); over = 1; pthread_join(stirrer, 0); for (int i = 0; i < 3; i++) { pthread_join(threads[i], 0); got.bytes += r[i].got.bytes; got.sum += r[i].got.sum; }
  if (read(out[0], &other, sizeof other) != sizeof other) puts("the child says nothing"); waitpid(child, 0, 0); got.bytes += other.bytes; got.sum += other.sum;
  uint64_t sum = 0; for (long i = 0; i < all; i++) sum += at(i) * 31 + 1;
  printf("each byte once: %s\n", got.bytes == all && got.sum == sum ? "yes" : "NO"); if (got.bytes != all) printf("%ld of %ld\n", got.bytes, all); close(c[0]); close(c[1]); close(out[0]);
}
// One that watches edges and reads to the end each time, with little room: the writer waits for it again and again.
static void *in_order(void *arg) {
  Reader *r = arg; static _Thread_local unsigned char b[9000]; int set = epoll_create1(0); struct epoll_event e = {.events = EPOLLIN | EPOLLET}; epoll_ctl(set, EPOLL_CTL_ADD, r->fd, &e);
  for (;;) {
    int n = epoll_wait(set, &e, 1, 20000); if (n <= 0) { r->next = -1000000000 + r->next; break; }
    long got; while ((got = recv(r->fd, b, 1 + rnd(&r->seed) % sizeof b, MSG_DONTWAIT * (rnd(&r->seed) % 2))) > 0) for (long i = 0; i < got; i++) if (b[i] != at(r->next++)) r->got.sum++;
    if (got == 0) break;
  }
  close(set); return 0;
}
static void both_ways(void) {
  int c[2], size = 3000; if (connected(c)) { puts("no connection"); return; }
  for (int i = 0; i < 2; i++) { setsockopt(c[i], SOL_SOCKET, SO_RCVBUF, &size, sizeof size); setsockopt(c[i], SOL_SOCKET, SO_SNDBUF, &size, sizeof size); }
  int own[2] = {dup(c[0]), dup(c[1])}; pthread_t t[4]; Writer w[2] = {{c[0], 3, all, 5000}, {c[1], 4, all, 50000}}; Reader r[2] = {{.fd = own[0], .seed = 1}, {.fd = own[1], .seed = 2}};
  // The descriptor is shared with the writer, which waits for room: the reader asks not to wait by itself.
  for (int i = 0; i < 2; i++) { pthread_create(&t[i], 0, writes, &w[i]); }
  for (int i = 0; i < 2; i++) { pthread_create(&t[2 + i], 0, in_order, &r[i]); }
  for (int i = 0; i < 4; i++) pthread_join(t[i], 0);
  for (int i = 0; i < 2; i++) printf("in order, waited for: %s\n", r[i].next == all && r[i].got.sum == 0 ? "yes" : "NO"); for (int i = 0; i < 2; i++) { close(c[i]); close(own[i]); }
}
// What a program has read when it is ended is the beginning, and the rest is there: nothing of it is taken after its end was heard of.
static void what_is_left(void) {
  int bad = 0; uint32_t s = 9; unsigned char b[9000];
  for (int round = 0; round < 24; round++) {
    int c[2], out[2]; pid_t child; if (connected(c) || pipe(out)) { puts("no connection"); return; }
    fcntl(c[1], F_SETFL, O_NONBLOCK); static const char *const HOW[] = {"reads", "says", "replaced"}; const char *how = HOW[round % 3]; if (spawned(&child, how, c[1], out[1])) puts("no child"); close(out[1]);
    long size = 3000 + rnd(&s) % 5000; for (long i = 0; i < size; i++) b[i] = at(i);
    // It says that it is there and reads, or is ended as it starts.
    char word; if (round % 3 && read(out[0], &word, 1) != 1) puts("no word");
    for (long i = 0; i < size;) { long part = 1 + rnd(&s) % 900; if (part > size - i) part = size - i; if (write(c[0], b + i, part) != part) bad++; i += part; }
    if (round % 3 != 2) kill(child, SIGKILL);
    waitpid(child, 0, 0);
#ifndef __wasm__
    // Linux's own loopback may still be bringing the last of it.
    usleep(3000);
#endif
    int left = -1; ioctl(c[1], FIONREAD, &left); if (round % 2) usleep(500); long n = 0, r; while ((r = read(c[1], b + n, sizeof b - n)) > 0) n += r;
    if (n != left) { bad++; printf("round %d: %ld read of %d\n", round, n, left); } for (long i = 0; i < n; i++) if (b[i] != at(size - n + i)) { bad++; printf("round %d: %ld of %ld are not the last\n", round, n, size); break; }
    close(c[0]); close(c[1]); close(out[0]);
  }
  printf("what is left is whole: %s\n", bad ? "NO" : "yes");
}
static void *some(void *arg) { Reader *r = arg; unsigned char b[64]; int set = epoll_create1(0); struct epoll_event e = {.events = EPOLLIN}; epoll_ctl(set, EPOLL_CTL_ADD, r->fd, &e); for (;;) if (epoll_wait(set, &e, 1, -1) > 0) { long n = read(r->fd, b, 1 + rnd(&r->seed) % sizeof b); if (n > 0) r->got.bytes += n; } return 0; }
int main(int argc, char **argv) {
  self = argv[0]; signal(SIGUSR1, handler);
  if (argc == 4) {
    int fd = atoi(argv[2]), out = atoi(argv[3]); Reader r = {.fd = fd, .seed = 77};
    if (!strcmp(argv[1], "done")) return 0;
    if (!strcmp(argv[1], "replaced")) { pthread_t t[2]; Reader two[2] = {{.fd = fd, .seed = 5}, {.fd = fd, .seed = 6}}; for (int i = 0; i < 2; i++) pthread_create(&t[i], 0, some, &two[i]); if (write(out, "x", 1) != 1) return 1; while (!two[0].got.bytes && !two[1].got.bytes) usleep(100); execl("/proc/self/exe", self, "done", argv[2], argv[3], (char *)0); return 1; }
    if (!strcmp(argv[1], "says") && write(out, "x", 1) != 1) return 1;
    reads(&r); return write(out, &r.got, sizeof r.got) == sizeof r.got ? 0 : 1;
  }
  all = atol(argv[1]) * 1000; every_byte_once(); both_ways(); what_is_left(); return 0;
}
