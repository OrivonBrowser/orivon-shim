// Waiting for things: inotify, timerfd, signalfd, ppoll and SIGIO, one argument for each.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/signalfd.h>
#include <sys/stat.h>
#include <sys/timerfd.h>
#include <unistd.h>

static int notify;

static void events(void) {
  static char buffer[4096] __attribute__((aligned(8)));
  int length = read(notify, buffer, sizeof buffer);
  for (char *at = buffer; length > 0 && at < buffer + length;) {
    struct inotify_event *event = (struct inotify_event *)at;
    printf("%d %x %s\n", event->wd, event->mask, event->len ? event->name : "-");
    at += sizeof *event + event->len;
  }
}

static void make(const char *path, const char *text) {
  int file = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  write(file, text, strlen(text));
  close(file);
}

static void watching(void) {
  notify = inotify_init1(IN_NONBLOCK);
  mkdir("d", 0755);
  inotify_add_watch(notify, "d", IN_ALL_EVENTS);
  make("d/a", "x");
  events();
  rename("d/a", "d/b");
  unlink("d/b");
  events();
  inotify_rm_watch(notify, 1);
  events();
}

// The test writes outside/new, then changes and removes it, each when the program says it is ready.
static void outside(void) {
  notify = inotify_init1(IN_NONBLOCK);
  mkdir("outside", 0755);
  inotify_add_watch(notify, "outside", IN_CREATE | IN_MODIFY | IN_CLOSE_WRITE | IN_DELETE);
  for (int i = 0; i < 3; i++) {
    printf("ready %d\n", i);
    fflush(stdout);
    struct pollfd ready = {.fd = notify, .events = POLLIN};
    poll(&ready, 1, 2000);
    usleep(100000);
    events();
  }
}

static void timers(void) {
  int timer = timerfd_create(CLOCK_MONOTONIC, 0);
  struct itimerspec set = {.it_value = {0, 20000000}};
  timerfd_settime(timer, 0, &set, 0);
  struct pollfd p = {.fd = timer, .events = POLLIN};
  int r = poll(&p, 1, 1000);
  uint64_t count = 0;
  r += read(timer, &count, 8);
  printf("timer %d %llu\n", r, (unsigned long long)count);

  sigset_t set_of;
  sigemptyset(&set_of);
  sigaddset(&set_of, SIGTERM);
  sigprocmask(SIG_BLOCK, &set_of, 0);
  int signals = signalfd(-1, &set_of, SFD_NONBLOCK);
  kill(getpid(), SIGTERM);
  struct signalfd_siginfo info = {0};
  r = read(signals, &info, sizeof info);
  printf("signal %d %u\n", r, info.ssi_signo);
}

static volatile int heard;
static void handler(int s) { heard = s; }

static void waits(void) {
  int ends[2];
  pipe(ends);
  struct pollfd p = {.fd = ends[0]};
  close(ends[1]);
  int r = poll(&p, 1, 0);
  printf("asks nothing %d %d\n", r, p.revents == POLLHUP);

  signal(SIGUSR1, handler);
  signal(SIGIO, handler);
  sigset_t block, open_mask;
  sigemptyset(&block);
  sigaddset(&block, SIGUSR1);
  sigprocmask(SIG_BLOCK, &block, &open_mask);
  raise(SIGUSR1);
  struct timespec second = {1, 0};
  r = ppoll(0, 0, &second, &open_mask);
  printf("pending %d %d %d\n", r, r < 0 && errno == EINTR, heard == SIGUSR1);

  pipe(ends);
  fcntl(ends[0], F_SETOWN, getpid());
  fcntl(ends[0], F_SETFL, O_ASYNC);
  heard = 0;
  write(ends[1], "x", 1);
  for (int i = 0; i < 100 && !heard; i++) usleep(2000);
  int waiting = 0;
  ioctl(ends[0], FIONREAD, &waiting);
  printf("sigio %d %d\n", heard == SIGIO, waiting);
  printf("pipe %d\n", fcntl(ends[1], F_SETPIPE_SZ, 5000));
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  const char *what = argc > 1 ? argv[1] : "";
  if (!strcmp(what, "watching")) watching();
  if (!strcmp(what, "outside")) outside();
  if (!strcmp(what, "timers")) timers();
  if (!strcmp(what, "waits")) waits();
  return 0;
}
