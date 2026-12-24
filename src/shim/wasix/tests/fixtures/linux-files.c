// The Linux file calls, one subcommand a case. Built with the system's compiler on Linux it prints what Linux answers:
// `cc linux-files.c -o linux-files && ./linux-files <case> [file without attributes]`, in an empty folder.

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#if defined(__orivon__) || defined(__wasi__)
#include <stdint.h>
#include "orivon.h"

struct statfs {
  unsigned long long f_type, f_bsize, f_blocks, f_bfree, f_bavail, f_files, f_ffree, f_fsid, f_namelen, f_frsize, f_flags, f_spare[4];
};

#define FALLOC_FL_KEEP_SIZE 1
#define FALLOC_FL_PUNCH_HOLE 2
#define RENAME_NOREPLACE 1
#define RENAME_EXCHANGE 2
#define XATTR_CREATE 1

// The C library declares some of these now; these call the host themselves.
#define fallocate door_fallocate
#define renameat2 door_renameat2

#define P(p) ((long long)(uintptr_t)(p))
static long long call6(int number, long long a, long long b, long long c, long long d, long long e) {
  long long result = orivon_syscall(number, a, b, c, d, e, 0);
  if (result >= 0) return result;
  errno = (int)-result;
  return -1;
}

static int statfs(const char *path, struct statfs *out) { return (int)call6(43, P(path), P(out), 0, 0, 0); }
static int fstatfs(int fd, struct statfs *out) { return (int)call6(44, fd, P(out), 0, 0, 0); }
static int fallocate(int fd, int mode, off_t offset, off_t length) { return (int)call6(47, fd, mode, offset, length, 0); }
static int renameat2(int olddir, const char *from, int newdir, const char *to, unsigned flags) { return (int)call6(276, olddir, P(from), newdir, P(to), flags); }
static int setxattr(const char *p, const char *n, const void *v, size_t s, int f) { return (int)call6(5, P(p), P(n), P(v), s, f); }
static int lsetxattr(const char *p, const char *n, const void *v, size_t s, int f) { return (int)call6(6, P(p), P(n), P(v), s, f); }
static int fsetxattr(int fd, const char *n, const void *v, size_t s, int f) { return (int)call6(7, fd, P(n), P(v), s, f); }
static long getxattr(const char *p, const char *n, void *v, size_t s) { return call6(8, P(p), P(n), P(v), s, 0); }
static long lgetxattr(const char *p, const char *n, void *v, size_t s) { return call6(9, P(p), P(n), P(v), s, 0); }
static long fgetxattr(int fd, const char *n, void *v, size_t s) { return call6(10, fd, P(n), P(v), s, 0); }
static long listxattr(const char *p, char *l, size_t s) { return call6(11, P(p), P(l), s, 0, 0); }
static long llistxattr(const char *p, char *l, size_t s) { return call6(12, P(p), P(l), s, 0, 0); }
static long flistxattr(int fd, char *l, size_t s) { return call6(13, fd, P(l), s, 0, 0); }
static int removexattr(const char *p, const char *n) { return (int)call6(14, P(p), P(n), 0, 0, 0); }
static int lremovexattr(const char *p, const char *n) { return (int)call6(15, P(p), P(n), 0, 0, 0); }
static int fremovexattr(int fd, const char *n) { return (int)call6(16, fd, P(n), 0, 0, 0); }
#else
#include <sys/vfs.h>
#include <sys/xattr.h>
#endif

static const char *answer(long result) {
  static char text[32];
  if (result >= 0) {
    snprintf(text, sizeof text, "%ld", result);
    return text;
  }
  switch (errno) {
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case EBADF: return "EBADF";
    case EEXIST: return "EEXIST";
    case ENOTDIR: return "ENOTDIR";
    case EISDIR: return "EISDIR";
    case EINVAL: return "EINVAL";
    case ESPIPE: return "ESPIPE";
    case ERANGE: return "ERANGE";
    case ENODEV: return "ENODEV";
    case EFBIG: return "EFBIG";
    case E2BIG: return "E2BIG";
    case EOPNOTSUPP: return "EOPNOTSUPP";
    case ENAMETOOLONG: return "ENAMETOOLONG";
    case EFAULT: return "EFAULT";
    case ENOSYS: return "ENOSYS";
    default: snprintf(text, sizeof text, "errno %d", errno); return text;
  }
}

#define SHOW(label, call) do { errno = 0; long got = (long)(call); printf("%s: %s\n", label, answer(got)); } while (0)

