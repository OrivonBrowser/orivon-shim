// builds: exceptions asyncify
// Signals and the terminal, one case for each first argument.
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/time.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api.h>

static volatile int got[64];
static void heard(int signal_number) {
  got[signal_number]++;
  printf("heard %d\n", signal_number);
}
static void quiet(int signal_number) { got[signal_number]++; }

/* Waits on a futex, which needs no call of its own to the kernel, and takes what signals arrive meanwhile. */
static void milliseconds(long ms) {
  static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
  static pthread_cond_t never = PTHREAD_COND_INITIALIZER;
  struct timespec until;
  clock_gettime(CLOCK_REALTIME, &until);
  until.tv_nsec += (ms % 1000) * 1000000L;
  until.tv_sec += ms / 1000 + until.tv_nsec / 1000000000L;
  until.tv_nsec %= 1000000000L;
  pthread_mutex_lock(&mutex);
  while (pthread_cond_timedwait(&never, &mutex, &until) == 0) {}
  pthread_mutex_unlock(&mutex);
}

static pthread_t main_thread;
static void *sends_to_main(void *unused) {
  (void)unused;
  milliseconds(150);
  pthread_kill(main_thread, SIGUSR1);
  return 0;
}

static _Thread_local int which;
static volatile int heard_by[3];
static void heard_by_thread(int signal_number) { (void)signal_number; heard_by[which]++; }
static void *idles(void *number) {
  which = (int)(long)number;
  for (int i = 0; i < 8; i++) milliseconds(50);
  return 0;
}

static void print_bytes(const char *bytes, int count) {
  printf("got %d:", count);
  for (int i = 0; i < count; i++) printf(" %02x", (unsigned char)bytes[i]);
  printf("\n");
}

