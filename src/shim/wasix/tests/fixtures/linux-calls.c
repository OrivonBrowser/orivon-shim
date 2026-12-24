// Callbacks declared with another type than the one they are passed as: the C library calls each by what it declares.
#define _GNU_SOURCE
#include <pthread.h>
#include <search.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static volatile sig_atomic_t seen;
static void none() { seen++; }
static int answers(int sig) { seen++; return 7; }
static void three(int sig, siginfo_t *si, void *context) { seen++; }

static void handlers(void) {
  signal(SIGUSR1, (void (*)(int))none);
  raise(SIGUSR1);
  signal(SIGUSR1, (void (*)(int))answers);
  raise(SIGUSR1);
  signal(SIGUSR1, (void (*)(int))three);
  raise(SIGUSR1);
  struct sigaction action = {0};
  action.sa_handler = (void (*)(int))answers;
  action.sa_flags = SA_SIGINFO;
  sigaction(SIGUSR1, &action, 0);
  raise(SIGUSR1);
  printf("handlers %d\n", (int)seen);
}

static long long wide(const int *a, const int *b, void *unused) { return *a - *b; }
static int set_up() { return 1; }
static int dropped;
static int drop(void *key, int unused) { return ++dropped; }
static int thread(void *given) { return 5; }
static int picks() { return 1; }

static void callbacks(void) {
  int list[] = {5, 3, 9, 1}, key = 9;
  int (*by)(const void *, const void *) = (int (*)(const void *, const void *))wide;
  qsort(list, 4, sizeof *list, by);
  int *found = bsearch(&key, list, 4, sizeof *list, by);
  printf("sorted %d %d %d %d, found %d\n", list[0], list[1], list[2], list[3], found ? *found : -1);
  void *root = 0;
  for (int i = 0; i < 4; i++) tsearch(&list[i], &root, by);
  tdestroy(root, (void (*)(void *))drop);
  printf("destroyed %d\n", dropped);
  static pthread_once_t once = PTHREAD_ONCE_INIT;
  pthread_once(&once, (void (*)(void))set_up);
  pthread_t started;
  void *result;
  pthread_create(&started, 0, (void *(*)(void *))thread, 0);
  pthread_join(started, &result);
  printf("thread %ld\n", (long)result);
}

static int last(int unused) { puts("at exit"); return 0; }

int main(void) {
  handlers();
  callbacks();
  atexit((void (*)(void))last);
  return 0;
}
