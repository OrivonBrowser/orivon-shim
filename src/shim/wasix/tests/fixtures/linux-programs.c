// builds: asyncify
// What is between programs, run by ../linux-programs.test.ts: signals around exec, a first shared mapping and a stop,
// a daemon that outlives the program that left it, a message queue asked to tell again and again, and what is typed to
// a terminal. `linux-programs <what> <program to exec> [helper]`.

#include <errno.h>
#include <fcntl.h>
#include <mqueue.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/select.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

static volatile sig_atomic_t heard;
static void hear(int signal) { heard = signal; }

static void handle(int signal) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = hear;
  action.sa_flags = SA_RESTART;
  sigaction(signal, &action, NULL);
}

static void report(const char *what, pid_t child) {
  int status = 0;
  pid_t got;
  while ((got = waitpid(child, &status, 0)) < 0 && errno == EINTR) {}
  if (got != child) printf("%s: no child\n", what);
  else if (WIFSIGNALED(status)) printf("%s: killed by %d\n", what, WTERMSIG(status));
  else printf("%s: exit %d\n", what, WEXITSTATUS(status));
  fflush(stdout);
}

/* A child that a signal ends before it has exec'ed, or before it has left. */
static void killed_before_exec(const char *program) {
  pid_t child = vfork();
  if (child == 0) {
    kill(getpid(), SIGINT);
    execl(program, program, "nothing", (char *)NULL);
    _exit(99);
  }
  report("exec after the signal", child);
  child = vfork();
  if (child == 0) {
    int ends[2];
    kill(getpid(), SIGINT);
    if (open("/dev/null", O_RDONLY) < 0 || pipe(ends) < 0) _exit(98);
    _exit(99);
  }
  report("open after the signal", child);
}

/* A process of its own that sends `signal` to whoever it is told to. */
static pid_t sender(int ends[2], int signal) {
  if (pipe(ends) != 0) exit(2);
  pid_t helper = fork();
  if (helper == 0) {
    pid_t target = 0;
    close(ends[1]);
    if (read(ends[0], &target, sizeof target) == sizeof target) kill(target, signal);
    _exit(0);
  }
  close(ends[0]);
  return helper;
}

/* The signal reaches the child while the program it execs is being loaded. */
static void killed_while_loading(const char *program) {
  int ends[2];
  pid_t helper = sender(ends, SIGINT);
  pid_t child = vfork();
  if (child == 0) {
    pid_t self = getpid();
    write(ends[1], &self, sizeof self);
    execl(program, program, "wait", (char *)NULL);
    _exit(99);
  }
  report("signalled while loading", child);
  report("sender", helper);
}

/* A shell with a trap that is signalled while its command is being loaded. */
static void trapped_while_loading(const char *program) {
  int ends[2];
  handle(SIGTERM);
  pid_t shell = getpid();
  pid_t helper = sender(ends, SIGTERM);
  pid_t child = vfork();
  if (child == 0) {
    write(ends[1], &shell, sizeof shell);
    execl(program, program, "nothing", (char *)NULL);
    _exit(99);
  }
  report("command", child);
  report("sender", helper);
  printf("trap ran for %d\n", (int)heard);
}

/* A signal that arrives while the first shared mapping is made. */
static void signalled_while_mapping(int helped) {
  int ends[2];
  handle(SIGTERM);
  pid_t self = getpid();
  pid_t helper = helped ? sender(ends, SIGTERM) : 0;
  /* Decided while it runs, so that the module is compiled for sharing here and not at its start. */
  volatile int flags = MAP_SHARED | MAP_ANONYMOUS;
  char *shared = mmap(NULL, 4096, PROT_READ | PROT_WRITE, flags, -1, 0);
  if (helped) {
    write(ends[1], &self, sizeof self);
    while (waitpid(helper, NULL, 0) < 0 && errno == EINTR) {}
  }
  alarm(10);
  while (!heard) usleep(1000);
  printf("mapped %d, heard %d\n", shared != MAP_FAILED, (int)heard);
}

static const struct { int signal; const char *name; } watched[] = { { SIGHUP, "HUP" }, { SIGINT, "INT" }, { SIGTERM, "TERM" } };

