// builds: exceptions asyncify
// What the kernel and the guest do, one case for each first argument.
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <wasi/api.h>

static void *waits_for_input(void *out) {
  char byte;
  *(int *)out = (int)read(0, &byte, 1);
  return 0;
}

static void *sleeps_forever(void *ignored) {
  (void)ignored;
  for (;;) sleep(100);
  return 0;
}

static void *spins(void *ignored) {
  (void)ignored;
  for (volatile unsigned long i = 0;; i++) {}
  return 0;
}

static void *futex_sleeper(void *ignored) {
  static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
  static pthread_cond_t never = PTHREAD_COND_INITIALIZER;
  (void)ignored;
  pthread_mutex_lock(&mutex);
  for (;;) pthread_cond_wait(&never, &mutex);
  return 0;
}

static long times = 100000;

static void *calls(void *out) {
  long answered = 0;
  for (long i = 0; i < times; i++) {
    __wasi_pid_t pid = 0;
    if (__wasi_proc_id(&pid) == 0 && pid == (__wasi_pid_t)getpid()) answered++;
  }
  *(long *)out = answered;
  return 0;
}

static void *number(void *value) { return (void *)((long)value * 2); }

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "";
  if (!strcmp(mode, "hello")) {
    printf("hello\n");
    return 0;
  }
  if (!strcmp(mode, "args")) {
    for (int i = 0; i < argc; i++) printf("arg %s\n", argv[i]);
    printf("env %s %s\n", getenv("GREETING"), getenv("MISSING") ? "set" : "unset");
    printf("pid %d\n", (int)getpid());
    return 0;
  }
  if (!strcmp(mode, "exit")) return atoi(argv[2]);
  if (!strcmp(mode, "trap")) {
    fprintf(stderr, "about to trap\n");
    __builtin_trap();
  }
  if (!strcmp(mode, "echo")) {
    char buffer[64];
    ssize_t n;
    while ((n = read(0, buffer, sizeof buffer)) > 0) write(1, buffer, (size_t)n);
    return (int)n;
  }
  if (!strcmp(mode, "answered-while-another-waits")) {
    // One thread waits in a read that nothing answers until the write below has been made and answered.
    pthread_t reader;
    int got = -2;
    pthread_create(&reader, 0, waits_for_input, &got);
    usleep(20000);
    printf("written while the read waits\n");
    fflush(stdout);
    pthread_join(reader, 0);
    printf("read %d\n", got);
    return 0;
  }
  if (!strcmp(mode, "calls")) {
    pthread_t t[8];
    long answered[8];
    long sum = 0;
    if (argc > 2) times = atol(argv[2]);
    for (int i = 0; i < 8; i++) pthread_create(&t[i], 0, calls, &answered[i]);
    for (int i = 0; i < 8; i++) {
      pthread_join(t[i], 0);
      sum += answered[i];
    }
    printf("answered %ld\n", sum);
    return 0;
  }
  if (!strcmp(mode, "threads")) {
    pthread_t t[8];
    long sum = 0;
    for (long i = 0; i < 8; i++) pthread_create(&t[i], 0, number, (void *)i);
    for (int i = 0; i < 8; i++) {
      void *value;
      pthread_join(t[i], &value);
      sum += (long)value;
    }
    printf("sum %ld\n", sum);
    return 0;
  }
  if (!strcmp(mode, "dup")) {
    int copy = dup(1);
    int high = fcntl(1, F_DUPFD_CLOEXEC, 20);
    printf("copy %d high %d flags %d %d\n", copy, high, fcntl(copy, F_GETFD), fcntl(high, F_GETFD));
    fflush(stdout);
    write(high, "through high\n", 13);
    close(high);
    printf("closed %d\n", write(high, "x", 1) < 0 ? errno == EBADF : 0);
    fflush(stdout);
    dup2(copy, 7);
    write(7, "through seven\n", 14);
    return 0;
  }
  if (!strcmp(mode, "many-at-once")) {
    // Many threads in different waits, all ended by the exit of the program.
    pthread_t t[24];
    for (int i = 0; i < 24; i++) pthread_create(&t[i], 0, i % 3 == 0 ? futex_sleeper : i % 3 == 1 ? sleeps_forever : spins, 0);
    usleep(30000);
    printf("leaving %d threads\n", 24);
    return 3;
  }
  return 99;
}
