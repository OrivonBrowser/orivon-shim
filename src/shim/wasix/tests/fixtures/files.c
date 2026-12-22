// builds: exceptions
// Files and folders, one case per subcommand. Each case works in the folder it is started in, which must be empty, and
// prints only what does not change from run to run, so its output under `wasmer run` is the expected output.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <semaphore.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/uio.h>
#include <unistd.h>
#include <utime.h>
#include <wasi/api.h>

static const char *strerrorname_np(int number) {
  static char other[24];
  switch (number) {
    case E2BIG: return "E2BIG";
    case EACCES: return "EACCES";
    case EAGAIN: return "EAGAIN";
    case EBADF: return "EBADF";
    case EBUSY: return "EBUSY";
    case EEXIST: return "EEXIST";
    case EFAULT: return "EFAULT";
    case EFBIG: return "EFBIG";
    case EINVAL: return "EINVAL";
    case EIO: return "EIO";
    case EISDIR: return "EISDIR";
    case ELOOP: return "ELOOP";
    case EMFILE: return "EMFILE";
    case ENAMETOOLONG: return "ENAMETOOLONG";
    case ENOENT: return "ENOENT";
    case ENOMEM: return "ENOMEM";
    case ENOSPC: return "ENOSPC";
    case ENOSYS: return "ENOSYS";
    case ENOTDIR: return "ENOTDIR";
    case ENOTEMPTY: return "ENOTEMPTY";
    case ENOTSUP: return "ENOTSUP";
    case EPERM: return "EPERM";
    case ERANGE: return "ERANGE";
    case EROFS: return "EROFS";
    case ESPIPE: return "ESPIPE";
    case EXDEV: return "EXDEV";
    case ENOTCAPABLE: return "ENOTCAPABLE";
    case EMLINK: return "EMLINK";
    case ENXIO: return "ENXIO";
  }
  snprintf(other, sizeof other, "errno %d", number);
  return other;
}

static const char *err(int result) { return result < 0 ? strerrorname_np(errno) : "ok"; }
#define R(expr) printf("%s -> %s\n", #expr, err((int)(expr)))

static void put(const char *path, const char *text) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd < 0) { printf("put %s: %s\n", path, strerrorname_np(errno)); return; }
  if (write(fd, text, strlen(text)) < 0) printf("put %s: write %s\n", path, strerrorname_np(errno));
  close(fd);
}

static void cat(const char *path) {
  char buf[128];
  int fd = open(path, O_RDONLY);
  if (fd < 0) { printf("cat %s: %s\n", path, strerrorname_np(errno)); return; }
  ssize_t n = read(fd, buf, sizeof buf);
  printf("cat %s: [%.*s] %zd\n", path, n < 0 ? 0 : (int)n, buf, n);
  close(fd);
}

static void kind(const char *path) {
  struct stat s;
  if (lstat(path, &s)) { printf("lstat %s: %s\n", path, strerrorname_np(errno)); return; }
  printf("lstat %s: %s size=%lld nlink=%llu\n", path,
         S_ISDIR(s.st_mode) ? "dir" : S_ISLNK(s.st_mode) ? "link" : S_ISCHR(s.st_mode) ? "chr" : "file",
         S_ISDIR(s.st_mode) ? 0 : (long long)s.st_size, S_ISDIR(s.st_mode) ? 0 : (unsigned long long)s.st_nlink);
}

static int by_name(const void *a, const void *b) { return strcmp(a, b); }

static void ls(const char *path) {
  char names[64][64];
  int count = 0;
  DIR *d = opendir(path);
  if (!d) { printf("ls %s: %s\n", path, strerrorname_np(errno)); return; }
  struct dirent *e;
  while ((e = readdir(d)) && count < 64) snprintf(names[count++], 64, "%s:%d", e->d_name, e->d_type);
  closedir(d);
  qsort(names, count, 64, by_name);
  printf("ls %s:", path);
  for (int i = 0; i < count; i++) printf(" %s", names[i]);
  printf("\n");
}

