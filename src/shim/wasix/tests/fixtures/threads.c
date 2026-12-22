// What a program counts on from threads and futexes: one subcommand for each behaviour, each printing what must be the
// same under Wasmer. Times go to stderr.
#define _GNU_SOURCE
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <semaphore.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api.h>

static void check(int ok, const char *what) {
  if (!ok) {
    printf("FAILED %s\n", what);
    fflush(stdout);
    _exit(1);
  }
}

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

static void millis(int ms) {
  struct timespec t = { ms / 1000, (ms % 1000) * 1000000L };
  nanosleep(&t, 0);
}

static struct timespec in_ms(int ms) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  t.tv_nsec += (ms % 1000) * 1000000L;
  t.tv_sec += ms / 1000 + t.tv_nsec / 1000000000L;
  t.tv_nsec %= 1000000000L;
  return t;
}

static void *doubled(void *arg) { return (void *)((uintptr_t)arg * 2); }

static void basic(void) {
  pthread_t t[4];
  for (int i = 0; i < 4; i++) check(pthread_create(&t[i], 0, doubled, (void *)(uintptr_t)(i + 1)) == 0, "create");
  uintptr_t sum = 0;
  for (int i = 0; i < 4; i++) {
    void *r;
    check(pthread_join(t[i], &r) == 0, "join");
    sum += (uintptr_t)r;
  }
  void *high;
  check(pthread_create(&t[0], 0, doubled, (void *)(uintptr_t)0x90000001u) == 0, "create");
  pthread_join(t[0], &high);
  printf("sum %u high %08x\n", (unsigned)sum, (unsigned)(uintptr_t)high);
}

// ---- Every primitive the C library builds on the futex, hammered ---------------------------------------------------

static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cond = PTHREAD_COND_INITIALIZER;
static pthread_rwlock_t rw = PTHREAD_RWLOCK_INITIALIZER;
static pthread_barrier_t barrier;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static sem_t items, slots;
static long counter, shared_value, turn, produced_sum;
static int once_runs, serial;
static long ring[8];
static unsigned put_at, take_at;

#define WORKERS 8
#define ROUNDS 2000

static void once_only(void) { once_runs++; millis(5); }

static void *hammer(void *arg) {
  long me = (long)arg;
  pthread_once(&once, once_only);
  for (int i = 0; i < ROUNDS; i++) {
    pthread_mutex_lock(&mutex);
    counter++;
    pthread_mutex_unlock(&mutex);
    if (i % 4 == 0) {
      pthread_rwlock_wrlock(&rw);
      shared_value++;
      pthread_rwlock_unlock(&rw);
    } else {
      pthread_rwlock_rdlock(&rw);
      check(shared_value >= 0, "rwlock");
      pthread_rwlock_unlock(&rw);
    }
  }
  if (pthread_barrier_wait(&barrier) == PTHREAD_BARRIER_SERIAL_THREAD) __sync_fetch_and_add(&serial, 1);
  // Each in turn: a lost wake-up of the condition variable stops here.
  for (int i = 0; i < 100; i++) {
    pthread_mutex_lock(&mutex);
    while (turn % WORKERS != me) pthread_cond_wait(&cond, &mutex);
    turn++;
    pthread_cond_broadcast(&cond);
    pthread_mutex_unlock(&mutex);
  }
  return 0;
}

static void *produce(void *arg) {
  for (long i = 1; i <= ROUNDS; i++) {
    sem_wait(&slots);
    pthread_mutex_lock(&mutex);
    ring[put_at++ % 8] = i;
    pthread_mutex_unlock(&mutex);
    sem_post(&items);
  }
  return arg;
}

static void *consume(void *arg) {
  for (long i = 0; i < ROUNDS; i++) {
    sem_wait(&items);
    pthread_mutex_lock(&mutex);
    produced_sum += ring[take_at++ % 8];
    pthread_mutex_unlock(&mutex);
    sem_post(&slots);
  }
  return arg;
}

static void sync_all(void) {
  pthread_t t[WORKERS];
  pthread_barrier_init(&barrier, 0, WORKERS);
  for (long i = 0; i < WORKERS; i++) check(pthread_create(&t[i], 0, hammer, (void *)i) == 0, "create");
  for (int i = 0; i < WORKERS; i++) check(pthread_join(t[i], 0) == 0, "join");
  sem_init(&items, 0, 0);
  sem_init(&slots, 0, 8);
  for (int i = 0; i < 6; i++) check(pthread_create(&t[i], 0, i % 2 ? consume : produce, 0) == 0, "create");
  for (int i = 0; i < 6; i++) check(pthread_join(t[i], 0) == 0, "join");
  printf("counter %ld rw %ld once %d serial %d turns %ld sem %ld\n", counter, shared_value, once_runs, serial, turn,
         produced_sum);
}

