// builds: forkpic-shared:forks forkpic-shared:later forkpic
// Shared libraries and fork in one program. argv[1] "refused" loads a library built without fork support, and
// "constructor" one whose constructor forks.
#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <ucontext.h>
#include <unistd.h>

#ifdef LIB_forks

__thread int local_count = 7;
int counter;
int *where_counter = &counter;
static char text[32] = "first";
__attribute__((constructor))
static void started(void) {
  if (getenv("FORK_EARLY")) {
    pid_t child = fork();
    printf("fork in a constructor: %d %s\n", (int)child, child < 0 && errno == ENOTSUP ? "ENOTSUP" : "?");
  }
  jmp_buf again;
  volatile int tries = 0;
  if (setjmp(again) < 2) longjmp(again, ++tries);
  counter = 98 + tries;
}

static int finish(pid_t child) {
  int status = 0;
  if (waitpid(child, &status, 0) != child) return -1;
  return WEXITSTATUS(status);
}

int fork_here(int x, int (*callback)(int)) {
  int local = x * 3;
  strcpy(text, "before");
  local_count++;
  pid_t child = fork();
  if (child == 0) {
    printf("child in library: local %d tls %d counter %d %s %d\n", local, ++local_count, ++*where_counter, text, callback(local));
    _exit(5);
  }
  int status = finish(child);
  printf("parent in library: local %d tls %d counter %d status %d\n", local, local_count, counter, status);
  return local + 1;
}

int apply(int (*callback)(int), int value) {
  int kept = value + 1;
  return callback(value) * 1000 + kept;
}

static jmp_buf out;
static void leap(int value) { longjmp(out, value); }
int jumps(int (*callback)(void (*)(int))) {
  volatile int tries = 0;
  int got = setjmp(out);
  if (got == 0 || got < 3) { tries++; callback(leap); }
  return tries * 10 + got;
}

int vfork_here(void) {
  pid_t child = vfork();
  if (child == 0) _exit(9);
  return finish(child);
}

int system_here(void) { return WEXITSTATUS(system("exit 4")); }

static ucontext_t back, over;
static char stack[65536];
static void on_other(void) {
  local_count++;
  swapcontext(&over, &back);
}
int switches(void) {
  getcontext(&over);
  over.uc_stack.ss_sp = stack;
  over.uc_stack.ss_size = sizeof stack;
  over.uc_link = &back;
  makecontext(&over, on_other, 0);
  swapcontext(&back, &over);
  swapcontext(&back, &over);
  return local_count;
}

int tls_now(void) { return local_count; }

#elif defined(LIB_later)

__thread int later_local = 40;
int later_value(void) { return ++later_local; }

#else

static int (*fork_here)(int, int (*)(int));
static int (*apply)(int (*)(int), int);
static int (*jumps)(int (*)(void (*)(int)));
static int (*vfork_here)(void);
static int (*system_here)(void);
static int (*switches)(void);
static int (*tls_now)(void);
static void *library;

static int twice(int v) { return v * 2; }
static int finish(pid_t child) {
  int status = 0;
  if (waitpid(child, &status, 0) != child) return -1;
  return WEXITSTATUS(status);
}
static int forking(int v) {
  pid_t child = fork();
  if (child == 0) return v + 1;
  return v + finish(child) * 100;
}
static int jumping(void (*leap)(int)) {
  static int at;
  leap(++at);
  return 0;
}

static void *in_thread(void *unused) {
  int before = tls_now();
  printf("thread: tls %d, library fork %d\n", before, fork_here(2, twice));
  return 0;
}

static void load_later(const char *who) {
  void *later = dlopen("./later.so", RTLD_NOW);
  if (!later) { printf("%s: %s\n", who, dlerror()); return; }
  int (*value)(void) = (int (*)(void))dlsym(later, "later_value");
  printf("%s opened another: %d\n", who, value());
}

static volatile int signalled;
static void on_signal(int number) {
  pid_t child = fork();
  if (child == 0) _exit(6);
  signalled = finish(child);
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  if (argc > 1 && !strcmp(argv[1], "refused")) {
    printf("%s\n", dlopen("./other.so", RTLD_NOW) ? "loaded" : dlerror());
    return 0;
  }
  if (argc > 1 && !strcmp(argv[1], "constructor")) setenv("FORK_EARLY", "1", 1);
  library = dlopen("./forks.so", RTLD_NOW);
  if (!library) { printf("%s\n", dlerror()); return 1; }
  fork_here = dlsym(library, "fork_here");
  apply = dlsym(library, "apply");
  jumps = dlsym(library, "jumps");
  vfork_here = dlsym(library, "vfork_here");
  system_here = dlsym(library, "system_here");
  switches = dlsym(library, "switches");
  tls_now = dlsym(library, "tls_now");

  if (argc > 1 && !strcmp(argv[1], "constructor")) return 0;
  printf("fork in library: %d\n", fork_here(4, twice));
  pid_t me = getpid();
  int result = apply(forking, 5);
  if (getpid() != me) { printf("child of a callback: %d\n", result); _exit(3); }
  printf("parent of a callback: %d\n", result);
  printf("longjmp over library frames: %d\n", jumps(jumping));
  printf("vfork in library: %d\n", vfork_here());
  printf("system in library: %d\n", system_here());
  printf("contexts in library: %d\n", switches());

  pthread_t thread;
  pthread_create(&thread, 0, in_thread, 0);
  pthread_join(thread, 0);
  printf("after the thread: tls %d\n", tls_now());

  signal(SIGUSR1, on_signal);
  raise(SIGUSR1);
  printf("fork in a handler: %d\n", signalled);

  pid_t child = fork();
  if (child == 0) {
    load_later("child");
    pid_t grandchild = fork();
    if (grandchild == 0) { printf("grandchild: tls %d, symbol %d\n", tls_now(), dlsym(library, "apply") == (void *)apply); _exit(0); }
    finish(grandchild);
    _exit(0);
  }
  finish(child);
  load_later("parent");

  int *shared = mmap(0, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  *shared = 1;
  child = fork();
  if (child == 0) { *shared = 42 + (fork_here(1, twice) == 4); _exit(0); }
  finish(child);
  printf("shared mapping: %d, library fork after it: %d\n", *shared, fork_here(3, twice));
  return 0;
}

#endif