static void put(const char *path, const char *text) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (write(fd, text, strlen(text)) < 0) perror("write");
  close(fd);
}

static void content(const char *path) {
  char bytes[64];
  int fd = open(path, O_RDONLY);
  if (fd < 0) { printf("%s: %s\n", path, answer(-1)); return; }
  long got = read(fd, bytes, sizeof bytes);
  close(fd);
  printf("%s: %ld '", path, got);
  for (long i = 0; i < got; i++) putchar(bytes[i] == 0 ? '.' : bytes[i]);
  printf("'\n");
}

static void space(void) {
  struct statfs st;
  put("file", "x");
  memset(&st, 0, sizeof st);
  SHOW("statfs", statfs("file", &st));
  printf("sane: %d\n", st.f_bsize > 0 && st.f_blocks > 0 && st.f_bfree <= st.f_blocks && st.f_bavail <= st.f_bfree && st.f_namelen >= 255);
  SHOW("statfs folder", statfs(".", &st));
  SHOW("statfs missing", statfs("missing", &st));
  SHOW("statfs under a file", statfs("file/x", &st));
  int fd = open("file", O_RDONLY);
  SHOW("fstatfs", fstatfs(fd, &st));
  close(fd);
  SHOW("fstatfs closed", fstatfs(fd, &st));
}

static void allocate(void) {
  put("file", "abcdefgh");
  int fd = open("file", O_RDWR), ro = open("file", O_RDONLY), folder = open(".", O_RDONLY), ends[2];
  SHOW("inside", fallocate(fd, 0, 0, 4));
  content("file");
  SHOW("extend", fallocate(fd, 0, 6, 6));
  content("file");
  SHOW("punch", fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 1, 3));
  content("file");
  SHOW("punch past the end", fallocate(fd, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 10, 100));
  content("file");
  SHOW("punch alone", fallocate(fd, FALLOC_FL_PUNCH_HOLE, 0, 1));
  SHOW("no length", fallocate(fd, 0, 0, 0));
  SHOW("negative offset", fallocate(fd, 0, -1, 4));
  SHOW("read only", fallocate(ro, 0, 0, 100));
  SHOW("folder", fallocate(folder, 0, 0, 1));
  if (pipe(ends) == 0) {
    SHOW("pipe", fallocate(ends[1], 0, 0, 1));
    SHOW("pipe's reading end", fallocate(ends[0], 0, 0, 1));
  }
  SHOW("closed", fallocate(999, 0, 0, 1));
  int appending = open("file", O_WRONLY | O_APPEND);
  SHOW("punch when appending", fallocate(appending, FALLOC_FL_PUNCH_HOLE | FALLOC_FL_KEEP_SIZE, 4, 2));
  content("file");
}

static void rename_(void) {
  put("a", "one");
  put("b", "two");
  SHOW("onto a file", renameat2(AT_FDCWD, "a", AT_FDCWD, "b", RENAME_NOREPLACE));
  content("a");
  content("b");
  SHOW("onto itself", renameat2(AT_FDCWD, "a", AT_FDCWD, "a", RENAME_NOREPLACE));
  SHOW("to a new name", renameat2(AT_FDCWD, "a", AT_FDCWD, "c", RENAME_NOREPLACE));
  content("a");
  content("c");
  SHOW("missing source", renameat2(AT_FDCWD, "a", AT_FDCWD, "d", RENAME_NOREPLACE));
  content("d");
  SHOW("into nowhere", renameat2(AT_FDCWD, "c", AT_FDCWD, "no/d", RENAME_NOREPLACE));
  mkdir("dir", 0755);
  mkdir("other", 0755);
  SHOW("folder onto a folder", renameat2(AT_FDCWD, "dir", AT_FDCWD, "other", RENAME_NOREPLACE));
  SHOW("folder to a new name", renameat2(AT_FDCWD, "dir", AT_FDCWD, "moved", RENAME_NOREPLACE));
  int folder = open("moved", O_RDONLY);
  SHOW("from a folder's number", renameat2(AT_FDCWD, "c", folder, "in", RENAME_NOREPLACE));
  content("moved/in");
  SHOW("plain replaces", renameat2(folder, "in", AT_FDCWD, "b", 0));
  content("b");
  SHOW("both flags", renameat2(AT_FDCWD, "b", AT_FDCWD, "e", RENAME_NOREPLACE | RENAME_EXCHANGE));
  SHOW("unknown flag", renameat2(AT_FDCWD, "b", AT_FDCWD, "e", 64));
}