static void open_cases(void) {
  put("f", "hello");
  mkdir("d", 0755);
  R(open("missing", O_RDONLY));
  R(open("f", O_RDONLY | O_CREAT | O_EXCL, 0644));
  R(open("d", O_WRONLY));
  R(open("d", O_RDWR));
  R(open("d", O_RDONLY));
  R(open("f", O_RDONLY | O_DIRECTORY));
  R(open("f/", O_RDONLY));
  R(open("f/x", O_RDONLY));
  R(open("nodir/x", O_WRONLY | O_CREAT, 0644));
  R(open("new/", O_WRONLY | O_CREAT, 0644));
  R(open("", O_RDONLY));
  R(open("d", O_RDONLY | O_CREAT, 0644));
  R(open("d", O_RDONLY | O_CREAT | O_EXCL, 0644));
  int fd = open("f", O_WRONLY);
  char c;
  R(read(fd, &c, 1));
  close(fd);
  fd = open("f", O_RDONLY);
  R(write(fd, "x", 1));
  R(ftruncate(fd, 0));
  close(fd);
  fd = open("f", O_RDONLY | O_TRUNC);
  printf("trunc %s\n", err(fd));
  if (fd >= 0) close(fd);
  cat("f");
  fd = open("c", O_WRONLY | O_CREAT | O_CLOEXEC, 0644);
  printf("cloexec %d\n", fcntl(fd, F_GETFD));
  close(fd);
  fd = open("c", O_RDONLY);
  printf("cloexec %d\n", fcntl(fd, F_GETFD));
  close(fd);
#ifdef O_TMPFILE
  R(open(".", O_TMPFILE | O_RDWR, 0600));
#endif
}

static void position_cases(void) {
  char buf[32] = {0};
  put("f", "0123456789");
  int fd = open("f", O_RDWR);
  int other = dup(fd);
  R(read(fd, buf, 3));
  printf("tell %lld %lld\n", (long long)lseek(fd, 0, SEEK_CUR), (long long)lseek(other, 0, SEEK_CUR));
  printf("end %lld\n", (long long)lseek(fd, -2, SEEK_END));
  R(read(other, buf, 10));
  printf("read %.2s\n", buf);
  R(lseek(fd, -100, SEEK_CUR));
  R(lseek(fd, -1, SEEK_SET));
  R(lseek(fd, 0, 99));
  printf("tell %lld\n", (long long)lseek(fd, 0, SEEK_CUR));
  R(pread(fd, buf, 4, 2));
  printf("pread %.4s tell %lld\n", buf, (long long)lseek(fd, 0, SEEK_CUR));
  R(pwrite(fd, "AB", 2, 1));
  R(pread(fd, buf, 4, 100));
  cat("f");
  lseek(fd, 15, SEEK_SET);
  R(write(fd, "z", 1));
  struct stat s;
  fstat(fd, &s);
  printf("size %lld\n", (long long)s.st_size);
  R(pread(fd, buf, 8, 9));
  printf("sparse %d %d %d %c\n", buf[0], buf[1], buf[5], buf[6]);
  R(ftruncate(fd, 4));
  R(ftruncate(fd, 8));
  R(pread(fd, buf, 8, 0));
  printf("cut %c%c%c%c %d %d\n", buf[0], buf[1], buf[2], buf[3], buf[4], buf[7]);
  R(ftruncate(fd, -1));
  errno = posix_fallocate(fd, 6, 6);
  printf("fallocate %s\n", errno ? strerrorname_np(errno) : "ok");
  fstat(fd, &s);
  printf("size %lld\n", (long long)s.st_size);
  errno = posix_fadvise(fd, 0, 0, POSIX_FADV_SEQUENTIAL);
  printf("fadvise %s\n", errno ? strerrorname_np(errno) : "ok");
  R(fsync(fd));
  R(fdatasync(fd));
  close(other);
  close(fd);
}

static void append_cases(void) {
  put("f", "abc");
  int a = open("f", O_WRONLY | O_APPEND);
  int b = open("f", O_WRONLY | O_APPEND);
  R(write(a, "1", 1));
  R(write(b, "2", 1));
  R(write(a, "3", 1));
  printf("tell %lld\n", (long long)lseek(a, 0, SEEK_CUR));
  lseek(a, 0, SEEK_SET);
  R(write(a, "4", 1));
  cat("f");
  R(pwrite(a, "P", 1, 0));
  cat("f");
  R(truncate("f", 0));
  R(write(b, "x", 1));
  cat("f");
  fcntl(a, F_SETFL, 0);
  lseek(a, 0, SEEK_SET);
  R(write(a, "o", 1));
  cat("f");
  close(a);
  close(b);
}

