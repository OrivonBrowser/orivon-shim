// builds: exceptions
/* A program's own memory above 3 GiB, where another program's shared memory lies: it is dropped, written out, made smaller and given back as below. */
#define _GNU_SOURCE
#include <stdio.h>
#include <sys/mman.h>
#define SAY(what) printf(#what " %d\n", (what))
int main(void) {
  size_t n = 256u << 20;
  unsigned char *p = MAP_FAILED;
  while (1) {
    p = mmap(NULL, n, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED || (size_t)p >= 0xC0000000u) break; // On 64 bits the first one is above.
  }
  SAY(p != MAP_FAILED);
  p[0] = p[70000] = p[1 << 20] = 1;
  SAY(madvise(p, 65536, MADV_DONTNEED));
  SAY(p[0]);
  SAY(p[70000]);
  SAY(madvise(p, 1 << 20, MADV_DONTNEED));
  SAY(p[70000]);
  SAY(p[1 << 20]);
  SAY(madvise(p, 1 << 20, MADV_WILLNEED));
  SAY(msync(p, 65536, MS_SYNC));
  SAY(mremap(p + (2 << 20), 1 << 20, 65536, 0) == p + (2 << 20));
  SAY(munmap(p, n));
}