static void print_tty(void) {
  __wasi_tty_t tty;
  int error = __wasi_tty_get(&tty);
  printf("tty %d %u %u %u %u in%d out%d err%d echo%d line%d\n", error, tty.cols, tty.rows, tty.width, tty.height,
         tty.stdin_tty, tty.stdout_tty, tty.stderr_tty, tty.echo, tty.line_buffered);
}

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IONBF, 0);
  main_thread = pthread_self();

  if (!strcmp(mode, "raise")) {
    printf("before\n");
    raise(atoi(argv[2]));
    printf("after\n");
    return 3;
  }
  if (!strcmp(mode, "default-after-handler")) {
    signal(SIGUSR2, heard);
    raise(atoi(argv[2]));
    printf("after\n");
    return 3;
  }
  if (!strcmp(mode, "abort")) {
    printf("aborting\n");
    abort();
  }
  if (!strcmp(mode, "handled")) {
    signal(SIGTERM, heard);
    signal(SIGINT, SIG_IGN);
    raise(SIGINT);
    raise(SIGTERM);
    raise(SIGCHLD);
    raise(SIGWINCH);
    printf("got %d\n", got[SIGTERM]);
    return 4;
  }
  if (!strcmp(mode, "kill")) {
    signal(SIGUSR1, heard);
    int to[] = {getpid(), 0, -1, 999999};
    const char *names[] = {"self", "0", "-1", "999999"};
    for (int i = 0; i < 4; i++) {
      errno = 0;
      int result = kill(to[i], SIGUSR1);
      printf("kill %s %d %d\n", names[i], result, errno);
    }
    printf("zero %d\n", kill(getpid(), 0));
    printf("got %d\n", got[SIGUSR1]);
    return 0;
  }
  if (!strcmp(mode, "blocked")) {
    signal(SIGUSR1, heard);
    sigset_t set;
    sigemptyset(&set);
    sigaddset(&set, SIGUSR1);
    pthread_sigmask(SIG_BLOCK, &set, 0);
    kill(getpid(), SIGUSR1);
    printf("blocked %d\n", got[SIGUSR1]);
    pthread_sigmask(SIG_UNBLOCK, &set, 0);
    printf("unblocked %d\n", got[SIGUSR1]);
    return 0;
  }
  if (!strcmp(mode, "threads")) {
    signal(SIGUSR1, heard_by_thread);
    pthread_t one, two;
    pthread_create(&one, 0, idles, (void *)1L);
    pthread_create(&two, 0, idles, (void *)2L);
    milliseconds(100);
    kill(getpid(), SIGUSR1);
    milliseconds(100);
    printf("process %d %d %d\n", heard_by[0], heard_by[1], heard_by[2]);
    pthread_kill(one, SIGUSR1);
    milliseconds(150);
    printf("thread %d %d %d\n", heard_by[0], heard_by[1], heard_by[2]);
    pthread_join(one, 0);
    pthread_join(two, 0);
    return 0;
  }
  if (!strcmp(mode, "interrupt-read") || !strcmp(mode, "interrupt-poll") || !strcmp(mode, "interrupt-futex")) {
    signal(SIGUSR1, heard);
    pthread_t sender;
    pthread_create(&sender, 0, sends_to_main, 0);
    errno = 0;
    if (!strcmp(mode, "interrupt-read")) {
      char byte = 0;
      int result = (int)read(0, &byte, 1);
      printf("read %d %c\n", result, byte);
    } else if (!strcmp(mode, "interrupt-poll")) {
      struct pollfd input = {0, POLLIN, 0};
      int result = poll(&input, 1, 3000);
      printf("poll %d %d\n", result, result < 0 ? errno : 0);
    } else {
      pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
      pthread_cond_t never = PTHREAD_COND_INITIALIZER;
      struct timespec until;
      clock_gettime(CLOCK_REALTIME, &until);
      until.tv_sec += 1;
      pthread_mutex_lock(&mutex);
      int result = 0;
      while (result == 0) result = pthread_cond_timedwait(&never, &mutex, &until);
      printf("cond %s\n", result == ETIMEDOUT ? "timed out" : "other");
    }
    pthread_join(sender, 0);
    return 0;
  }
  if (!strcmp(mode, "sleep")) {
    /* argv[2] is the signal; one with no handler and nothing to do by default must not cut the sleep short. */
    if (argc > 3) signal(atoi(argv[2]), quiet);
    else signal(SIGUSR2, quiet);
    if (__wasi_proc_raise_interval(atoi(argv[2]), 100000000ull, 0)) return 1;
    struct timespec before, after, left = {0, 400000000};
    clock_gettime(CLOCK_MONOTONIC, &before);
    errno = 0;
    int result = nanosleep(&left, &left);
    clock_gettime(CLOCK_MONOTONIC, &after);
    long ms = (after.tv_sec - before.tv_sec) * 1000 + (after.tv_nsec - before.tv_nsec) / 1000000;
    printf("slept %d %d %s\n", result, result ? errno : 0, ms >= 390 ? "all" : "part");
    return 0;
  }
  if (!strcmp(mode, "timer")) {
    signal(SIGALRM, quiet);
    struct itimerval every = {{0, 60000}, {0, 60000}};
    printf("set %d\n", setitimer(ITIMER_REAL, &every, 0));
    milliseconds(500);
    printf("repeated %s\n", got[SIGALRM] >= 4 ? "yes" : "no");
    struct itimerval off = {{0, 0}, {0, 0}};
    setitimer(ITIMER_REAL, &off, 0);
    int count = got[SIGALRM];
    milliseconds(200);
    printf("cancelled %s\n", count == got[SIGALRM] ? "yes" : "no");
    if (__wasi_proc_raise_interval(SIGALRM, 50000000ull, 0)) return 1;
    milliseconds(300);
    printf("once %d\n", got[SIGALRM] - count);
    /* Replacing: the second time wins over the first. */
    count = got[SIGALRM];
    if (__wasi_proc_raise_interval(SIGALRM, 50000000ull, 0)) return 1;
    if (__wasi_proc_raise_interval(SIGALRM, 10000000000ull, 0)) return 1;
    milliseconds(200);
    printf("replaced %d\n", got[SIGALRM] - count);
    return 0;
  }
  if (!strcmp(mode, "spin")) {
    /* Computing: the signal is heard at the next call, not before. */
    signal(SIGALRM, quiet);
    if (__wasi_proc_raise_interval(SIGALRM, 50000000ull, 0)) return 1;
    for (volatile long i = 0; i < 400000000L && !got[SIGALRM]; i++) {}
    printf("while computing %d\n", got[SIGALRM]);
    milliseconds(10);
    printf("after a call %d\n", got[SIGALRM]);
    return 0;
  }
  if (!strcmp(mode, "site")) {
    if (argc > 2) signal(atoi(argv[2]), heard);
    printf("ready\n");
    for (int i = 0; i < 100; i++) {
      milliseconds(20);
      if (argc > 2 && got[atoi(argv[2])]) return 9;
    }
    return 5;
  }
  if (!strcmp(mode, "tty")) {
    printf("isatty %d %d %d\n", isatty(0), isatty(1), isatty(2));
    print_tty();
    struct winsize size;
    int result = ioctl(1, TIOCGWINSZ, &size);
    printf("winsize %d %d %d\n", result, size.ws_col, size.ws_row);
    struct termios modes;
    result = tcgetattr(0, &modes);
    printf("modes %d icanon%d echo%d\n", result, !!(modes.c_lflag & ICANON), !!(modes.c_lflag & ECHO));
    return 0;
  }
  if (!strcmp(mode, "lines")) {
    char bytes[64];
    int count;
    printf("ready\n");
    while ((count = (int)read(0, bytes, sizeof bytes)) > 0) print_bytes(bytes, count);
    printf("end %d\n", count);
    return 0;
  }
  if (!strcmp(mode, "raw")) {
    struct termios modes;
    tcgetattr(0, &modes);
    cfmakeraw(&modes);
    tcsetattr(0, TCSANOW, &modes);
    print_tty();
    char bytes[64];
    int count;
    while ((count = (int)read(0, bytes, sizeof bytes)) > 0) {
      print_bytes(bytes, count);
      if (bytes[count - 1] == 'q') break;
    }
    return 0;
  }
  if (!strcmp(mode, "secret")) {
    struct termios modes;
    tcgetattr(0, &modes);
    modes.c_lflag &= ~ECHO;
    tcsetattr(0, TCSANOW, &modes);
    char bytes[64];
    printf("ready\n");
    int count = (int)read(0, bytes, sizeof bytes);
    print_bytes(bytes, count);
    return 0;
  }
  if (!strcmp(mode, "winch")) {
    signal(SIGWINCH, quiet);
    printf("ready\n");
    while (!got[SIGWINCH]) milliseconds(10);
    print_tty();
    return 0;
  }
  return 64;
}
