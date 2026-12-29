// builds: dynamic
// Closures across threads, in a program that loads libraries: Wasmer 7.6.0 fails to call one made in another thread.
#include <assert.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <wasi/api_wasix.h>
#include <wasix/closure.h>
#include <wasix/reflection.h>

typedef int (*fn_t)(int);
static void backing(uint8_t *values, uint8_t *results, void *env) {
  int a, r; memcpy(&a, values, 4); r = a + *(int *)env; memcpy(results, &r, 4);
}
static wasix_value_type_t i32[] = {WASIX_VALUE_TYPE_I32};
static int ten = 10, twenty = 20;
static fn_t make(int *env) {
  wasix_function_pointer_t slot;
  assert(wasix_closure_allocate(&slot) == 0);
  assert(wasix_closure_prepare((uintptr_t)backing, slot, i32, 1, i32, 1, env) == 0);
  return (fn_t)(uintptr_t)slot;
}
static fn_t first, second, running;
static pthread_barrier_t barrier;
static void *late(void *arg) { printf("a thread started after: %d\n", first(1)); second = make(&twenty); return arg; }
static void *early(void *arg) {
  pthread_barrier_wait(&barrier);
  pthread_barrier_wait(&barrier);
  printf("a thread already running: %d\n", running(2));
  wasix_value_type_t a[1], r[1]; wasix_reflection_result_t info;
  int rc = wasix_reflect_signature((uintptr_t)running, a, 1, r, 1, &info);
  printf("reflected there: %d %d %d %d\n", rc, info.cacheable, info.arguments, info.results);
  return arg;
}
// A slot freed by a thread that did not allocate it goes back to the one that did, prepared or not: one of its next, when no thread
// holds the old closure any more.
static void *frees(void *slot) { assert(wasix_closure_free((wasix_function_pointer_t)(uintptr_t)slot) == 0); return slot; }
static int used_again(int prepared) {
  wasix_function_pointer_t slot, again;
  pthread_t freer;
  if (prepared) slot = (wasix_function_pointer_t)(uintptr_t)make(&ten);
  else assert(wasix_closure_allocate(&slot) == 0);
  pthread_create(&freer, NULL, frees, (void *)(uintptr_t)slot);
  pthread_join(freer, NULL);
  for (int next = 0; next < 1000; next++) {
    assert(wasix_closure_allocate(&again) == 0);
    if (again == slot) return 1;
    if (next % 2) assert(wasix_closure_free(again) == 0);
  }
  return 0;
}
int main(void) {
  pthread_t one, two;
  pthread_barrier_init(&barrier, NULL, 2);
  pthread_create(&two, NULL, early, NULL);
  pthread_barrier_wait(&barrier);
  first = make(&ten);
  running = make(&twenty);
  pthread_barrier_wait(&barrier);
  pthread_join(two, NULL);
  pthread_create(&one, NULL, late, NULL);
  pthread_join(one, NULL);
  printf("made in a thread, called here: %d\n", second(3));
  printf("freed elsewhere, used again: %d %d\n", used_again(1), used_again(0));
  return 0;
}
