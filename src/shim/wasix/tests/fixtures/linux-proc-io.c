// /proc/<pid>/io counts what a program's reads and writes moved, as on Linux.
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
static long counts[4];
static long look(void) {
  char text[512];
  int fd = open("/proc/self/io", O_RDONLY);
  long n = read(fd, text, sizeof(text) - 1);
  text[n > 0 ? n : 0] = 0;
  close(fd);
  const char* names[] = {"rchar: ", "wchar: ", "syscr: ", "syscw: "};
  for (int i = 0; i < 4; i++) counts[i] = atol(strstr(text, names[i]) + 7);
  return n;
}
int main(void) {
  char data[4000];
  memset(data, 'x', sizeof(data));
  int ends[2];
  pipe(ends);
  long own = look();
  long before[4];
  memcpy(before, counts, sizeof(before));
  write(ends[1], data, 4000);
  read(ends[0], data, 1000);
  read(ends[0], data, 4000);
  look();
  printf("read %ld in %ld, written %ld in %ld\n", counts[0] - before[0] - own, counts[2] - before[2] - 1, counts[1] - before[1], counts[3] - before[3]);
  int fd = open("io-file", O_RDWR | O_CREAT | O_TRUNC, 0644);
  own = look();
  memcpy(before, counts, sizeof(before));
  pwrite(fd, data, 3000, 100);
  pread(fd, data, 4000, 1100);
  look();
  printf("read %ld in %ld, written %ld in %ld\n", counts[0] - before[0] - own, counts[2] - before[2] - 1, counts[1] - before[1], counts[3] - before[3]);
  unlink("io-file");
  return 0;
}