static void timed(void) {
  pthread_mutex_lock(&mutex);
  struct timespec at = in_ms(60);
  double before = now_ms();
  int r = pthread_cond_timedwait(&cond, &mutex, &at);
  double waited = now_ms() - before;
  printf("cond %s waited %d\n", r == ETIMEDOUT ? "timeout" : "other", waited >= 50 && waited < 1000);
  pthread_mutex_unlock(&mutex);
  sem_init(&items, 0, 0);
  at = in_ms(60);
  r = sem_timedwait(&items, &at);
  printf("sem %d %s\n", r, errno == ETIMEDOUT ? "timeout" : "other");
  pthread_mutex_t held = PTHREAD_MUTEX_INITIALIZER;
  pthread_mutex_lock(&held);
  at = in_ms(60);
  printf("mutex %s\n", pthread_mutex_timedlock(&held, &at) == ETIMEDOUT ? "timeout" : "other");
}

// ---- Thread lifetimes -----------------------------------------------------------------------------------------------

static void *nothing(void *arg) { return arg; }

static void many(void) {
  double before = now_ms();
  for (long i = 0; i < 1000; i++) {
    pthread_t t;
    void *r;
    check(pthread_create(&t, 0, nothing, (void *)i) == 0, "create");
    check(pthread_join(t, &r) == 0 && (long)r == i, "join");
  }
  fprintf(stderr, "create+join %.3f ms\n", (now_ms() - before) / 1000);
  puts("1000 threads");
}

static void *meet(void *arg) {
  pthread_barrier_wait(&barrier);
  return arg;
}

static void crowd(void) {
  pthread_t t[64];
  double before = now_ms();
  pthread_barrier_init(&barrier, 0, 65);
  for (long i = 0; i < 64; i++) check(pthread_create(&t[i], 0, meet, (void *)i) == 0, "create");
  double made = now_ms() - before;
  pthread_barrier_wait(&barrier);
  long sum = 0;
  for (int i = 0; i < 64; i++) {
    void *r;
    pthread_join(t[i], &r);
    sum += (long)r;
  }
  fprintf(stderr, "64 creates %.1f ms, all met %.1f ms\n", made, now_ms() - before);
  printf("64 met %ld\n", sum);
}

static int detached_done;

static void *detached(void *arg) {
  __sync_fetch_and_add(&detached_done, 1);
  return arg;
}

static void detach(void) {
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
  for (int i = 0; i < 25; i++) {
    pthread_t t;
    check(pthread_create(&t, &attr, detached, 0) == 0, "create");
    check(pthread_create(&t, 0, detached, 0) == 0 && pthread_detach(t) == 0, "detach");
  }
  while (__sync_fetch_and_add(&detached_done, 0) < 50) sched_yield();
  puts("50 detached");
}

static __thread int local_value = 41;
static pthread_key_t key;
static int destroyed;

static void destroy(void *value) { __sync_fetch_and_add(&destroyed, (int)(intptr_t)value); }

static void *uses_locals(void *arg) {
  check(local_value == 41, "thread-local starts fresh");
  local_value = (int)(intptr_t)arg;
  check(pthread_getspecific(key) == 0, "key starts empty");
  pthread_setspecific(key, arg);
  millis(5);
  check(local_value == (int)(intptr_t)arg && pthread_getspecific(key) == arg, "thread-local kept");
  return 0;
}

static void locals(void) {
  pthread_key_create(&key, destroy);
  local_value = 1000;
  pthread_t t[8];
  for (intptr_t i = 0; i < 8; i++) pthread_create(&t[i], 0, uses_locals, (void *)(i + 1));
  for (int i = 0; i < 8; i++) pthread_join(t[i], 0);
  printf("local %d destroyed %d\n", local_value, destroyed);
}

static int deep(int n) {
  volatile char block[4096];
  block[0] = (char)n;
  block[4095] = (char)n;
  return n == 0 ? 0 : deep(n - 1) + (block[0] == block[4095]);
}

static void *recurses(void *arg) { return (void *)(intptr_t)deep((int)(intptr_t)arg); }

static void stacks(void) {
  pthread_attr_t attr;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, 8 << 20);
  pthread_t t;
  void *r;
  check(pthread_create(&t, &attr, recurses, (void *)1500) == 0, "create");
  pthread_join(t, &r);
  printf("depth %d\n", (int)(intptr_t)r);
}

