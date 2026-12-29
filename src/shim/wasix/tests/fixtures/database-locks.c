// builds: exceptions
// A program that locks a database as SQLite does and changes its `user_version`, the smallest change that is a commit: the number,
// and the two counters by which other connections know of it. It needs no journal, since the page is written whole in one call.
//
//   database-locks <database> <command>...
//     add <n>       n commits, each the number read and one more written; prints how often it was refused
//     get           prints the number, read under SHARED
//     hold <level>  takes shared, reserved, pending, exclusive or end (exclusive with no reserved, as the last connection to a log), says so, and waits for a line on descriptor 0
//     reserved      whether another holds RESERVED, as F_GETLK says
//     ls            the names in the working folder
//     rm            removes the database while it is open, closes it, and removes the working folder

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define PENDING 0x40000000L
#define RESERVED (PENDING + 1)
#define SHARED (PENDING + 2)
#define SHARED_SIZE 510

static int file;

static int lock(short type, long start, long length) {
  struct flock wanted = { .l_type = type, .l_whence = SEEK_SET, .l_start = start, .l_len = length };
  return fcntl(file, F_SETLK, &wanted);
}

static int share(void) {
  if (lock(F_RDLCK, PENDING, 1)) return -1;
  int got = lock(F_RDLCK, SHARED, SHARED_SIZE);
  int failed = errno;
  lock(F_UNLCK, PENDING, 1);
  errno = failed;
  return got;
}

static int raise_to(const char *level) {
  if (share()) return -1;
  if (!strcmp(level, "shared")) return 0;
  if (strcmp(level, "end") && lock(F_WRLCK, RESERVED, 1)) return -1;
  if (!strcmp(level, "reserved")) return 0;
  if (lock(F_WRLCK, PENDING, 1)) return -1;
  if (!strcmp(level, "pending")) return 0;
  return lock(F_WRLCK, SHARED, SHARED_SIZE);
}

static void lower(void) {
  lock(F_RDLCK, SHARED, SHARED_SIZE);
  lock(F_UNLCK, PENDING, 2);
  lock(F_UNLCK, 0, 0);
}

static unsigned number(const unsigned char *page, int at) {
  return (unsigned)page[at] << 24 | page[at + 1] << 16 | page[at + 2] << 8 | page[at + 3];
}

static void put(unsigned char *page, int at, unsigned value) {
  for (int i = 0; i < 4; i++) page[at + i] = value >> (24 - 8 * i);
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IOLBF, 0);
  file = open(argv[1], O_RDWR);
  if (file < 0) { printf("open: %s\n", strerror(errno)); return 1; }
  for (int i = 2; i < argc; i++) {
    const char *what = argv[i];
    if (!strcmp(what, "add")) {
      int refused = 0;
      for (int left = atoi(argv[++i]); left > 0;) {
        unsigned char head[100];
        if (raise_to("exclusive")) {
          if (errno != EAGAIN && errno != EACCES) { printf("lock: %s\n", strerror(errno)); return 1; }
          refused++;
          lower();
          usleep(2000);
          continue;
        }
        if (pread(file, head, sizeof head, 0) != sizeof head) { printf("read: %s\n", strerror(errno)); return 1; }
        unsigned change = number(head, 24) + 1;
        put(head, 24, change);
        put(head, 92, change);
        put(head, 60, number(head, 60) + 1);
        if (pwrite(file, head, sizeof head, 0) != sizeof head) { printf("write: %s\n", strerror(errno)); return 1; }
        lower();
        left--;
      }
      printf("added\n");
      fprintf(stderr, "refused %d\n", refused);
    } else if (!strcmp(what, "get")) {
      unsigned char head[100];
      if (share()) printf("busy\n");
      else {
        pread(file, head, sizeof head, 0);
        printf("%u\n", number(head, 60));
      }
      lower();
    } else if (!strcmp(what, "hold")) {
      char line[10];
      const char *level = argv[++i];
      if (raise_to(level)) printf("%s: %s\n", level, strerror(errno));
      else printf("holds %s\n", level);
      if (read(0, line, sizeof line) < 0) return 1;
      lower();
      printf("let go\n");
    } else if (!strcmp(what, "reserved")) {
      struct flock asked = { .l_type = F_WRLCK, .l_whence = SEEK_SET, .l_start = RESERVED, .l_len = 1 };
      if (fcntl(file, F_GETLK, &asked)) printf("F_GETLK: %s\n", strerror(errno));
      else printf("reserved: %s\n", asked.l_type == F_UNLCK ? "no" : "yes");
    } else if (!strcmp(what, "ls")) {
      DIR *folder = opendir(".");
      for (struct dirent *entry; (entry = readdir(folder));) if (entry->d_name[0] != '.') printf("%s\n", entry->d_name);
      closedir(folder);
    } else if (!strcmp(what, "rm")) {
      char at[1000];
      getcwd(at, sizeof at);
      if (unlink(argv[1])) printf("unlink: %s\n", strerror(errno));
      close(file);
      printf("rmdir: %s\n", rmdir(at) ? strerror(errno) : "ok");
    }
  }
  return 0;
}
