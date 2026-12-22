// builds: exceptions dynamic
// What goes wrong when a program ends, execs or names a size no program should, one subcommand a case. The program runs
// itself as /exec-and-end.wasm.
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;

__attribute__((import_module("wasix_32v1"), import_name("proc_spawn3")))
int proc_spawn3(const char *n, int nl, const void *argv, int argc, const void *env, int envc, const void *ops, int nops, const void *sig, int nsig, int search, const char *path, int pathl, uint32_t *out);
__attribute__((import_module("wasix_32v1"), import_name("proc_spawn")))
int proc_spawn(const char *n, int nl, int chroot, const char *a, int al, const char *pre, int prel, int in, int out, int err, const char *cwd, int cwdl, void *res);
__attribute__((import_module("wasix_32v1"), import_name("proc_exec2"))) _Noreturn
void proc_exec2(const char *n, int nl, const char *args, int al, const char *env, int el);
__attribute__((import_module("wasix_32v1"), import_name("dlopen")))
int raw_dlopen(const char *p, int pl, int flags, char *err, int errl, const char *lp, int lpl, uint32_t *out);

#define SELF "/exec-and-end.wasm"
static pid_t start(const char *what, const char *more) {
  char *argv[] = { SELF, (char *)what, (char *)more, NULL };
  pid_t pid = 0;
  if (posix_spawn(&pid, SELF, NULL, NULL, argv, environ)) return -1;
  return pid;
}
/** Files that close on exec, which make the exec take a while: what a call under way does meanwhile shows. */
static void slow_exec(void) {
  for (int i = 0; i < 20; i++) { char name[16]; snprintf(name, sizeof name, "/f%d", i); open(name, O_RDWR | O_CREAT | O_CLOEXEC, 0600); }
}

static void again(const char *what) {
  char *argv[] = { SELF, (char *)what, NULL };
  execv(SELF, argv);
}

static pthread_barrier_t gate;
static void *exec_at_once(void *which) {
  pthread_barrier_wait(&gate);
  again(which);
  return NULL;
}

#define AREA (8 << 20)
static unsigned char area[AREA];
static void *reads(void *fd) { for (;;) pread((int)(long)fd, area, AREA, 0); return NULL; }
static void *opens(void *p) { for (;;) { int fd = open("/held", O_RDWR | O_CREAT | O_CLOEXEC, 0600); if (fd >= 0) close(fd); } return p; }

static int got[2];
static void *reap(void *p) { int i = (int)(long)p, st; got[i] = waitpid(-1, &st, 0); return NULL; }

