// What Linux answers for signals, timers and cancelling a thread: cut-short sleeps, queued signals, the alternate
// stack, a POSIX timer, pthread_cancel.
#define _GNU_SOURCE
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static volatile int hits, values[4], count;
static sigjmp_buf out;
static void on(int s) { (void)s; hits++; }
static void info(int s, siginfo_t *si, void *u) { (void)s; (void)u; if (count < 4) values[count++] = si->si_value.sival_int; hits++; }
static volatile int seen, last, wrong;
static void in_order(int s, siginfo_t *si, void *u) { (void)s; (void)u; if (si->si_value.sival_int != last + 1) wrong++; last = si->si_value.sival_int; seen++; }
static void *storm(void *arg) {
  (void)arg;
  for (int i = 1; i <= 200; i++) while (sigqueue(getpid(), SIGRTMIN + 2, (union sigval){.sival_int = i}) && errno == EAGAIN) usleep(1000);
  return 0;
}
static void leave(int s) { (void)s; siglongjmp(out, 1); }
static void arm(int ms) { struct itimerval it = {{0, 0}, {0, ms * 1000}}; setitimer(ITIMER_REAL, &it, 0); }
static void cleanup(void *x) { (void)x; puts("cleanup"); }
static int ends[2];
static void *reader(void *arg) {
  char c;
  pthread_cleanup_push(cleanup, 0);
  if (arg) read(ends[0], &c, 1); else { struct pollfd f = {ends[0], POLLIN, 0}; poll(&f, 1, -1); }
  pthread_cleanup_pop(0);
  return "returned";
}

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "after")) return 3;
  setvbuf(stdout, 0, _IONBF, 0);
  struct sigaction sa = {0};
  sa.sa_handler = on;
  sigaction(SIGALRM, &sa, 0);
  struct timespec two = {2, 0}, left = {0, 0};
  arm(100);
  int r = nanosleep(&two, &left);
  printf("nanosleep %d %d left %d\n", r, errno == EINTR, (int)left.tv_sec);
  errno = 0; arm(100); r = pause(); printf("pause %d %d\n", r, errno == EINTR);
  pipe(ends);
  char c;
  errno = 0; arm(100); r = read(ends[0], &c, 1); printf("read %d %d\n", r, errno == EINTR);

  int rt = SIGRTMIN + 1;
  sigset_t set, old;
  sa.sa_sigaction = info; sa.sa_flags = SA_SIGINFO; sigfillset(&sa.sa_mask);
  sigaction(rt, &sa, 0);
  sigemptyset(&set); sigaddset(&set, rt); sigprocmask(SIG_BLOCK, &set, &old);
  for (int i = 1; i <= 3; i++) sigqueue(getpid(), rt, (union sigval){.sival_int = i});
  sigpending(&set); printf("pending %d\n", sigismember(&set, rt));
  sigprocmask(SIG_SETMASK, &old, 0);
  printf("queued %d %d %d\n", values[0], values[1], values[2]);

  static char stack[65536];
  stack_t alt = {.ss_sp = stack, .ss_size = sizeof stack};
  printf("sigaltstack %d\n", sigaltstack(&alt, 0));
  memset(&sa, 0, sizeof sa); sa.sa_handler = leave; sa.sa_flags = SA_ONSTACK; sigaction(SIGUSR1, &sa, 0);
  if (!sigsetjmp(out, 1)) raise(SIGUSR1);
  sigaltstack(0, &alt); printf("left the handler %d\n", alt.ss_flags);

  timer_t timer;
  struct sigevent ev = {0};
  ev.sigev_notify = SIGEV_SIGNAL; ev.sigev_signo = rt; ev.sigev_value.sival_int = 7;
  count = 0; hits = 0;
  r = timer_create(CLOCK_MONOTONIC, &ev, &timer);
  struct itimerspec it = {{0, 0}, {0, 100000000}};
  printf("timer %d %d\n", r, timer_settime(timer, 0, &it, 0));
  while (!hits) nanosleep(&two, 0);
  printf("expired %d\n", values[0]);

  memset(&sa, 0, sizeof sa); sa.sa_sigaction = in_order; sa.sa_flags = SA_SIGINFO | SA_RESTART; sigaction(SIGRTMIN + 2, &sa, 0);
  pthread_t sender;
  sigset_t mine, before;
  sigemptyset(&mine); sigaddset(&mine, SIGRTMIN + 2);
  pthread_sigmask(SIG_BLOCK, &mine, &before);
  pthread_create(&sender, 0, storm, 0);
  pthread_sigmask(SIG_SETMASK, &before, 0);
  pthread_join(sender, 0);
  for (int i = 0; i < 200 && seen < 200; i++) usleep(5000);
  printf("storm %d %d\n", seen, wrong);

  memset(&sa, 0, sizeof sa); sa.sa_handler = on; sigaction(SIGUSR2, &sa, 0);
  hits = 0;
  int status;
  pid_t child = vfork();
  if (child == 0) {
    raise(SIGUSR2);
    execl("/proc/self/exe", "self", "after", (char *)0);
    _exit(9);
  }
  waitpid(child, &status, 0);
  printf("vfork handled %d exit %d\n", hits, WIFEXITED(status) ? WEXITSTATUS(status) : -1);

  for (long by_read = 0; by_read < 2; by_read++) {
    pthread_t t; void *result;
    pthread_create(&t, 0, reader, (void *)by_read);
    usleep(100000);
    int cancelled = pthread_cancel(t), joined = pthread_join(t, &result);
    printf("cancel %d %d %d\n", cancelled, joined, result == PTHREAD_CANCELED);
  }
  return 0;
}
