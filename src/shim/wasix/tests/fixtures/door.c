// builds: exceptions asyncify shared:lib dynamic needs:lib
// The host call beside WASIX's, asked from the program, from a thread, from a child and from a library: a number nothing
// answers is minus ENOSYS as an i64, whatever its arguments.

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

#include "orivon.h"
#ifdef __PIC__
#include <dlfcn.h>
#endif

#define UNANSWERED 100000

static long long ask(void) {
  return orivon_syscall(UNANSWERED, -1, 1LL << 40, 0x123456789abcdefLL, 0, 0, -2);
}

#if defined(LIB_lib)

long long from_library(void) { return ask(); }

#else

static void report(const char *who, long long result) {
  printf("%s: %lld %d\n", who, result, result == -(long long)ENOSYS);
}

static void *thread(void *unused) {
  report("thread", ask());
  return NULL;
}

#ifdef NEEDS_lib
extern long long from_library(void);
#endif

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  report("main", ask());
  pthread_t other;
  pthread_create(&other, NULL, thread, NULL);
  pthread_join(other, NULL);
#ifdef NEEDS_lib
  report("needed", from_library());
#endif
#ifdef __PIC__
  if (argc > 1) {
    void *library = dlopen("/lib.so", RTLD_NOW);
    if (library == NULL) return 1;
    long long (*call)(void) = (long long (*)(void))dlsym(library, "from_library");
    report("opened", call());
  }
#endif
#ifdef __wasm_exception_handling__
#else
  pid_t child = fork();
  if (child == 0) {
    report("forked", ask());
    _exit(0);
  }
  waitpid(child, NULL, 0);
#endif
  return 0;
}

#endif