// ---- Ends ----------------------------------------------------------------------------------------------------------

static void *waits_forever(void *arg) {
  pthread_mutex_lock(&mutex);
  for (;;) pthread_cond_wait(&cond, &mutex);
  return arg;
}

static void *calls_exit(void *arg) {
  millis(20);
  puts("thread exits the program");
  exit(7);
  return arg;
}

static void exit_thread(void) {
  pthread_t t;
  pthread_create(&t, 0, waits_forever, 0);
  pthread_create(&t, 0, calls_exit, 0);
  pthread_join(t, 0);
  puts("FAILED still running");
}

static void *outlives(void *arg) {
  millis(30);
  puts("last thread");
  fflush(stdout);
  return arg;
}

static void main_exit(void) {
  pthread_t t;
  pthread_create(&t, 0, outlives, 0);
  puts("main leaves");
  fflush(stdout);
  pthread_exit(0);
}

static volatile int spinning;

static void *spins(void *arg) {
  spinning = 1;
  for (;;) __asm__ volatile("");
  return arg;
}

static void spin_exit(void) {
  pthread_t t;
  pthread_create(&t, 0, spins, 0);
  while (!spinning) sched_yield();
  puts("leaving a thread that computes");
  fflush(stdout);
  _exit(3);
}

static void *waits_cancel(void *arg) {
  sem_wait(&items);
  return arg;
}

static void cancel(void) {
  sem_init(&items, 0, 0);
  pthread_t t;
  pthread_create(&t, 0, waits_cancel, 0);
  millis(20);
  printf("cancel %d\n", pthread_cancel(t));
  fflush(stdout);
  millis(50);
  puts("after cancel");
}

// ---- Memory one thread grows --------------------------------------------------------------------------------------

static char *grown;

static void *grows(void *arg) {
  grown = malloc(32 << 20);
  strcpy(grown + (32 << 20) - 32, "written past the old end\n");
  return arg;
}

static void grow(void) {
  pthread_t t;
  pthread_create(&t, 0, grows, 0);
  pthread_join(t, 0);
  char *tail = grown + (32 << 20) - 32;
  fflush(stdout);
  check(write(1, tail, strlen(tail)) > 0, "write from grown memory");
}

// ---- The calls themselves -------------------------------------------------------------------------------------------

static void *sleeps(void *arg) {
  millis(40);
  *(int *)arg = 1;
  return 0;
}

static void calls(void) {
  double before = now_ms();
  check(__wasi_thread_sleep(30000000ull) == 0, "thread_sleep");
  printf("slept %d\n", now_ms() - before >= 29);
  check(__wasi_thread_sleep(0) == 0, "thread_sleep 0");
  int done = 0;
  pthread_t t;
  pthread_create(&t, 0, sleeps, &done);
  __wasi_tid_t self = 0;
  __wasi_thread_id(&self);
  printf("join of none %d\n", __wasi_thread_join(self + 1000));
  pthread_join(t, 0);
  printf("done %d\n", done);
  static uint32_t word = 5;
  __wasi_bool_t woken = 9;
  __wasi_option_timestamp_t limit;
  limit.tag = __WASI_OPTION_SOME;
  limit.u.some = 20000000;
  int e = __wasi_futex_wait(&word, 4, &limit, &woken);
  printf("other value %d woken %d\n", e, woken);
  e = __wasi_futex_wait(&word, 5, &limit, &woken);
  printf("timed out %d woken %d\n", e, woken);
  e = __wasi_futex_wake_all(&word, &woken);
  printf("wake_all %d %d\n", e, woken);
  e = __wasi_futex_wake(&word, &woken);
  fprintf(stderr, "wake with nobody %d %d\n", e, woken);
}

int main(int argc, char **argv) {
  static const struct { const char *name; void (*run)(void); } cases[] = {
    { "basic", basic }, { "sync", sync_all }, { "timed", timed }, { "many", many }, { "crowd", crowd },
    { "detach", detach }, { "locals", locals }, { "stacks", stacks }, { "exit-thread", exit_thread },
    { "main-exit", main_exit }, { "spin-exit", spin_exit }, { "cancel", cancel }, { "grow", grow }, { "calls", calls }
  };
  setvbuf(stdout, 0, _IOLBF, 0);
  for (unsigned i = 0; argc > 1 && i < sizeof cases / sizeof cases[0]; i++)
    if (strcmp(argv[1], cases[i].name) == 0) {
      cases[i].run();
      return 0;
    }
  return 2;
}
