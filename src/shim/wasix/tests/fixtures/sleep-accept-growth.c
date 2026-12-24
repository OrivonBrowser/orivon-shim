// A sleep that handlers interrupt, what an accept makes and whether it waits, and memory one thread grows for another, one per
// first argument.

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static volatile int handled;
static void count(int signal) { (void)signal; handled++; write(1, "handler\n", 8); }

static pthread_t first;
/* Two signals while the first thread is asleep. */
static void *disturb(void *unused) {
  (void)unused;
  for (int i = 0; i < 2; i++) {
    usleep(150000);
    pthread_kill(first, SIGUSR1);
  }
  return 0;
}

static long now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static pthread_t disturbed(void) {
  pthread_t other;
  pthread_create(&other, 0, disturb, 0);
  return other;
}

static int sleeps(void) {
  // The handler writes at once, so each line must too, though standard output is a pipe.
  setvbuf(stdout, 0, _IOLBF, 0);
  signal(SIGUSR1, count);
  first = pthread_self();

  struct timespec until, ask = {0, 600000000};
  clock_gettime(CLOCK_MONOTONIC, &until);
  until.tv_sec += 1;
  long from = now();
  pthread_t other = disturbed();
  int result = clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &until, 0);
  printf("until result=%d whole=%d\n", result, now() - from >= 990);
  pthread_join(other, 0);

  from = now();
  other = disturbed();
  result = nanosleep(&ask, 0);
  printf("for result=%d whole=%d\n", result, now() - from >= 590 && now() - from < 900);
  pthread_join(other, 0);

  int ends[2];
  pipe(ends);
  struct pollfd watched = {ends[0], POLLIN, 0};
  from = now();
  other = disturbed();
  result = poll(&watched, 1, 5000);
  printf("poll result=%d interrupted=%d early=%d\n", result, errno == EINTR, now() - from < 2000);
  pthread_join(other, 0);

  fflush(stdout);
  return 0;
}

static int accepting(void) {
  int listener = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  bind(listener, (struct sockaddr *)&at, sizeof at);
  listen(listener, 4);
  socklen_t length = sizeof at;
  getsockname(listener, (struct sockaddr *)&at, &length);
  int client = socket(AF_INET, SOCK_STREAM, 0);
  connect(client, (struct sockaddr *)&at, sizeof at);
  // SOCK_NONBLOCK is the new socket's: the listener, which waits, goes on waiting.
  int taken = accept4(listener, 0, 0, SOCK_NONBLOCK);
  printf("taken=%d nonblocking=%d\n", taken >= 0, (fcntl(taken, F_GETFL) & O_NONBLOCK) != 0);
  fcntl(listener, F_SETFL, fcntl(listener, F_GETFL) | O_NONBLOCK);
  int result = accept4(listener, 0, 0, SOCK_NONBLOCK);
  printf("result=%d again=%d\n", result, errno == EAGAIN);
  return 0;
}

#define ROUNDS 3000
static _Atomic int published, used;
static char *volatile block;
static volatile size_t length = 64;

/* Uses each new block the moment it hears of it, with the instructions that check the size the thread knows. */
static void *use(void *unused) {
  (void)unused;
  for (int round = 1; round <= ROUNDS; round++) {
    while (published != round) __builtin_wasm_memory_atomic_wait32((int *)&published, round - 1, 100000);
    char *p = block;
    __builtin_memset(p, 1, length);
    __builtin_memcpy(p + 128, p, length);
    __atomic_fetch_add((int *)(p + 256), 1, __ATOMIC_SEQ_CST);
    used = round;
  }
  return 0;
}

static int growing(void) {
  pthread_t other;
  pthread_create(&other, 0, use, 0);
  for (int round = 1; round <= ROUNDS; round++) {
    block = sbrk(65536);
    published = round;
    __builtin_wasm_memory_atomic_notify((int *)&published, 1);
    while (used != round) {}
  }
  pthread_join(other, 0);
  printf("used=%d\n", used);
  return 0;
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  if (strcmp(which, "sleeps") == 0) return sleeps();
  if (strcmp(which, "accept") == 0) return accepting();
  if (strcmp(which, "grow") == 0) return growing();
  return 2;
}
