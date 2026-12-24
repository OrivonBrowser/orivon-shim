// builds: exceptions asyncify
// link: -lffi
// Functions made at run time in a program linked statically: made and called in any thread, and after fork.
#include <ffi.h>
#include <pthread.h>
#include <semaphore.h>
#include <stdio.h>
#include <unistd.h>
#ifdef __wasm_exception_handling__
#define FORKS 0
#else
#include <sys/wait.h>
#define FORKS 1
#endif

typedef int (*function)(int);
static ffi_type *one[] = { &ffi_type_sint };
static ffi_cif cif;
static sem_t made, called;
static function early;

static void add(ffi_cif *c, void *ret, void **args, void *data) {
  (void)c;
  *(ffi_sarg *)ret = *(int *)args[0] + (int)(long)data;
}
static function make(int amount) {
  void *code;
  ffi_closure *closure = ffi_closure_alloc(sizeof *closure, &code);
  if (!closure || ffi_prep_closure_loc(closure, &cif, add, (void *)(long)amount, code) != FFI_OK) return 0;
  return (function)code;
}
static void *waiting(void *unused) {
  (void)unused;
  sem_wait(&made);
  printf("running thread calls %d\n", early(1));
  function mine = make(40);
  sem_post(&called);
  return (void *)mine;
}
static void *later(void *f) { return (void *)(long)((function)f)(3); }

int main(void) {
  ffi_prep_cif(&cif, FFI_DEFAULT_ABI, 1, &ffi_type_sint, one);
  sem_init(&made, 0, 0), sem_init(&called, 0, 0);
  pthread_t t, u;
  pthread_create(&t, 0, waiting, 0);
  early = make(10);
  printf("made %d\n", early != 0);
  sem_post(&made);
  sem_wait(&called);
  void *theirs, *answer;
  pthread_join(t, &theirs);
  printf("its closure %d\n", ((function)theirs)(2));
  pthread_create(&u, 0, later, theirs);
  pthread_join(u, &answer);
  printf("thread started after %ld\n", (long)answer);
  fflush(stdout);
#if FORKS
  if (!fork()) {
    function mine = make(100);
    printf("child %d %d %d\n", early(5), ((function)theirs)(5), mine ? mine(5) : -1);
    return 0;
  }
  int status;
  wait(&status);
  printf("parent %d exit %d\n", early(6), WEXITSTATUS(status));
#endif
  return 0;
}