static void gone_cases(void) {
  char buf[32] = {0};
  put("f", "data");
  int fd = open("f", O_RDWR);
  R(unlink("f"));
  kind("f");
  R(read(fd, buf, 4));
  printf("read %.4s\n", buf);
  R(write(fd, "more", 4));
  R(pread(fd, buf, 8, 0));
  printf("read %.8s\n", buf);
  struct stat s;
  R(fstat(fd, &s));
  printf("size %lld\n", (long long)s.st_size);
  close(fd);

  put("old", "old");
  put("new", "new");
  fd = open("old", O_RDONLY);
  R(rename("new", "old"));
  R(read(fd, buf, 3));
  printf("kept %.3s\n", buf);
  cat("old");
  close(fd);

  put("a", "moved");
  fd = open("a", O_RDWR);
  R(rename("a", "b"));
  R(pwrite(fd, "M", 1, 0));
  R(fsync(fd));
  cat("b");
  kind("a");
  close(fd);

  mkdir("d", 0755);
  put("d/f", "in");
  fd = open("d/f", O_RDWR);
  R(rename("d", "e"));
  R(pwrite(fd, "I", 1, 0));
  cat("e/f");
  close(fd);
}

static void name_cases(void) {
  mkdir("d", 0755);
  put("f", "f");
  R(mkdir("d", 0755));
  R(mkdir("f", 0755));
  R(mkdir("x/y", 0755));
  R(mkdir("f/y", 0755));
  R(mkdir("t/", 0755));
  R(rmdir("f"));
  R(rmdir("missing"));
  put("d/x", "x");
  R(rmdir("d"));
  R(unlink("d"));
  R(unlink("missing"));
  R(unlink("f/"));
  R(rmdir("."));
  R(rmdir("d/.."));
  R(rename("missing", "z"));
  R(rename("d", "d/sub"));
  R(rename("f", "d"));
  R(rename("d", "f"));
  R(rename("f", "f"));
  R(rename("t", "d"));
  R(rename("d", "t"));
  kind("t/x");
  R(rename("f", "nodir/f"));
  R(rename("f/", "g"));
  R(unlink("t/x"));
  R(rmdir("t/"));
  R(remove("f"));
  ls(".");
}

static void listing_cases(void) {
  mkdir("d", 0755);
  mkdir("d/sub", 0755);
  put("d/a", "");
  put("d/b", "bb");
  ls("d");
  ls("d/sub");
  ls("d/a");
  ls("nothing");
  DIR *d = opendir("d");
  struct dirent *e;
  int seen = 0;
  while ((e = readdir(d))) seen++;
  printf("count %d\n", seen);
  put("d/c", "");
  rewinddir(d);
  seen = 0;
  while ((e = readdir(d))) seen++;
  printf("after rewind %d\n", seen);
  closedir(d);
  // A folder larger than one buffer, so the cookie carries over.
  mkdir("big", 0755);
  char name[64];
  for (int i = 0; i < 300; i++) {
    snprintf(name, sizeof name, "big/entry-with-a-long-name-%03d", i);
    put(name, "");
  }
  d = opendir("big");
  seen = 0;
  while ((e = readdir(d))) seen++;
  printf("big %d\n", seen);
  rewinddir(d);
  seen = 0;
  while ((e = readdir(d))) {
    if (e->d_name[0] != '.') {
      snprintf(name, sizeof name, "big/%s", e->d_name);
      unlink(name);
      seen++;
    }
  }
  printf("removed while listing %d\n", seen);
  closedir(d);
  ls("big");
}

