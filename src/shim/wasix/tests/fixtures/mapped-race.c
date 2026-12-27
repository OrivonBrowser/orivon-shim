// builds: exceptions
// link: -DP=65536
// Two mappings of a file that share SHARED pages, of which each byte has one thread that ever changes it: through one mapping or the
// other, by pwrite, or, in the page after, by the file's length. Whatever the others do meanwhile, each finds in its bytes what it put
// there last. One mapping is written to the file without a pause; in the other a thread stores now and then, so that a store
// comes while what the first one wrote is on its way there.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#define CELL 64
#define SHARED 16
#define CELLS (SHARED * P / CELL)
#define LENGTH ((2 * SHARED + 1) * P)
#ifndef MS
#define MS 400
#endif
static int fd;
static char *one, *other;
static pthread_barrier_t together;
static long now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000 + t.tv_nsec / 1000000; }

/* A cell: a byte of each thread in one word, a word of each, eight bytes of each; from 4 to 8, bytes of the thread that writes by call. */
static void put(char *base, int cell, int who, uint64_t v) {
  volatile char *c = base + cell * CELL; c[who] = v; *(volatile uint32_t *)(c + 16 + 4 * who) = v; *(volatile uint64_t *)(c + 32 + 8 * who) = v;
}
static int gone(char *base, int cell, int who, uint64_t v) {
  volatile char *c = base + cell * CELL; return (c[who] != (char)v) + (*(volatile uint32_t *)(c + 16 + 4 * who) != (uint32_t)v) + (*(volatile uint64_t *)(c + 32 + 8 * who) != v);
}

static void *all_over(void *a) {
  long who = (long)a, lost = 0; uint64_t v = 0;
  pthread_barrier_wait(&together);
  for (long end = now() + MS; now() < end;) {
    v += 0x0101010101010101u;
    for (int i = 0; i < CELLS; i++) put(other, i, who, v);
    msync(other, SHARED * P, MS_SYNC);
    for (int i = 0; i < CELLS; i++) lost += gone(other, i, who, v);
  }
  return (void *)lost;
}

static void *now_and_then(void *a) {
  static uint64_t last[CELLS];
  long who = (long)a, lost = 0; uint64_t v = 0, *mine = last; unsigned s = who; volatile unsigned idle;
  pthread_barrier_wait(&together);
  for (long end = now() + MS; now() < end;) {
    int cells[8];
    for (int turn = 0; turn < 8; turn++) {
      /* What is stored is the file's, so that the memory is as the other mapping left it when the next store comes. */
      msync(one, SHARED * P, MS_SYNC);
      s = s * 1103515245u + 12345u; v += 0x0101010101010101u;
      for (idle = s >> 9; idle; idle--);
      int cell = cells[turn] = (s >> 8) % CELLS;
      put(one, cell, who, mine[cell] = v);
    }
    for (int i = 0; i < 8; i++) lost += gone(one, cells[i], who, mine[cells[i]]);
  }
  for (int i = 0; i < CELLS; i++) lost += gone(one, i, who, mine[i]);
  return (void *)lost;
}

static void *writes(void *a) {
  long lost = 0; unsigned char v[3] = { 1, 2, 3 };
  pthread_barrier_wait(&together);
  for (long end = now() + MS, i = 0; now() < end; i++) {
    int at = i % CELLS * CELL + 4 + i % 2; for (int k = 0; k < 3; k++) v[k] += 7;
    pwrite(fd, v, 3, SHARED * P + at);
    lost += memcmp(one + at, v, 3) != 0; lost += memcmp(other + at, v, 3) != 0;
  }
  return (void *)lost;
}

static void *lengths(void *a) {
  long lost = 0; volatile char *last = other + SHARED * P;
  pthread_barrier_wait(&together);
  for (long end = now() + MS, i = 0; now() < end; i++) {
    ftruncate(fd, 2 * SHARED * P + 100); ftruncate(fd, LENGTH);
    lost += last[200] != 0; last[200] = 1 + i % 100; last[P - 1] = 'z';
    char b = 0; pread(fd, &b, 1, 2 * SHARED * P + 200); lost += b != 1 + i % 100; lost += last[200] != 1 + i % 100;
  }
  return (void *)lost;
}

int main(void) {
  static char file[SHARED * P];
  void *(*const work[])(void *) = { now_and_then, all_over, writes, lengths };
  pthread_t t[4]; long lost[4];
  fd = open("race", O_RDWR | O_CREAT | O_TRUNC, 0644); ftruncate(fd, LENGTH);
  one = mmap(0, 2 * SHARED * P, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); one += SHARED * P;
  other = mmap(0, (SHARED + 1) * P, PROT_READ | PROT_WRITE, MAP_SHARED, fd, SHARED * P);
  pthread_barrier_init(&together, 0, 4);
  for (long i = 0; i < 4; i++) pthread_create(t + i, 0, work[i], (void *)i);
  for (int i = 0; i < 4; i++) pthread_join(t[i], (void **)&lost[i]);
  printf("lost now and then %ld, all over %ld, written %ld, after a new length %ld\n", lost[0], lost[1], lost[2], lost[3]);
  pread(fd, file, sizeof file, SHARED * P);
  printf("the file is %s, the other mapping %s\n", memcmp(file, one, sizeof file) ? "not what is stored" : "what is stored", memcmp(one, other, sizeof file) ? "another" : "the same");
  return 0;
}
