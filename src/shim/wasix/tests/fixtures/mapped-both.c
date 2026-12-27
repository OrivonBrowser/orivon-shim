// builds: exceptions
// A file mapped shared by a program that keeps the mapping as a copy, and by one that shares memory with others. This source is
// the second, which the test runs beside mapped-files.c's `partner`, and what each prints is what Linux prints.

#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>

/** Asks for memory shared with other programs from the start. */
__attribute__((export_name("__orivon_shared_always"))) void shared(void) {}

int main(void) {
  int fd = open("/tmp/mapped-files-data", O_RDWR);
  char *m = mmap(0, 65536, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  printf("the partner sees %s\n", m);
  strcpy(m + 100, "partner's");
  return munmap(m, 65536);
}