static void link_cases(void) {
  char buf[128];
  put("f", "target");
  R(symlink("f", "l"));
  R(symlink("f", "l"));
  R(symlink("f", "f"));
  kind("l");
  cat("l");
  struct stat s;
  R(stat("l", &s));
  printf("stat l size %lld link %d\n", (long long)s.st_size, S_ISLNK(s.st_mode));
  ssize_t n = readlink("l", buf, sizeof buf);
  printf("readlink %zd %.*s\n", n, n < 0 ? 0 : (int)n, buf);
  R(readlink("f", buf, sizeof buf));
  R(readlink("missing", buf, sizeof buf));
  n = readlink("l", buf, 0);
  printf("readlink0 %zd\n", n);
  R(open("l", O_RDONLY | O_NOFOLLOW));
  R(open("l", O_RDONLY | O_CREAT | O_EXCL, 0644));
  R(symlink("nowhere", "dangling"));
  R(open("dangling", O_RDONLY));
  R(stat("dangling", &s));
  kind("dangling");
  int fd = open("dangling", O_WRONLY | O_CREAT, 0644);
  printf("create through %s\n", err(fd));
  if (fd >= 0) close(fd);
  kind("nowhere");
  R(symlink("loop2", "loop1"));
  R(symlink("loop1", "loop2"));
  R(open("loop1", O_RDONLY));
  R(stat("loop1", &s));
  mkdir("d", 0755);
  put("d/inside", "in");
  R(symlink("d", "ld"));
  cat("ld/inside");
  ls("ld");
  cat("ld/../f");
  R(unlink("l"));
  cat("f");
  R(rename("ld", "ld2"));
  kind("ld2");
  ls("d");
  R(link("f", "hard"));
  kind("f");
  kind("hard");
  struct stat a, b;
  stat("f", &a);
  stat("hard", &b);
  printf("same file %d\n", a.st_ino == b.st_ino && a.st_dev == b.st_dev);
  fd = open("hard", O_WRONLY | O_APPEND);
  R(write(fd, "!", 1));
  close(fd);
  cat("f");
  R(unlink("f"));
  cat("hard");
  R(link("missing", "h2"));
  R(link("d", "h3"));
  R(link("hard", "d"));
}

static void time_cases(void) {
  struct stat s;
  put("f", "x");
  struct timespec set[2] = {{1000, 5000}, {2000, 7000}};
  R(utimensat(AT_FDCWD, "f", set, 0));
  stat("f", &s);
  printf("atime %lld.%09ld mtime %lld.%09ld\n", (long long)s.st_atim.tv_sec, s.st_atim.tv_nsec, (long long)s.st_mtim.tv_sec, s.st_mtim.tv_nsec);
  int fd = open("f", O_RDWR);
  struct timespec only[2] = {{0, UTIME_OMIT}, {3000, 0}};
  R(futimens(fd, only));
  fstat(fd, &s);
  printf("atime %lld mtime %lld\n", (long long)s.st_atim.tv_sec, (long long)s.st_mtim.tv_sec);
  R(futimens(fd, NULL));
  fstat(fd, &s);
  printf("now %d %d\n", s.st_atim.tv_sec > 1000000, s.st_mtim.tv_sec > 1000000);
  close(fd);
  struct utimbuf u = {10, 20};
  R(utime("f", &u));
  stat("f", &s);
  printf("utime %lld %lld\n", (long long)s.st_atim.tv_sec, (long long)s.st_mtim.tv_sec);
  R(utimensat(AT_FDCWD, "missing", set, 0));
  put("g", "");
  struct stat g;
  stat("g", &g);
  printf("new file time %d\n", g.st_mtim.tv_sec > 1000000 && g.st_ctim.tv_sec > 1000000);
}

static void cwd_cases(void) {
  char buf[512], start[512];
  getcwd(start, sizeof start);
  mkdir("a", 0755);
  mkdir("a/b", 0755);
  put("a/b/f", "deep");
  R(chdir("a"));
  getcwd(buf, sizeof buf);
  printf("at %s\n", buf + strlen(start));
  cat("b/f");
  R(chdir("b"));
  getcwd(buf, sizeof buf);
  printf("at %s\n", buf + strlen(start));
  cat("f");
  cat("../b/f");
  R(chdir("../.."));
  getcwd(buf, sizeof buf);
  printf("back %d\n", strcmp(buf, start) == 0);
  R(chdir("missing"));
  put("file", "");
  R(chdir("file"));
  char small[2];
  printf("small %s\n", getcwd(small, sizeof small) ? "ok" : strerrorname_np(errno));
  R(chdir("/tmp"));
  getcwd(buf, sizeof buf);
  printf("tmp %s\n", buf);
  put("scratch-file", "t");
  cat("/tmp/scratch-file");
  unlink("scratch-file");
  R(chdir(start));
  cat("a/b/f");
}

