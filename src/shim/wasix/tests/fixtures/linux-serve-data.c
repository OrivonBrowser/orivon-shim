// builds: asyncify
// A file removed while it is open, and another made under its name: two files, with two inode numbers, and locks of their own.
// A database keys what it knows of a file by (st_dev, st_ino), so a number that comes back makes two databases one.
#include <fcntl.h>
#include <stdlib.h>
#include <stdio.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
static int try_lock(int fd) {
  struct flock l = {.l_type = F_WRLCK, .l_whence = SEEK_SET, .l_start = 0, .l_len = 1};
  return fcntl(fd, F_SETLK, &l);
}
int main(void) {
  unlink("f");
  int old = open("f", O_RDWR | O_CREAT, 0600);
  printf("lock old %d\n", try_lock(old));
  unlink("f");
  int new = open("f", O_RDWR | O_CREAT, 0600);
  struct stat a, b, c;
  fstat(old, &a), fstat(new, &b), stat("f", &c);
  printf("same file %d, name is the new one %d, links %d %d\n", a.st_ino == b.st_ino, c.st_ino == b.st_ino, (int)a.st_nlink, (int)b.st_nlink);
  fflush(stdout);
  pid_t pid = fork();
  if (pid == 0) {
    int fd = open("f", O_RDWR);
    printf("child lock new %d\n", try_lock(fd));
    fflush(stdout);
    _exit(0);
  }
  waitpid(pid, 0, 0);
  unlink("f");
  // More than one orivon.fs answer carries, read whole as Linux reads it.
  size_t big = 10 * 1000 * 1000;
  char *bytes = calloc(1, big);
  int whole = open("big", O_RDWR | O_CREAT | O_TRUNC, 0600);
  printf("write %d", write(whole, bytes, big) == (ssize_t)big);
  printf(" pread %d\n", pread(whole, bytes, big, 0) == (ssize_t)big);
  unlink("big");
  return 0;
}
