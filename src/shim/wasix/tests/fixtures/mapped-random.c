// builds: exceptions
// link: -DP=65536
// Random calls on files mapped shared: what mappings and files hold after each, folded into one number for each thread. One thread, then
// eight, each with files of its own. V=1 in the environment prints a line for each call, to find the first that differs.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#define N 8
typedef struct { char *at; int pages, f, off, write, resv; } map_t;
typedef struct { unsigned s; int who, steps; char *out; size_t len; uint32_t h; } job;
static unsigned rnd(unsigned *s) { *s = *s * 1103515245u + 12345u; return (*s >> 16) & 0x7fff; }
static uint32_t sum(uint32_t h, const void *p, size_t n) { const unsigned char *c = p; while (n--) h = (h ^ *c++) * 16777619u; return h; }
static int verbose;
/* mremap. The C library gives a mapping the address of what is mapped of the file already, which may be two mappings that lie side by side
   as other threads' calls had it, and mremap refuses one over two with EFAULT: such a mapping is made anew at its new length. */
static char *resized(const map_t *c, int to, int fd) {
  char *p = mremap(c->at, c->pages * P, to * P, MREMAP_MAYMOVE);
#ifdef __orivon__
  if (p == MAP_FAILED && errno == EFAULT) {
    p = mmap(0, to * P, c->write ? 3 : PROT_READ, MAP_SHARED, fd, c->off * P);
    if (p != MAP_FAILED) munmap(c->at, c->pages * P);
  }
#endif
  return p;
}
static void *work(void *a) {
  job *j = a; unsigned *s = &j->s; map_t m[64]; int n = 0, fd[2]; char nm[64]; long size[2]; static _Thread_local char buf[N * P + 9];
  FILE *o = open_memstream(&j->out, &j->len);
  for (int i = 0; i < 2; i++) { sprintf(nm, "random-%d-%d", j->who, i); fd[i] = open(nm, O_RDWR); size[i] = N * P; }
  uint32_t h = 2166136261u;
  for (int i = 0; i < j->steps; i++) {
    int op = rnd(s) % 20, k = n ? rnd(s) % n : 0, r = -9; map_t *c = &m[k]; uint32_t was = h;
    if (op < 4 && n < 50) {
      int f = rnd(s) % 2, off = rnd(s) % N, pages = 1 + rnd(s) % (N - off), w = rnd(s) % 5 != 0;
      char *p = mmap(0, pages * P, w ? 3 : PROT_READ, MAP_SHARED, fd[f], off * P);
      r = p == MAP_FAILED; if (!r) m[n++] = (map_t){ p, pages, f, off, w };
    } else if (!n) continue;
    else if (op < 9) { /* a store, inside the file, seen by whoever looks next */
      if (!c->write) continue;
      int at = rnd(s) * 16 % (c->pages * P), len = 1 + rnd(s) % 9000; if (at + len > c->pages * P) len = c->pages * P - at;
      long end = size[c->f] - (long)c->off * P - at; if (end <= 0) continue; if (len > end) len = end;
      memset(c->at + at, 1 + rnd(s) % 250, len);
      pread(fd[c->f], buf, 1, 0);
      if (rnd(s) % 2) { r = pread(fd[c->f], buf, len + 50, (long)c->off * P + at - (at > 20 ? 20 : 0)); h = sum(h, buf, r); }
      else pread(fd[c->f], buf, len, (long)c->off * P + at); /* so that another copy of the bytes has them */
    } else if (op == 9) { int from = rnd(s) % c->pages, len = 1 + rnd(s) % (c->pages - from); r = msync(c->at + from * P, len * P, MS_SYNC); }
    else if (op == 10 || op == 11) { int from = rnd(s) % c->pages, len = 1 + rnd(s) % (c->pages - from); r = munmap(c->at + from * P, len * P); map_t q = *c; m[k] = m[--n];
      if (from) m[n++] = (map_t){ q.at, from, q.f, q.off, q.write }; if (from + len < q.pages) m[n++] = (map_t){ q.at + (from + len) * P, q.pages - from - len, q.f, q.off + from + len, q.write }; }
    else if (op == 12) { r = munmap(c->at, c->pages * P); m[k] = m[--n]; }
    else if (op == 13) { int to = 1 + rnd(s) % (N - c->off); char *p = resized(c, to, fd[c->f]); r = p == MAP_FAILED; if (!r) c->at = p, c->pages = to; }
    else if (op == 14) { /* over memory of no file, kept for it */
      char *z = mmap(0, 4 * P, 3, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0); int f = rnd(s) % 2; char *p = mmap(z + P, 2 * P, 3, MAP_SHARED | MAP_FIXED, fd[f], P); r = p != z + P;
      munmap(z, P); munmap(z + 3 * P, P); if (!r) m[n++] = (map_t){ p, 2, f, 1, 1 }; }
    else if (op == 15) { int w = rnd(s) % 3 != 0; r = mprotect(c->at, c->pages * P, w ? 3 : PROT_READ); c->write = w; }
    else if (op == 16) { int f = rnd(s) % 2; long at = rnd(s) * 16 % (N * P); int len = 1 + rnd(s) % 9000; memset(buf, 1 + rnd(s) % 250, len); r = pwrite(fd[f], buf, len, at) == len; if (at + len > size[f]) size[f] = at + len; }
    else if (op == 17) { int f = rnd(s) % 2; long to = rnd(s) % 3 ? N * P : rnd(s) * 16 % (N * P); r = ftruncate(fd[f], to); size[f] = to; }
    else if (op == 18) { char *x = malloc(1 + rnd(s) * 5); memset(x, 'X', 9); if (rnd(s) & 1) free(x); continue; }
    else { struct stat st; fstat(fd[c->f], &st); r = st.st_size; }
    if (n) { /* what a mapping shows, up to the end of its file */
      c = &m[rnd(s) % n]; pread(fd[c->f], buf, N * P, 0); long end = size[c->f] - (long)c->off * P; if (end > c->pages * P) end = c->pages * P;
      if (end > 0) h = sum(h, c->at, end); }
    if (verbose) fprintf(o, "%d %d: op %d r %d map %d %08x\n", j->who, i, op, r, n, h);
  }
  j->h = h; fclose(o); return 0;
}

