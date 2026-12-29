// How a program ends by a signal when not every thread blocks it, and when its handler raises it again. Each case is a
// run of this program by itself; what it prints is what the same source prints on Linux.
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

static void* blocks_all(void* a) {
  sigset_t all;
  sigfillset(&all);
  pthread_sigmask(SIG_SETMASK, &all, 0);
  sleep(2);
  return 0;
}
static void* waits_for_hup(void* a) {
  sigset_t set;
  int got = 0;
  sigemptyset(&set);
  sigaddset(&set, SIGHUP);
  sigwait(&set, &got);
  printf("sigwait took %d\n", got);
  fflush(stdout);
  return 0;
}
static void none(int s) {}
static void again(int s, siginfo_t* i, void* c) { raise(s); }

static int run(const char* what) {
  pthread_t t;
  sigset_t hup;
  sigemptyset(&hup);
  sigaddset(&hup, SIGHUP);
  signal(SIGUSR1, none);
  if (!strncmp(what, "again", 5)) {
    struct sigaction a;
    memset(&a, 0, sizeof(a));
    a.sa_sigaction = again;
    a.sa_flags = SA_RESETHAND | SA_SIGINFO;
    sigfillset(&a.sa_mask);
    sigaction(SIGTERM, &a, 0);
    if (strcmp(what, "again-kill")) raise(SIGTERM); else kill(getpid(), SIGTERM);
  } else if (!strcmp(what, "sigwait")) {
    pthread_sigmask(SIG_BLOCK, &hup, 0);
    pthread_create(&t, 0, waits_for_hup, 0);
    usleep(200000);
    pthread_sigmask(SIG_UNBLOCK, &hup, 0);
    pthread_sigmask(SIG_BLOCK, &hup, 0);
    kill(getpid(), SIGHUP);
    pthread_join(t, 0);
  } else {
    pthread_create(&t, 0, blocks_all, 0);
    usleep(200000);
    if (!strcmp(what, "all-block")) pthread_sigmask(SIG_BLOCK, &hup, 0);
    if (!strcmp(what, "thread-blocks")) pthread_kill(t, SIGHUP);
    else if (!strcmp(what, "thread-self")) pthread_kill(pthread_self(), SIGHUP);
    else kill(getpid(), SIGHUP);
    pthread_join(t, 0);
  }
  return 9;
}

int main(int argc, char** argv) {
  static const char* const cases[] = {"other-blocks", "all-block", "thread-blocks", "thread-self", "sigwait", "again", "again-kill"};
  if (argc > 1) return run(argv[1]);
  for (unsigned i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
    char* args[] = {argv[0], (char*) cases[i], 0};
    pid_t pid;
    int status = 0;
    int failed = posix_spawn(&pid, argv[0], 0, 0, args, environ);
    if (failed || waitpid(pid, &status, 0) != pid) { printf("%s: no run, %s\n", cases[i], strerror(failed)); continue; }
    if (WIFSIGNALED(status)) printf("%s: signal %d\n", cases[i], WTERMSIG(status));
    else printf("%s: exit %d\n", cases[i], WEXITSTATUS(status));
    fflush(stdout);
  }
  return 0;
}