static void made_cases(void) {
  put("kept.txt", "kept");
  mkdir("kept-dir", 0755);
  put("gone.txt", "gone");
  put("old-name", "n");
  R(unlink("gone.txt"));
  R(rename("old-name", "new-name"));
}

static void root_case(void) { ls("."); }

__attribute__((import_module("wasi_snapshot_preview1"), import_name("path_create_directory")))
int raw_mkdir(int fd, unsigned path, unsigned length);

// What a program that means harm, or is wrong, may ask.
static void hostile_cases(void) {
  char buf[64];
  __wasi_size_t n = 0;
  put("/../../climbed", "in");
  cat("/climbed");
  unlink("/climbed");
  static char long_name[6000];
  memset(long_name, 'a', sizeof long_name - 1);
  R(open(long_name, O_RDONLY));
  printf("path pointer outside memory: %d\n", raw_mkdir(3, 0xfffffff0u, 8));
  int fd = open("f", O_RDWR | O_CREAT, 0644);
  printf("iovecs %d\n", __wasi_fd_pread(fd, (const __wasi_iovec_t *)buf, 100000, 0, &n));
  printf("readdir buffer outside memory: %d\n", __wasi_fd_readdir(3, (uint8_t *)0xfffffff0u, 4096, 0, &n));
  R(pwrite(fd, "x", 1, (off_t)1 << 62));
  close(fd);
  unlink("f");
  R(open("/proc/1/mem", O_RDONLY));
  R(open("/dev/mem", O_RDONLY));
  int exe = open("/proc/self/exe", O_RDONLY);
  printf("exe %s\n", err(exe));
  if (read(exe, buf, 4) == 4) printf("magic %d %c%c%c\n", buf[0], buf[1], buf[2], buf[3]);
  R(write(exe, "x", 1));
  ssize_t length = readlink("/proc/self/exe", buf, sizeof buf);
  printf("exe is %.*s\n", length < 0 ? 0 : (int)length, buf);
  R(unlink("/dev/null"));
  R(rmdir("/"));
  R(rmdir("/dev"));
  R(rename("/dev/null", "stolen"));
}

static void preopen_cases(void) {
  __wasi_prestat_t prestat;
  char name[8];
  for (int fd = 3; fd <= 5; fd++) {
    memset(name, 0, sizeof name);
    if (__wasi_fd_prestat_get(fd, &prestat) || __wasi_fd_prestat_dir_name(fd, (uint8_t *)name, prestat.u.dir.pr_name_len))
      continue;
    printf("preopen %d %s\n", fd, name);
    R(close(fd));
  }
  put("after", "x");
  cat("after");
  int fd = open("after", O_RDONLY);
  printf("first free %d\n", fd);
}

static void dirfd_cases(void) {
  mkdir("d", 0755);
  put("d/f", "rel");
  int dir = open("d", O_RDONLY | O_DIRECTORY);
  printf("dir %s\n", err(dir));
  int fd = openat(dir, "f", O_RDONLY);
  printf("openat %s\n", err(fd));
  close(fd);
  struct stat s;
  R(fstatat(dir, "f", &s, 0));
  R(mkdirat(dir, "sub", 0755));
  R(renameat(dir, "f", dir, "sub/g"));
  R(unlinkat(dir, "sub/g", 0));
  R(unlinkat(dir, "sub", AT_REMOVEDIR));
  char c;
  R(read(dir, &c, 1));
  R(write(dir, "x", 1));
  R(lseek(dir, 0, SEEK_CUR));
  R(ftruncate(dir, 0));
  R(fsync(dir));
  R(fstat(dir, &s));
  printf("dirfd is dir %d\n", S_ISDIR(s.st_mode));
  R(openat(1, "f", O_RDONLY));
  R(openat(99, "f", O_RDONLY));
  R(fstat(99, &s));
  R(lseek(1, 0, SEEK_CUR));
  R(ftruncate(1, 0));
  R(ftruncate(99, 0));
  close(dir);
}

