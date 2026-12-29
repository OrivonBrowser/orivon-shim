// The time a new file or folder was made, by statx(), beside the change time stat() gives it: the same, as on Linux, whatever
// the mode it was made with, and it stays when the file is written.
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

static void report(const char* what, const char* path) {
  struct stat a;
  struct statx b;
  if (stat(path, &a) || statx(AT_FDCWD, path, 0, STATX_BASIC_STATS | STATX_BTIME, &b)) { perror(what); return; }
  printf("%s: birth %s, same as change %d\n", what, b.stx_mask & STATX_BTIME ? "known" : "unknown",
    b.stx_btime.tv_sec == a.st_ctim.tv_sec && b.stx_btime.tv_nsec == a.st_ctim.tv_nsec);
}

int main(void) {
  struct statx before, after;
  close(open("private", O_RDWR | O_CREAT, 0600));
  report("private file", "private");
  close(open("usual", O_RDWR | O_CREAT, 0644));
  report("usual file", "usual");
  mkdir("closed", 0700);
  report("private folder", "closed");
  statx(AT_FDCWD, "private", 0, STATX_BTIME, &before);
  usleep(30000);
  int fd = open("private", O_WRONLY);
  write(fd, "x", 1);
  close(fd);
  statx(AT_FDCWD, "private", 0, STATX_BTIME, &after);
  printf("birth stays when written: %d\n", before.stx_btime.tv_sec == after.stx_btime.tv_sec && before.stx_btime.tv_nsec == after.stx_btime.tv_nsec);
  unlink("private");
  unlink("usual");
  rmdir("closed");
  return 0;
}
