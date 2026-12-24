// builds: exceptions
// What public suites found in the host: one call moves a whole regular file. It prints what Linux prints.
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#define SIZE (20 * 1000 * 1000)

int main(void) {
  char *data = calloc(1, SIZE);
  int fd = open("whole", O_CREAT | O_TRUNC | O_RDWR, 0600);
  printf("write %d\n", write(fd, data, SIZE) == SIZE);
  lseek(fd, 0, SEEK_SET);
  printf("read %d\n", read(fd, data, SIZE) == SIZE);
  return 0;
}