static void dispositions(const char *stage) {
  printf("%s:", stage);
  for (int i = 0; i < 3; i++) {
    struct sigaction action;
    sigaction(watched[i].signal, NULL, &action);
    printf(" %s=%s", watched[i].name, action.sa_handler == SIG_IGN ? "ignored" : "default");
  }
  printf("\n");
  fflush(stdout);
}

static int order[8], values[8], heard_count;
static void record(int signal, siginfo_t *info, void *context) {
  if (heard_count < 8) { order[heard_count] = signal; values[heard_count] = signal == SIGUSR1 ? 0 : info->si_value.sival_int; heard_count++; }
}

/* What is sent to a stopped program: one of each standard signal, and every real-time one in the order sent. */
static void signalled_while_stopped(void) {
  int ends[2], ready[2];
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_sigaction = record;
  action.sa_flags = SA_SIGINFO;
  sigaction(SIGUSR1, &action, NULL);
  sigaction(SIGRTMIN, &action, NULL);
  if (pipe(ends) != 0 || pipe(ready) != 0) exit(2);
  pid_t child = fork();
  if (child == 0) {
    char go;
    write(ready[1], "r", 1);
    while (read(ends[0], &go, 1) != 1) {}
    int ones = 0;
    printf("real time:");
    for (int i = 0; i < heard_count; i++)
      if (order[i] == SIGUSR1) ones++; else printf(" %d", values[i]);
    printf("\nstandard: %d\n", ones);
    exit(0);
  }
  int status;
  char up;
  while (read(ready[0], &up, 1) != 1) {}
  kill(child, SIGSTOP);
  waitpid(child, &status, WUNTRACED);
  for (int i = 0; i < 5; i++) kill(child, SIGUSR1);
  for (int i = 1; i <= 3; i++) sigqueue(child, SIGRTMIN, (union sigval){ .sival_int = i });
  kill(child, SIGCONT);
  write(ends[1], "g", 1);
  report("stopped", child);
}

/* A server registers again for each message. */
static void told_again_and_again(void) {
  struct mq_attr shape = { .mq_maxmsg = 1, .mq_msgsize = 8 };
  struct sigevent none;
  char message[8];
  memset(&none, 0, sizeof none);
  none.sigev_notify = SIGEV_NONE;
  mq_unlink("/again");
  mqd_t queue = mq_open("/again", O_CREAT | O_RDWR, 0600, &shape);
  mqd_t other = mq_open("/again", O_RDWR);
  /* Any descriptor's close takes a registration back, not only the last one's. */
  mqd_t copy = dup(queue);
  int failed = 0;
  for (int i = 0; i < 30000; i++)
    if (mq_notify(queue, &none) != 0 || mq_send(queue, "x", 1, 0) != 0 || mq_receive(queue, message, sizeof message, NULL) != 1) failed++;
  printf("failed %d\n", failed);
  /* A lock taken meanwhile leaves the registration's end on close as it was. */
  int file = open("locked", O_RDWR | O_CREAT, 0600);
  struct flock lock = { .l_type = F_WRLCK, .l_whence = SEEK_SET };
  mq_notify(queue, &none);
  printf("locked %d\n", fcntl(file, F_SETLK, &lock));
  printf("closed %d\n", mq_close(copy));
  printf("registered again %d\n", mq_notify(other, &none));
  printf("closed %d %d %d\n", mq_close(queue), mq_close(other), close(file));
  mq_unlink("/again");
}

static void raw(int echo) {
  struct termios modes;
  tcgetattr(0, &modes);
  modes.c_lflag &= ~(ICANON | (echo ? 0 : ECHO));
  modes.c_cc[VMIN] = 1;
  modes.c_cc[VTIME] = 0;
  tcsetattr(0, TCSANOW, &modes);
}

static void say(const char *what) {
  printf("%s\n", what);
  fflush(stdout);
}

/* A paste longer than the terminal holds, taken a byte first. */
static void pasted(void) {
  static char block[4096];
  long total = 0, sum = 0;
  raw(0);
  say("paste now");
  ssize_t got = read(0, block, 1);
  while (got > 0) {
    for (ssize_t i = 0; i < got; i++) sum += block[i] == 'p';
    total += got;
    if (total >= 200000) break;
    got = read(0, block, total < 64 ? 1 : sizeof block);
  }
  printf("got %ld, of them %ld\n", total, sum);
}

