// Reads that are answered from what was read before, and what must still be seen: read-ahead.wasm <case>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static void show (const char *what, int fd, size_t size) {
  char buf[64] = { 0 };
  ssize_t got = read(fd, buf, size);
  printf("%s %zd %s\n", what, got, buf);
  fflush(stdout);
}

int main (int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  int a = open("data", O_RDWR | O_CREAT, 0644);
  if (strcmp(which, "told") == 0) {
    // The page changes the file, then says so on stdin.
    show("first", a, 4);
    char line[16];
    if (read(0, line, sizeof line) <= 0) return 1;
    show("then", a, 4);
  }
  if (strcmp(which, "own") == 0) {
    int b = open("data", O_RDWR);
    write(a, "abcdefgh", 8);
    lseek(a, 0, SEEK_SET);
    show("a", a, 2);
    lseek(b, 2, SEEK_SET);
    write(b, "XY", 2);
    show("a", a, 2);
    show("a", a, 4);
    struct stat before, after;
    fstat(a, &before);
    show("end", a, 4);
    lseek(b, 0, SEEK_END);
    write(b, "ij", 2);
    show("tail", a, 4);
    fstat(a, &after);
    printf("size %lld %lld\n", (long long)before.st_size, (long long)after.st_size);
    ftruncate(b, 1);
    lseek(a, 0, SEEK_SET);
    show("cut", a, 4);
  }
  return 0;
}
