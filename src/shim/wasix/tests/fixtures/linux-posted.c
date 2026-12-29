// builds: asyncify
// Small writes to sockets, pipes and event counters, which a thread of the host goes on from without an answer: nobody may
// find one missing whom the writer has told of it. Prints what Linux prints.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/eventfd.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

static void pair (int ends[2]) {
  struct sockaddr_in at = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
  socklen_t size = sizeof at;
  int listener = socket(AF_INET, SOCK_STREAM, 0);
  if (bind(listener, (struct sockaddr *)&at, sizeof at) != 0 || listen(listener, 1) != 0) { perror("listen"); exit(1); }
  getsockname(listener, (struct sockaddr *)&at, &size);
  ends[0] = socket(AF_INET, SOCK_STREAM, 0);
  if (connect(ends[0], (struct sockaddr *)&at, sizeof at) != 0) { perror("connect"); exit(1); }
  ends[1] = accept(listener, NULL, NULL);
  close(listener);
}
static void no_wait (int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

// Two threads that take turns: `turn` says whose it is.
static atomic_int turn;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static void await (int whose) {
  pthread_mutex_lock(&lock);
  while (turn != whose) pthread_cond_wait(&changed, &lock);
  pthread_mutex_unlock(&lock);
}
static void hand (int to) {
  pthread_mutex_lock(&lock);
  turn = to;
  pthread_cond_broadcast(&changed);
  pthread_mutex_unlock(&lock);
}

enum { ROUNDS = 1500 };
static int from, into;
static int missing;

static void *teller (void *of) {
  uint64_t one = 1;
  for (int round = 0; round < ROUNDS; round++) {
    await(0);
    if (write(into, &one, 8) != 8) missing += 1000000;
    hand(1);
  }
  return of;
}

// What a thread wrote is there for the one it woke, however that one looks.
static void told (const char *what, int reads, int writes) {
  pthread_t thread;
  char room[64];
  from = reads; into = writes; missing = 0; turn = 0;
  no_wait(from); no_wait(into);
  int loop = epoll_create1(0);
  struct epoll_event event = { .events = EPOLLIN };
  epoll_ctl(loop, EPOLL_CTL_ADD, from, &event);
  if (epoll_wait(loop, &event, 1, 0) != 0) missing++;
  pthread_create(&thread, NULL, teller, NULL);
  for (int round = 0; round < ROUNDS; round++) {
    await(1);
    struct pollfd look = { .fd = from, .events = POLLIN };
    int waiting = 0;
    if (epoll_wait(loop, &event, 1, 0) != 1) missing++;
    if (round % 3 == 1 && poll(&look, 1, 0) != 1) missing++;
    if (round % 3 == 2 && (ioctl(from, FIONREAD, &waiting) != 0 || waiting != 8)) missing += ioctl(from, FIONREAD, &waiting) == 0;
    if (read(from, room, sizeof room) != 8) missing++;
    if (read(from, room, sizeof room) != -1 || errno != EAGAIN) missing++;
    // An event loop that has work asks so at every turn.
    for (int turn_ = 0; turn_ < 3; turn_++) if (epoll_wait(loop, &event, 1, 0) != 0) missing++;
    hand(0);
  }
  pthread_join(thread, NULL);
  close(loop);
  printf("%s: %d missing\n", what, missing);
}

// recv with MSG_DONTWAIT, which a thread may answer by itself.
static void peeked (void) {
  int ends[2];
  pthread_t thread;
  char room[64];
  pair(ends);
  from = ends[1]; into = ends[0]; missing = 0; turn = 0;
  pthread_create(&thread, NULL, teller, NULL);
  for (int round = 0; round < ROUNDS; round++) {
    await(1);
    if (recv(from, room, 1, MSG_PEEK | MSG_DONTWAIT) != 1) missing++;
    if (recv(from, room, sizeof room, MSG_DONTWAIT) != 8) missing++;
    if (recv(from, room, sizeof room, MSG_DONTWAIT) != -1 || errno != EAGAIN) missing++;
    hand(0);
  }
  pthread_join(thread, NULL);
  close(ends[0]); close(ends[1]);
  printf("a look that does not wait: %d missing\n", missing);
}

static void *odd (void *of) {
  for (int round = 0; round < ROUNDS; round++) {
    char byte = 'b';
    await(1);
    if (write(into, &byte, 1) != 1) missing++;
    hand(0);
  }
  return of;
}

// Two threads that write to one socket in turn: their bytes lie in that order.
static void ordered (void) {
  int ends[2];
  pthread_t thread;
  char all[2 * ROUNDS];
  pair(ends);
  into = ends[0]; missing = 0; turn = 0;
  pthread_create(&thread, NULL, odd, NULL);
  for (int round = 0; round < ROUNDS; round++) {
    char byte = 'a';
    await(0);
    if (write(into, &byte, 1) != 1) missing++;
    hand(1);
  }
  pthread_join(thread, NULL);
  if (recv(ends[1], all, sizeof all, MSG_WAITALL) != (ssize_t)sizeof all) missing++;
  for (int at = 0; at < 2 * ROUNDS; at++) if (all[at] != (at % 2 == 0 ? 'a' : 'b')) missing++;
  close(ends[0]); close(ends[1]);
  printf("two that write in turn: %d wrong\n", missing);
}

static void ends_after (const char *how) {
  int ends[2];
  char room[16];
  pair(ends);
  write(ends[0], "abc", 3);
  write(ends[0], "de", 2);
  if (strcmp(how, "close") == 0) close(ends[0]);
  else if (strcmp(how, "shutdown") == 0) shutdown(ends[0], SHUT_WR);
  else {
    struct linger now = { 1, 0 };
    setsockopt(ends[0], SOL_SOCKET, SO_LINGER, &now, sizeof now);
    close(ends[0]);
  }
  ssize_t first = recv(ends[1], room, 5, MSG_WAITALL);
  int error = first < 0 ? errno : 0;
  ssize_t next = read(ends[1], room, sizeof room);
  if (strcmp(how, "reset") == 0) printf("reset: %s\n", first < 0 && error == ECONNRESET ? "ECONNRESET" : first == 5 && next < 0 && errno == ECONNRESET ? "ECONNRESET" : "?");
  else printf("%s: %zd %zd\n", how, first, next);
  close(ends[1]);
}

// A writer that does not wait is stopped once nobody reads, and what it was told it wrote is what arrives.
static void full (const char *what, int reads, int writes) {
  char small[100], room[5000];
  long wrote = 0, read_ = 0;
  no_wait(reads); no_wait(writes);
  for (;;) {
    for (int at = 0; at < 100; at++) small[at] = (char)((wrote + at) % 101);
    ssize_t part = write(writes, small, sizeof small);
    if (part < 0) break;
    wrote += part;
    if (wrote > 64 << 20) break;
  }
  int stopped = errno == EAGAIN && wrote <= 64 << 20, right = 1;
  struct pollfd look = { .fd = writes, .events = POLLOUT };
  int roomy = poll(&look, 1, 0);
  for (;;) {
    ssize_t part = read(reads, room, sizeof room);
    if (part <= 0) break;
    for (int at = 0; at < part; at++) if (room[at] != (char)((read_ + at) % 101)) right = 0;
    read_ += part;
  }
  printf("%s: stopped %d, room %d, arrived %d, in order %d, room %d\n", what, stopped, roomy, read_ == wrote, right, poll(&look, 1, 0));
}

static void *slow_reader (void *of) {
  char room[777];
  long got = 0;
  int right = 1;
  for (;;) {
    ssize_t part = read(from, room, sizeof room);
    if (part <= 0) break;
    for (int at = 0; at < part; at++) if (room[at] != (char)((got + at) % 101)) right = 0;
    got += part;
    if (got % 50 == 0) sched_yield();
  }
  printf("a writer that waits for room: %ld bytes, in order %d\n", got, right);
  return of;
}

static void waits_for_room (void) {
  int ends[2];
  pthread_t thread;
  char small[300];
  long wrote = 0;
  pair(ends);
  from = ends[1];
  pthread_create(&thread, NULL, slow_reader, NULL);
  for (int round = 0; round < 6000; round++) {
    for (int at = 0; at < 300; at++) small[at] = (char)((wrote + at) % 101);
    wrote += write(ends[0], small, sizeof small);
  }
  close(ends[0]);
  pthread_join(thread, NULL);
  close(ends[1]);
}

static void nobody (const char *what, int reads, int writes) {
  struct pollfd look = { .fd = writes, .events = POLLOUT };
  signal(SIGPIPE, SIG_IGN);
  write(writes, "x", 1);
  char byte;
  read(reads, &byte, 1);
  close(reads);
  int tries = 0;
  // The first write to a connection that is gone may still be taken.
  while (write(writes, "x", 1) == 1 && ++tries < 100) poll(&look, 1, 1);
  int error = errno;
  if (error == ECONNRESET) { write(writes, "x", 1); error = errno; }
  printf("%s: %s, soon %d\n", what, error == EPIPE ? "EPIPE" : strerror(error), tries <= 1);
  close(writes);
}

static void *adds (void *of) {
  uint64_t two = 2;
  for (int round = 0; round < ROUNDS; round++) write(*(int *)of, &two, 8);
  return NULL;
}

static void counter (void) {
  pthread_t threads[3];
  int fd = eventfd(0, EFD_NONBLOCK);
  uint64_t sum = 0, value, most = UINT64_MAX, nearly = UINT64_MAX - 1;
  for (int index = 0; index < 3; index++) pthread_create(&threads[index], NULL, adds, &fd);
  for (int index = 0; index < 3; index++) pthread_join(threads[index], NULL);
  while (read(fd, &value, 8) == 8) sum += value;
  printf("three that count: %d\n", sum == 6 * ROUNDS);
  ssize_t refused = write(fd, &most, 8);
  int why = errno;
  ssize_t brief = write(fd, &value, 4);
  printf("refused: %zd %d, %zd %d\n", refused, why == EINVAL, brief, errno == EINVAL);
  ssize_t taken = write(fd, &nearly, 8);
  value = 1;
  ssize_t over = write(fd, &value, 8);
  printf("nearly full: %zd, %zd %d\n", taken, over, errno == EAGAIN);
  close(fd);
}

static atomic_int handled;
static void on_signal (int signal) { (void)signal; handled++; }
static atomic_int over;
static void *writes_on (void *of) {
  int fd = eventfd(0, EFD_NONBLOCK);
  uint64_t one = 1;
  while (!over) write(fd, &one, 8);
  close(fd);
  return of;
}

static void signalled (void) {
  pthread_t thread;
  struct sigaction action = { .sa_handler = on_signal };
  sigaction(SIGUSR1, &action, NULL);
  pthread_create(&thread, NULL, writes_on, NULL);
  int answered = 0;
  for (int round = 1; round <= 50; round++) {
    pthread_kill(thread, SIGUSR1);
    for (int wait = 0; wait < 2000 && handled < round; wait++) usleep(1000);
    answered += handled == round;
  }
  over = 1;
  pthread_join(thread, NULL);
  printf("signals to one that only writes: %d\n", answered);
}

static void *writes_and_ends (void *of) {
  write(into, "last", 4);
  return of;
}

static void ended_thread (void) {
  int ends[2];
  char room[16] = "";
  pthread_t thread;
  pair(ends);
  into = ends[0];
  pthread_create(&thread, NULL, writes_and_ends, NULL);
  pthread_join(thread, NULL);
  ssize_t got = recv(ends[1], room, sizeof room, MSG_DONTWAIT);
  printf("a thread that ended: %zd %s\n", got, room);
}

// Another program reads, and this one is over as soon as it has written: by a crash, after so many bytes one at a time.
static void last_words (int crash) {
  int ends[2], answer[2];
  pair(ends);
  pipe(answer);
  fflush(stdout);
  if (fork() == 0) {
    setsid();
    close(ends[0]); close(answer[1]);
    char said[16] = "", more[100] = "";
    read(answer[0], &said, 1);
    recv(ends[1], more, crash ? crash : 6, MSG_WAITALL);
    printf("a program that ended: %s\n", more);
    printf("then the end: %zd\n", recv(ends[1], more, sizeof more, 0));
    fflush(stdout);
    _exit(0);
  }
  close(ends[1]); close(answer[0]);
  write(answer[1], "x", 1);
  if (crash) {
    for (int at = 0; at < crash; at++) write(ends[0], &"goodby"[at % 6], 1);
    __builtin_trap();
  }
  write(ends[0], "good", 4);
  write(ends[0], "by", 2);
  _exit(0);
}

int main (int count_, char **args) {
  int ends[2];
  int status;
  // As a program another started, which is told of what it may do by itself anew.
  if (count_ > 1 && strcmp(args[1], "child") == 0) {
    pid_t child = fork();
    if (child != 0) return waitpid(child, &status, 0) == child && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
  } else if (count_ > 1) last_words(atoi(args[1]));
  pair(ends);
  told("a connection", ends[1], ends[0]);
  close(ends[0]); close(ends[1]);
  pipe(ends);
  told("a pipe", ends[0], ends[1]);
  close(ends[0]); close(ends[1]);
  int count = eventfd(0, 0);
  told("an event counter", count, count);
  close(count);
  peeked();
  ordered();
  ends_after("close");
  ends_after("shutdown");
  ends_after("reset");
  pair(ends);
  full("a full connection", ends[1], ends[0]);
  close(ends[0]); close(ends[1]);
  pipe(ends);
  full("a full pipe", ends[0], ends[1]);
  close(ends[0]); close(ends[1]);
  waits_for_room();
  pair(ends);
  nobody("a connection nobody reads", ends[1], ends[0]);
  pipe(ends);
  nobody("a pipe nobody reads", ends[0], ends[1]);
  counter();
  signalled();
  ended_thread();
  last_words(0);
}