static void round_of(int seed, int threads) {
  static char b[N * P + 9];
  char nm[64];
  pthread_t t[8];
  job j[8];
  for (int w = 0; w < threads; w++) for (int i = 0; i < 2; i++) { sprintf(nm, "random-%d-%d", w, i); int f = open(nm, O_RDWR | O_CREAT | O_TRUNC, 0644); memset(b, 'a' + i, N * P); write(f, b, N * P); close(f); }
  for (int i = 0; i < threads; i++) j[i] = (job){ seed * 8191u + i * 77u + 1, i, 60 };
  for (int i = 0; i < threads; i++) pthread_create(t + i, 0, work, j + i);
  for (int i = 0; i < threads; i++) pthread_join(t[i], 0);
  printf("%d:", seed);
  for (int i = 0; i < threads; i++) { printf("%s %08x", j[i].out, j[i].h); free(j[i].out); }
  /* What is still mapped is in the files all the same. */
  uint32_t h = 1;
  for (int w = 0; w < threads; w++) for (int i = 0; i < 2; i++) { sprintf(nm, "random-%d-%d", w, i); int f = open(nm, O_RDONLY); long n = read(f, b, sizeof b); h = sum(sum(h, &(int){ n }, 4), b, n); close(f); }
  printf(", files %08x\n", h);
}

int main(void) {
  verbose = getenv("V") != 0;
  for (int seed = 0; seed < 6; seed++) round_of(seed, seed & 1 ? 8 : 1);
  return 0;
}
