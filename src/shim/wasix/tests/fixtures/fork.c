// builds: exceptions asyncify
// fork, vfork, setjmp and longjmp, one case for each argument. Built with asyncify (the build that has fork), and the
// vfork cases also with exceptions.
#include <errno.h>
#include <fcntl.h>
#include <setjmp.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <pthread.h>
#include <wasi/api_wasix.h>

// The exceptions build has no fork; the cases that need one are not run in it.
#ifdef __wasm_exception_handling__
static pid_t fork(void) { errno = ENOSYS; return -1; }
#endif

static jmp_buf env, inner;
static volatile int counter;

static int down(int n, int value) {
  volatile char pad[64];
  pad[n % 64] = (char)n;
  if (n == 0) longjmp(env, value);
  return down(n - 1, value) + pad[n % 64];
}

// ---- setjmp ----------------------------------------------------------------

static void jump_nested(void) {
  volatile int round = 0;
  int got = setjmp(env);
  printf("got %d round %d\n", got, round);
  if (round == 0) { round = 1; down(20, 7); }
  if (round == 1) { round = 2; down(1, 0); }
  printf("done\n");
}

static void jump_loop(void) {
  volatile int round = 0;
  long total = 0;
  volatile long *out = &total;
  int got = setjmp(env);
  *out += got;
  if (round < 10000) { round++; down(5, 1); }
  printf("rounds %d total %ld pages %d\n", round, total, (int)__builtin_wasm_memory_size(0));
}

// Many setjmps whose jmp_buf is reused, with one old copy that stays good.
static void jump_many(void) {
  static jmp_buf kept;
  volatile int again = 0;
  if (setjmp(env)) { printf("back to the copy %d\n", again); return; }
  memcpy(kept, env, sizeof kept);
  for (volatile int i = 0; i < 20000; i++) {
    if (setjmp(inner) == 0 && i % 5000 == 0) longjmp(inner, 1);
  }
  printf("made 20000\n");
  again = 1;
  longjmp(kept, 1);
}

static void jump_after(volatile int *seen) {
  jmp_buf here;
  if (setjmp(here) == 0) longjmp(here, 3);
  *seen += 1;
}

static void jump_twice(void) {
  volatile int seen = 0;
  jump_after(&seen);
  jump_after(&seen);
  if (setjmp(env) == 0) {
    if (setjmp(inner) == 0) longjmp(inner, 2);
    seen += 10;
    longjmp(env, 4);
  }
  printf("seen %d\n", seen);
}

// ---- signals ---------------------------------------------------------------

static void jumper(int number) { printf("handler %d\n", number); longjmp(env, 9); }
static void setter(int number) {
  jmp_buf here;
  if (setjmp(here) == 0) { printf("handler %d set\n", number); longjmp(here, 1); }
  printf("handler %d back\n", number);
}
static void raise_deep(int n) { if (n == 0) { raise(SIGUSR1); return; } raise_deep(n - 1); printf("."); }

static void jump_signal(void) {
  signal(SIGUSR1, jumper);
  volatile int round = 0;
  int got = setjmp(env);
  printf("got %d\n", got);
  if (round++ < 3) { raise_deep(3); printf("not reached\n"); }
  printf("done\n");
}

static void set_signal(void) {
  signal(SIGUSR1, setter);
  raise_deep(2);
  printf("\nafter\n");
}

static void forker(int number) {
  pid_t pid = fork();
  if (pid == 0) { printf("child in handler %d\n", number); fflush(stdout); _exit(3); }
  int status = 0;
  waitpid(pid, &status, 0);
  printf("parent waited %d\n", WEXITSTATUS(status));
}

static void fork_signal(void) {
  signal(SIGUSR1, forker);
  raise_deep(2);
  printf("\nafter\n");
}

// ---- fork ------------------------------------------------------------------

static volatile int heard;
static void hear(int number) { (void)number; heard++; write(1, "handler\n", 8); }
// The child runs the handlers its parent registered; both signals would end it if they were lost.
static void fork_handlers(void) {
  signal(SIGUSR1, hear); signal(SIGTERM, hear);
  pid_t pid = fork();
  if (pid == 0) { for (int i = 0; i < 100 && heard < 2; i++) usleep(50000); printf("child heard %d\n", heard); fflush(stdout); _exit(heard); }
  usleep(300000); kill(pid, SIGUSR1); usleep(200000); kill(pid, SIGTERM);
  int status = 0; while (waitpid(pid, &status, 0) < 0) {}
  printf("exited %d code %d\n", WIFEXITED(status), WEXITSTATUS(status));
}