static void dev_cases(void) {
  const char *devices[] = {"/dev/null", "/dev/zero", "/dev/urandom"};
  for (int i = 0; i < 3; i++) {
    char r[4] = {9, 9, 9, 9};
    int fd = open(devices[i], O_RDWR);
    printf("%s open %s\n", devices[i], err(fd));
    R(write(fd, "ab", 2));
    ssize_t n = read(fd, r, 4);
    printf("read %zd %d\n", n, i == 1 ? r[0] + r[3] : 0);
    close(fd);
  }
  int shm = open("/dev/shm/name", O_RDWR | O_CREAT | O_EXCL, 0600);
  printf("shm %s\n", err(shm));
  R(write(shm, "s", 1));
  close(shm);
  cat("/dev/shm/name");
  R(unlink("/dev/shm/name"));
  R(open("/dev/shm/name", O_RDONLY));
  int fd = open("/dev/null", O_WRONLY | O_CREAT | O_TRUNC, 0644);
  R(write(fd, "x", 1));
  close(fd);
  struct stat s;
  R(stat("/dev", &s));
  R(stat("/tmp", &s));
  R(stat("/bin", &s));
  R(stat("/etc", &s));
}

static void count(const char *path) {
  struct stat st;
  if (lstat(path, &st) != 0) printf("%s %s\n", path, strerrorname_np(errno));
  else printf("%s nlink %d size %d %s\n", path, (int)st.st_nlink, (int)st.st_size, S_ISDIR(st.st_mode) ? "dir" : S_ISLNK(st.st_mode) ? "link" : "file");
}

/* What the C library does in /dev/shm to make a named semaphore, and the rest a shared memory object is used for. */
static void shm_cases(void) {
  unlink("/dev/shm/a"); unlink("/dev/shm/b"); unlink("/dev/shm/c");
  put("/dev/shm/a", "hello");
  R(open("/dev/shm/a", O_CREAT | O_EXCL, 0600));
  R(link("/dev/shm/a", "/dev/shm/b"));
  count("/dev/shm/b");
  R(link("/dev/shm/a", "/dev/shm/b"));
  struct stat a, b;
  stat("/dev/shm/a", &a);
  stat("/dev/shm/b", &b);
  printf("same inode %d\n", a.st_ino == b.st_ino);
  int fd = open("/dev/shm/b", O_RDWR);
  R(unlink("/dev/shm/a"));
  R(unlink("/dev/shm/b"));
  count("/dev/shm/b");
  char buf[16] = {0};
  R(pwrite(fd, "J", 1, 0));
  R(pread(fd, buf, sizeof buf - 1, 0));
  printf("unlinked holds %s\n", buf);
  R(ftruncate(fd, 2));
  R(close(fd));
  put("/dev/shm/c", "one");
  R(mkdir("/dev/shm/d", 0700));
  R(rename("/dev/shm/c", "/dev/shm/d/c"));
  count("/dev/shm/d/c");
  R(rmdir("/dev/shm/d"));
  R(unlink("/dev/shm/d/c"));
  R(rmdir("/dev/shm/d"));
  sem_unlink("/named");
  sem_t *first = sem_open("/named", O_CREAT | O_EXCL, 0600, 2);
  printf("sem %s\n", first == SEM_FAILED ? strerrorname_np(errno) : "ok");
  sem_t *again = sem_open("/named", 0);
  printf("sem again %d\n", first == again);
  printf("sem exclusive %s\n", sem_open("/named", O_CREAT | O_EXCL, 0600, 1) == SEM_FAILED ? strerrorname_np(errno) : "ok");
  int value = -1;
  R(sem_wait(first));
  R(sem_getvalue(first, &value));
  printf("value %d\n", value);
  R(sem_close(first));
  R(sem_close(again));
  R(sem_unlink("/named"));
  R(sem_unlink("/named"));
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IONBF, 0);
  struct { const char *name; void (*run)(void); } cases[] = {
    {"open", open_cases}, {"position", position_cases}, {"append", append_cases}, {"gone", gone_cases},
    {"names", name_cases}, {"listing", listing_cases}, {"links", link_cases}, {"times", time_cases},
    {"cwd", cwd_cases}, {"made", made_cases}, {"root", root_case}, {"hostile", hostile_cases}, {"preopens", preopen_cases}, {"dirfd", dirfd_cases}, {"devices", dev_cases}, {"shm", shm_cases},
  };
  for (unsigned i = 0; i < sizeof cases / sizeof *cases; i++) {
    if (!strcmp(which, cases[i].name)) { cases[i].run(); return 0; }
  }
  return 64;
}