static void *starter(void *p) { start("leaf", NULL); return p; }

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  int st = 0;

  if (!strcmp(what, "leaf")) return 0;
  if (!strcmp(what, "spin")) for (volatile unsigned i = 0;; i++) ;
  if (!strcmp(what, "forever")) for (;;) sleep(1);

  // Two threads exec at once; the parent then kills what is left and says how many programs ran.
  if (!strcmp(what, "exec-twice")) {
    pid_t pid = start("race", NULL);
    usleep(3000000);
    kill(pid, SIGKILL);
    waitpid(pid, &st, 0);
    printf("killed %d\n", WTERMSIG(st)); fflush(stdout);
    usleep(400000);
    return 0;
  }
  if (!strcmp(what, "race")) {
    pthread_t a, b;
    slow_exec();
    pthread_barrier_init(&gate, NULL, 2);
    pthread_create(&a, NULL, exec_at_once, "tick-a");
    pthread_create(&b, NULL, exec_at_once, "tick-b");
    pthread_join(a, NULL); pthread_join(b, NULL);
    return 9;
  }
  if (!strncmp(what, "tick-", 5)) {
    for (;;) { write(1, what + 5, 1); usleep(100000); }
  }

  // One thread reads a file, or opens one, while another execs.
  if (!strcmp(what, "exec-reading") || !strcmp(what, "exec-opening")) {
    pthread_t t;
    if (!strcmp(what, "exec-reading")) {
      int fd = open("/data", O_RDWR | O_CREAT, 0600);
      memset(area, 0xee, AREA); write(fd, area, AREA);
      for (int i = 0; i < 4; i++) pthread_create(&t, NULL, reads, (void *)(long)fd);
      usleep(100000);
      again("untouched");
    }
    slow_exec();
    for (int i = 0; i < 8; i++) pthread_create(&t, NULL, opens, NULL);
    usleep(50000);
    again("descriptors");
    return 9;
  }
  if (!strcmp(what, "untouched")) {
    usleep(300000);
    size_t bad = 0;
    for (size_t i = 0; i < AREA; i++) bad += area[i] != 0;
    printf("written %zu\n", bad);
    return 0;
  }
  if (!strcmp(what, "descriptors")) {
    usleep(300000);
    // Everything the threads opened closes on exec, so what is open past the folders came from a call under way.
    int extra = 0;
    for (int fd = 6; fd < 128; fd++) extra += fcntl(fd, F_GETFD) >= 0;
    printf("extra %d\n", extra);
    return 0;
  }

  // Sizes a program names.
  if (!strcmp(what, "long-library-path")) {
    int length = 3 << 20; char *path = malloc(length); memset(path, ':', length); char err[256]; uint32_t h;
    raw_dlopen("x.so", 4, 0, err, sizeof err, path, length, &h);
    printf("%s\n", err);
    static char name[8192]; memset(name, 'a', sizeof name);
    raw_dlopen(name, sizeof name, 0, err, sizeof err, "", 0, &h);
    printf("%s\n", err);
    return 0;
  }
  if (!strcmp(what, "long-action-path")) {
    int length = 1 << 16; char *path = malloc(length); memset(path, 'a', length);
    uint8_t ops[56] = { 2 };
    *(uint32_t *)(ops + 12) = (uint32_t)path; *(uint32_t *)(ops + 16) = length;
    uint32_t pid;
    printf("spawn %d\n", proc_spawn3("/none", 5, 0, 0, 0, 0, ops, 1, 0, 0, 0, 0, 0, &pid));
    return 0;
  }
  // Runs itself with one more variable each time until the kernel says it is too much.
  if (!strcmp(what, "grow-env")) {
    int round = atoi(argv[2]);
    int length = 700000; char *env = malloc(length + 1); memset(env, 'v', length); env[length] = 0;
    env[snprintf(env, 32, "V%d=", round)] = 'v';
    char args[64]; int al = snprintf(args, sizeof args, "%s\ngrow-env\n%d", SELF, round + 1);
    printf("round %d\n", round); fflush(stdout);
    if (round == 6) return 0;
    proc_exec2(SELF, strlen(SELF), args, al, env, length);
  }

  // Output nobody reads.
  if (!strcmp(what, "flood")) {
    int length = 1 << 22; char *p = malloc(length); memset(p, 'x', length);
    write(1, p, length);
    return 0;
  }
  if (!strcmp(what, "kill-flood")) {
    pid_t pid = start("flood", NULL);
    usleep(300000);
    kill(pid, SIGKILL);
    waitpid(pid, &st, 0);
    return WTERMSIG(st);
  }
  if (!strcmp(what, "much-then-exit")) {
    int length = 10 << 20; unsigned char *p = malloc(length);
    for (int i = 0; i < length; i++) p[i] = i % 251;
    exit(write(1, p, length) == length ? 0 : 1);
  }

  // SIGTERM to a program that only computes, and around an exec.
  if (!strcmp(what, "terminate-busy")) {
    pid_t pid = start("spin", NULL);
    usleep(200000);
    kill(pid, SIGTERM);
    waitpid(pid, &st, 0);
    printf("signal %d\n", WTERMSIG(st));
    return 0;
  }
  if (!strcmp(what, "exec-forever")) { usleep(atoi(argv[2])); again("forever"); return 9; }
  if (!strcmp(what, "terminate-exec")) {
    int lost = 0;
    for (int i = 0; i < 16; i++) {
      pid_t pid = start("exec-forever", "4000");
      usleep(i * 1000);
      kill(pid, SIGTERM);
      int r = 0;
      for (int k = 0; k < 40 && (r = waitpid(pid, &st, WNOHANG)) == 0; k++) usleep(20000);
      if (r == 0) { lost++; kill(pid, SIGKILL); waitpid(pid, &st, 0); }
    }
    printf("lost %d\n", lost);
    return 0;
  }

  // Waiting for children, and children of the dead.
  if (!strcmp(what, "two-waits")) {
    pthread_t t[2];
    pid_t pid = start("leaf", NULL);
    for (long i = 0; i < 2; i++) pthread_create(&t[i], NULL, reap, (void *)i);
    for (int i = 0; i < 2; i++) pthread_join(t[i], NULL);
    printf("took it %d\n", (got[0] == pid) + (got[1] == pid));
    return 0;
  }
  if (!strcmp(what, "orphan-mid")) {
    pthread_t t; pthread_create(&t, NULL, starter, NULL);
    usleep(atoi(argv[2]));
    _exit(0);
  }
  if (!strcmp(what, "orphans")) {
    for (int i = 0; i < 30; i++) {
      char us[16]; snprintf(us, sizeof us, "%d", (i % 20) * 100);
      pid_t pid = start("orphan-mid", us);
      if (pid < 0) { printf("stopped at %d\n", i); return 1; }
      waitpid(pid, &st, 0);
    }
    usleep(300000);
    int n = 0;
    while (n < 80 && start("forever", NULL) > 0) n++;
    printf("room %d\n", n); fflush(stdout);
    _exit(0);
  }

  // proc_spawn with a mode that fails after two pipes were made.
  if (!strcmp(what, "stdio-leak")) {
    char res[28]; int before = dup(0); close(before);
    for (int i = 0; i < 5; i++) proc_spawn("/none", 5, 0, "", 0, "", 0, 0, 0, 2, "\xff", 0, res);
    int after = dup(0); close(after);
    printf("free %d\n", after - before);
    return 0;
  }
  return 64;
}