static int wait_code(pid_t pid) {
  int status = 0;
  if (waitpid(pid, &status, 0) != pid) return -1;
  return WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status);
}

static void fork_basic(void) {
  int mine = 1;
  pid_t before = getpid();
  pid_t pid = fork();
  if (pid == 0) {
    mine = 2;
    printf("child mine %d parent %d self %d\n", mine, getppid() == before, getpid() != before);
    exit(5);
  }
  int code = wait_code(pid);
  printf("parent mine %d code %d\n", mine, code);
}

static void fork_twice(void) {
  pid_t first = fork();
  if (first == 0) exit(1);
  pid_t second = fork();
  if (second == 0) exit(2);
  int one = wait_code(first), two = wait_code(second);
  printf("%d %d %d\n", one, two, first != second);
}

static void fork_grandchild(void) {
  pid_t pid = fork();
  if (pid == 0) {
    pid_t grand = fork();
    if (grand == 0) { printf("grandchild\n"); exit(4); }
    printf("child saw %d\n", wait_code(grand));
    exit(6);
  }
  printf("parent saw %d\n", wait_code(pid));
}

static void fork_many(void) {
  int ok = 0;
  for (int i = 0; i < 200; i++) {
    pid_t pid = fork();
    if (pid == 0) _exit(i % 100);
    if (pid > 0 && wait_code(pid) == i % 100) ok++;
  }
  printf("ok %d pages %d\n", ok, (int)__builtin_wasm_memory_size(0));
}

static void fork_setjmp(void) {
  volatile int child = 0;
  if (setjmp(env)) { printf("jumped in %s\n", child ? "child" : "parent"); if (child) exit(8); return; }
  pid_t pid = fork();
  if (pid == 0) { child = 1; down(4, 1); }
  printf("code %d\n", wait_code(pid));
  down(4, 1);
}

static void say_first(void) { printf("atexit\n"); }

static void fork_stdio(void) {
  atexit(say_first);
  printf("buffered;");
  pid_t pid = fork();
  if (pid == 0) exit(0);
  wait_code(pid);
  printf("end\n");
}

static void fork_files(void) {
  int ends[2];
  char buffer[64] = {0};
  if (pipe(ends)) return;
  int file = open("fork.tmp", O_CREAT | O_TRUNC | O_RDWR, 0600);
  pid_t pid = fork();
  if (pid == 0) {
    close(ends[0]);
    write(ends[1], "through the pipe", 16);
    write(file, "child ", 6);
    _exit(0);
  }
  close(ends[1]);
  ssize_t got = read(ends[0], buffer, sizeof buffer);
  wait_code(pid);
  printf("read %zd %s\n", got, buffer);
  write(file, "parent", 6);
  lseek(file, 0, SEEK_SET);
  memset(buffer, 0, sizeof buffer);
  read(file, buffer, sizeof buffer);
  printf("file %s\n", buffer);
  unlink("fork.tmp");
}

static void *forking_thread(void *arg) {
  int local = 11;
  pid_t pid = fork();
  if (pid == 0) { printf("child of a thread %d\n", local); exit(local); }
  printf("thread saw %d\n", wait_code(pid));
  return arg;
}

static void fork_thread(void) {
  pthread_t thread;
  pthread_create(&thread, NULL, forking_thread, NULL);
  pthread_join(thread, NULL);
  printf("joined\n");
}

static volatile int writing = 1;
static unsigned long long pair[2];
static void *writer(void *arg) {
  unsigned long long n = 0;
  while (writing) { n++; __atomic_store_n(&pair[0], n, __ATOMIC_SEQ_CST); __atomic_store_n(&pair[1], n, __ATOMIC_SEQ_CST); }
  return arg;
}

// What a child sees of memory a second thread writes during the copy: the pair may be torn by at most the write in flight.
static void fork_writer(void) {
  pthread_t thread;
  pthread_create(&thread, NULL, writer, NULL);
  int torn = 0;
  for (int i = 0; i < 20; i++) {
    pid_t pid = fork();
    if (pid == 0) _exit(pair[0] - pair[1] <= 1 ? 0 : 1);
    torn += wait_code(pid);
  }
  writing = 0;
  pthread_join(thread, NULL);
  printf("torn %d\n", torn);
}

