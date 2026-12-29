// build: threads.wasm of the site: `threads <n>` starts n threads and prints the sum they made.
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
static atomic_int sum;
static void *add(void *n) { atomic_fetch_add(&sum, (int)(long)n); return 0; }
int main(int argc, char **argv) {
  int n = argc > 1 ? atoi(argv[1]) : 1;
  pthread_t t[64];
  for (long i = 0; i < n; i++) if (pthread_create(&t[i], 0, add, (void *)(i + 1))) return 2;
  for (int i = 0; i < n; i++) pthread_join(t[i], 0);
  printf("%d threads made %d\n", n, atomic_load(&sum));
  return 0;
}