/* An end of file typed before the program leaves line mode. */
static void end_typed_ahead(void) {
  char byte = 1;
  fd_set in;
  FD_ZERO(&in);
  FD_SET(0, &in);
  say("type the end");
  select(1, &in, NULL, NULL, NULL);
  raw(0);
  say("raw now");
  ssize_t got = read(0, &byte, 1);
  printf("read %d byte %d\n", (int)got, byte);
  fflush(stdout);
  got = read(0, &byte, 1);
  printf("read %d byte %c\n", (int)got, byte);
}

/* A program that reads raw is stopped: what is typed next is for whoever is in front. */
static void stopped_while_reading(void) {
  char byte;
  int status;
  signal(SIGTTOU, SIG_IGN);
  pid_t child = fork();
  if (child == 0) {
    setpgid(0, 0);
    tcsetpgrp(0, getpid());
    raw(0);
    say("child reads");
    if (read(0, &byte, 1) == 1) printf("child got %c\n", byte);
    exit(0);
  }
  setpgid(child, child);
  waitpid(child, &status, WUNTRACED);
  tcsetpgrp(0, getpgrp());
  say("child stopped");
  if (read(0, &byte, 1) == 1) printf("shell got %c\n", byte);
  tcsetpgrp(0, child);
  kill(-child, SIGCONT);
  say("child goes on");
  report("child", child);
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  const char *program = argc > 2 ? argv[2] : "";

  /* A program that shares named memory has the arena from its start. */
  if (!strcmp(what, "shared-name")) return shm_open("/linux-programs", O_RDONLY, 0) >= 0;
  if (!strcmp(what, "nothing")) return 0;
  if (!strcmp(what, "stopped-queue")) { signalled_while_stopped(); return 0; }
  if (!strcmp(what, "queue")) { told_again_and_again(); return 0; }
  if (!strcmp(what, "paste")) { pasted(); return 0; }
  if (!strcmp(what, "end-ahead")) { end_typed_ahead(); return 0; }
  if (!strcmp(what, "stop-reading")) { stopped_while_reading(); return 0; }
  if (!strcmp(what, "wait")) { alarm(10); for (;;) pause(); }
  if (!strcmp(what, "killed")) killed_before_exec(program);
  else if (!strcmp(what, "killed-loading")) killed_while_loading(program);
  else if (!strcmp(what, "trapped-loading")) trapped_while_loading(program);
  else if (!strcmp(what, "mapping")) signalled_while_mapping(argc > 3);
  else if (!strcmp(what, "ignore")) {
    signal(SIGHUP, SIG_IGN);
    signal(SIGINT, SIG_IGN);
    signal(SIGTERM, SIG_IGN);
    signal(SIGTERM, SIG_DFL);
    execl(program, program, "ignored", program, (char *)NULL);
    return 1;
  } else if (!strcmp(what, "ignored")) {
    dispositions("after exec");
    kill(getpid(), SIGHUP);
    kill(getpid(), SIGINT);
    printf("still here\n");
    fflush(stdout);
    pid_t child = fork();
    if (child == 0) { execl(program, program, "stage", program, "a child's exec", (char *)NULL); _exit(1); }
    report("child", child);
    char *arguments[] = { argv[0], "stage", argv[2], "spawned", NULL };
    extern char **environ;
    if (posix_spawn(&child, program, NULL, NULL, arguments, environ) != 0) return 1;
    report("spawned", child);
    signal(SIGHUP, SIG_DFL);
    execl(program, program, "stage", program, "set back before exec", (char *)NULL);
    return 1;
  } else if (!strcmp(what, "stage")) {
    dispositions(argv[3]);
  } else if (!strcmp(what, "daemon")) {
    /* What `pg_ctl start` does: the server takes a session of its own and the command ends. */
    pid_t child = fork();
    if (child != 0) { printf("server started\n"); return 0; }
    setsid();
    while (access("stop", F_OK) != 0) usleep(10000);
    static char block[4096];
    memset(block, 'd', sizeof block);
    for (int i = 0; i < 256; i++) if (write(1, block, sizeof block) < 0) break;
    close(open("done", O_WRONLY | O_CREAT, 0644));
    return 0;
  } else return 64;
  return 0;
}