static void fork_time(int argc, char **argv) {
  size_t mib = argc > 2 ? (size_t)atoi(argv[2]) : 0;
  char *big = mib ? malloc(mib << 20) : 0;
  if (big) memset(big, 1, mib << 20);
  struct timespec a, b;
  clock_gettime(CLOCK_MONOTONIC, &a);
  for (int i = 0; i < 20; i++) {
    pid_t pid = fork();
    if (pid == 0) _exit(0);
    wait_code(pid);
  }
  clock_gettime(CLOCK_MONOTONIC, &b);
  fprintf(stderr, "fork+wait %zu MiB: %.2f ms\n", mib, ((b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6) / 20);
  printf("timed\n");
}

// ---- vfork -----------------------------------------------------------------

static void vfork_exit(void) {
  pid_t pid = vfork();
  if (pid == 0) _exit(42);
  printf("code %d\n", wait_code(pid));
}

static void vfork_exec(const char *self) {
  pid_t pid = vfork();
  if (pid == 0) {
    execl(self, self, "exited", "13", (char *)0);
    printf("exec failed %d\n", errno);
    _exit(1);
  }
  printf("code %d\n", wait_code(pid));
}

static void vfork_missing(void) {
  pid_t pid = vfork();
  if (pid == 0) {
    execl("/no/such/program", "x", (char *)0);
    _exit(errno == ENOENT ? 7 : 8);
  }
  printf("code %d\n", wait_code(pid));
}

// The child's descriptors are its own: what it closes and redirects stays as it was in the parent.
static void vfork_fds(const char *self) {
  int ends[2];
  char buffer[64] = {0};
  if (pipe(ends)) return;
  pid_t pid = vfork();
  if (pid == 0) {
    dup2(ends[1], 1);
    close(ends[0]);
    close(ends[1]);
    execl(self, self, "say", (char *)0);
    _exit(1);
  }
  close(ends[1]);
  ssize_t got = read(ends[0], buffer, sizeof buffer - 1);
  wait_code(pid);
  printf("parent still writes, child said %zd %s", got, buffer);
}

static void spawn_say(const char *self) {
  extern char **environ;
  char *args[] = {(char *)self, "say", 0};
  pid_t pid = 0;
  fflush(stdout);
  int failed = posix_spawn(&pid, self, 0, 0, args, environ);
  printf("spawned %d code %d\n", failed, failed ? -1 : wait_code(pid));
}

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IOFBF, 4096);
  if (!strcmp(mode, "nested")) jump_nested();
#ifndef __wasm_exception_handling__
  // A jmp_buf nobody filled.
  else if (!strcmp(mode, "unset")) { static jmp_buf never; longjmp(never, 1); }
#endif
  else if (!strcmp(mode, "loop")) jump_loop();
  else if (!strcmp(mode, "many")) jump_many();
  else if (!strcmp(mode, "twice")) jump_twice();
  else if (!strcmp(mode, "jump-signal")) jump_signal();
  else if (!strcmp(mode, "set-signal")) set_signal();
  else if (!strcmp(mode, "fork-signal")) fork_signal();
  else if (!strcmp(mode, "fork")) fork_basic();
  else if (!strcmp(mode, "fork-handlers")) fork_handlers();
  else if (!strcmp(mode, "fork-twice")) fork_twice();
  else if (!strcmp(mode, "grandchild")) fork_grandchild();
  else if (!strcmp(mode, "fork-many")) fork_many();
  else if (!strcmp(mode, "fork-setjmp")) fork_setjmp();
  else if (!strcmp(mode, "stdio")) fork_stdio();
  else if (!strcmp(mode, "files")) fork_files();
  else if (!strcmp(mode, "thread")) fork_thread();
  else if (!strcmp(mode, "writer")) fork_writer();
  else if (!strcmp(mode, "time")) fork_time(argc, argv);
  else if (!strcmp(mode, "vfork")) vfork_exit();
  else if (!strcmp(mode, "vfork-exec")) vfork_exec(argv[0]);
  else if (!strcmp(mode, "vfork-missing")) vfork_missing();
  else if (!strcmp(mode, "vfork-fds")) vfork_fds(argv[0]);
  else if (!strcmp(mode, "spawn")) spawn_say(argv[0]);
  else if (!strcmp(mode, "say")) printf("said\n");
  else if (!strcmp(mode, "raw-fork")) { __wasi_pid_t pid; __wasi_proc_fork(1, &pid); printf("forked\n"); }
  else if (!strcmp(mode, "exited")) exit(atoi(argv[2]));
  else return 64;
  return 0;
}
