// A program whose files are fetched as it opens them (../../../worker/later-files.ts): it lists and stats them before any
// is read, then opens, seeks, maps and reads. Run as `later-files <folder>`, which holds `small`, `big`, `bad` and `sub/`.

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

static int byName(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void list(const char *path) {
  DIR *dir = opendir(path);
  char *names[64];
  int count = 0;
  for (struct dirent *entry; dir && (entry = readdir(dir)) && count < 64;) {
    if (entry->d_name[0] != '.') names[count++] = strdup(entry->d_name);
  }
  if (dir) closedir(dir);
  qsort(names, count, sizeof *names, byName);
  printf("%s:", path);
  for (int i = 0; i < count; i++) printf(" %s", names[i]);
  printf("\n");
}

static void about(const char *name) {
  struct stat st;
  if (stat(name, &st) != 0) { printf("stat %s: %s\n", name, strerror(errno)); return; }
  printf("stat %s: %s %lld mtime %lld mode %o\n", name, S_ISDIR(st.st_mode) ? "folder" : "file",
         S_ISDIR(st.st_mode) ? 0LL : (long long)st.st_size, (long long)st.st_mtime, S_ISDIR(st.st_mode) ? 0 : st.st_mode & 0777);
}

static void at(const char *name, long where, int length) {
  char bytes[64] = {0};
  int fd = open(name, O_RDONLY);
  if (fd < 0) { printf("open %s: %s\n", name, strerror(errno)); return; }
  off_t to = lseek(fd, where, SEEK_SET);
  ssize_t got = read(fd, bytes, length);
  if (got < 0) printf("read %s at %ld: %s\n", name, where, errno == EIO ? "EIO" : strerror(errno));
  else printf("read %s at %lld: %.*s (%zd)\n", name, (long long)to, (int)got, bytes, got);
  close(fd);
}

static void mapped(const char *name) {
  struct stat st;
  int fd = open(name, O_RDONLY);
  if (fd < 0 || fstat(fd, &st) != 0) { printf("open %s: %s\n", name, strerror(errno)); return; }
  char *bytes = mmap(NULL, st.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
  close(fd);
  if (bytes == MAP_FAILED) { printf("map %s: %s\n", name, strerror(errno)); return; }
  printf("map %s: %.*s\n", name, st.st_size < 20 ? (int)st.st_size : 20, bytes);
  munmap(bytes, st.st_size);
}

int main(int argc, char **argv) {
  if (argc != 2 || chdir(argv[1]) != 0) return 2;
  list(".");
  list("sub");
  about("small");
  about("big");
  about("sub");
  about("sub/run");
  about("none");
  printf("write: %s\n", open("small", O_WRONLY) < 0 ? strerror(errno) : "allowed");
  at("small", 0, 10);
  at("small", 4, 5);
  mapped("small");
  at("big", 1000000 - 4, 8);
  at("big", 2999990, 40);
  at("bad", 0, 4);
  at("bad", 0, 4);
  at("sub/run", 0, 9);
  return 0;
}