// Two names swapped, and room asked for past the end that leaves the file as it is.
static void swap(void) {
  put("a", "one");
  put("b", "two");
  SHOW("exchange", renameat2(AT_FDCWD, "a", AT_FDCWD, "b", RENAME_EXCHANGE));
  content("a");
  content("b");
  int fd = open("a", O_RDWR);
  SHOW("reserve past the end", fallocate(fd, FALLOC_FL_KEEP_SIZE, 0, 100));
  SHOW("collapse", fallocate(fd, 8, 0, 4096));
  content("a");
}

static void attributes(const char *file) {
  char value[16], long_name[300];
  memset(long_name, 'x', sizeof long_name - 1);
  memcpy(long_name, "user.", 5);
  long_name[sizeof long_name - 1] = 0;
  int fd = open(file, O_RDONLY);
  SHOW("set", setxattr(file, "user.a", "v", 1, 0));
  SHOW("lset", lsetxattr(file, "user.a", "v", 1, XATTR_CREATE));
  SHOW("fset", fsetxattr(fd, "user.a", "v", 1, 0));
  SHOW("get", getxattr(file, "user.a", value, sizeof value));
  SHOW("lget", lgetxattr(file, "user.a", value, sizeof value));
  SHOW("fget", fgetxattr(fd, "user.a", value, sizeof value));
  SHOW("list", listxattr(file, value, sizeof value));
  SHOW("llist", llistxattr(file, value, sizeof value));
  SHOW("flist", flistxattr(fd, value, sizeof value));
  SHOW("remove", removexattr(file, "user.a"));
  SHOW("lremove", lremovexattr(file, "user.a"));
  SHOW("fremove", fremovexattr(fd, "user.a"));
  SHOW("bad flags", setxattr(file, "user.a", "v", 1, 8));
  SHOW("empty name", getxattr(file, "", value, sizeof value));
  SHOW("long name", setxattr(file, long_name, "v", 1, 0));
  SHOW("set missing", setxattr("missing", "user.a", "v", 1, 0));
  SHOW("list missing", listxattr("missing", value, sizeof value));
  SHOW("fget closed", fgetxattr(999, "user.a", value, sizeof value));
  SHOW("flist closed", flistxattr(999, value, sizeof value));
}

static void links(void) {
  struct stat st;
  char to[64] = "";
  put("f", "abc");
  int fd = open("f", O_RDONLY);
  dup2(fd, 9);
  readlink("/dev/fd", to, sizeof to - 1);
  printf("/dev/fd: link %d to %s\n", !lstat("/dev/fd", &st) && S_ISLNK(st.st_mode), to);
  printf("/dev/fd/9: link %d\n", !lstat("/dev/fd/9", &st) && S_ISLNK(st.st_mode));
  printf("/dev/stdin: link %d\n", !lstat("/dev/stdin", &st) && S_ISLNK(st.st_mode));
  int again = open("/dev/fd/9", O_RDONLY);
  memset(to, 0, sizeof to);
  read(again, to, 3);
  printf("through it: %s\n", to);
  printf("nofollow: %d\n", open("/dev/fd", O_RDONLY | O_NOFOLLOW) < 0 && errno == ELOOP);
  struct stat other;
  symlink("f", "s");
  printf("link of a link: %d\n", link("s", "h"));
  struct sockaddr_un at = {.sun_family = AF_UNIX, .sun_path = "sock"};
  printf("bound: %d\n", bind(socket(AF_UNIX, SOCK_STREAM, 0), (void *)&at, sizeof at));
  printf("a socket is no folder: %d\n", open("sock", O_RDONLY | O_DIRECTORY) < 0 && errno == ENOTDIR);
  printf("both: %d\n", !lstat("s", &st) && !lstat("h", &other) && S_ISLNK(other.st_mode) && st.st_ino == other.st_ino && st.st_nlink == 2 && other.st_nlink == 2);
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  if (strcmp(which, "space") == 0) space();
  else if (strcmp(which, "allocate") == 0) allocate();
  else if (strcmp(which, "rename") == 0) rename_();
  else if (strcmp(which, "swap") == 0) swap();
  else if (strcmp(which, "links") == 0) links();
  else if (strcmp(which, "attributes") == 0) {
    if (argc < 3) put("plain", "x");
    attributes(argc > 2 ? argv[2] : "plain");
  } else return 64;
  return 0;
}
