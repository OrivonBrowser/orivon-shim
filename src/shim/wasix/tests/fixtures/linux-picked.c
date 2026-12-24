// A program working in a folder that is a disk of its own, which holds bytes and names and no modes, links or attributes:
// what linux-picked.test.ts starts it in. It prints what each call answers; a FAT disk on Linux answers the same.

#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/vfs.h>
#include <sys/xattr.h>
#include <unistd.h>

static const char *answer(long result) {
  static char text[32];
  if (result >= 0) {
    snprintf(text, sizeof text, "%ld", result);
    return text;
  }
  switch (errno) {
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case EEXIST: return "EEXIST";
    case EXDEV: return "EXDEV";
    case EBUSY: return "EBUSY";
    case EINVAL: return "EINVAL";
    case ENOTEMPTY: return "ENOTEMPTY";
    case EOPNOTSUPP: return "EOPNOTSUPP";
    case EIO: return "EIO";
    case EBADF: return "EBADF";
    case EACCES: return "EACCES";
  }
  snprintf(text, sizeof text, "errno %d", errno);
  return text;
}
#define SAY(label, call) do { long r = (long)(call); printf("%s: %s\n", label, answer(r)); } while (0)

static void put(const char *path, const char *text) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0666);
  if (fd < 0 || write(fd, text, strlen(text)) != (long)strlen(text)) printf("%s: cannot write: %s\n", path, answer(-1));
  if (fd >= 0) close(fd);
}

static void show(const char *path) {
  char text[64] = {0};
  int fd = open(path, O_RDONLY);
  long n = fd < 0 ? -1 : read(fd, text, sizeof text - 1);
  printf("%s: %s\n", path, n < 0 ? answer(-1) : text);
  if (fd >= 0) close(fd);
}

static int by_name(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void list(const char *path) {
  DIR *dir = opendir(path);
  if (dir == NULL) { printf("%s: %s\n", path, answer(-1)); return; }
  char *names[64];
  int count = 0;
  for (struct dirent *each; (each = readdir(dir)) != NULL && count < 64;)
    if (strcmp(each->d_name, ".") != 0 && strcmp(each->d_name, "..") != 0) names[count++] = strdup(each->d_name);
  closedir(dir);
  qsort(names, count, sizeof *names, by_name);
  printf("%s:", path);
  for (int i = 0; i < count; i++) printf(" %s", names[i]);
  printf("\n");
}

static void work(void) {
  char buf[512];
  show("notes.txt");
  SAY("mkdir", mkdir("made", 0777));
  put("made/new.txt", "new");
  SAY("append", ({ int fd = open("made/new.txt", O_WRONLY | O_APPEND); long n = write(fd, "er", 2); close(fd); n; }));
  show("made/new.txt");
  SAY("rmdir with a file", rmdir("made"));
  SAY("rename", rename("made/new.txt", "made/kept.txt"));
  list("made");
  put("over.txt", "over");
  SAY("rename over", rename("over.txt", "made/kept.txt"));
  show("made/kept.txt");
  SAY("rename to the app's files", rename("made/kept.txt", "/kept.txt"));
  SAY("rename into the pick", rename("/own.txt", "own.txt"));
  SAY("link", link("notes.txt", "second"));
  SAY("link to the app's files", link("notes.txt", "/second"));
  SAY("symlink", symlink("notes.txt", "pointer"));
  SAY("mkfifo", mkfifo("queue", 0666));
  SAY("chmod to what it is", chmod("notes.txt", 0644));
  SAY("chmod +x", chmod("notes.txt", 0755));
  SAY("chown to self", chown("notes.txt", getuid(), getgid()));
  SAY("xattr", setxattr("notes.txt", "user.tag", "x", 1, 0));
  struct timespec times[2] = {{1000000, 0}, {1000000, 0}};
  SAY("utime", utimensat(AT_FDCWD, "notes.txt", times, 0));
  struct stat st, outside;
  SAY("stat", stat("notes.txt", &st));
  printf("mtime kept: %d, mode %o\n", st.st_mtime == 1000000, (unsigned)st.st_mode & 0777);
  stat("/own.txt", &outside);
  int fd = open("notes.txt", O_RDWR);
  struct stat opened;
  fstat(fd, &opened);
  printf("another disk: %d, one disk: %d\n", st.st_dev != outside.st_dev, st.st_dev == opened.st_dev);
  SAY("flock", flock(fd, LOCK_EX));
  struct flock lock = {.l_type = F_WRLCK, .l_whence = SEEK_SET};
  SAY("fcntl lock", fcntl(fd, F_SETLK, &lock));
  char *map = mmap(NULL, 5, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (map != MAP_FAILED) { memcpy(map, "NOTES", 5); SAY("msync", msync(map, 5, MS_SYNC)); munmap(map, 5); }
  close(fd);
  show("notes.txt");
  struct statfs space;
  SAY("statfs", statfs(".", &space));
  printf("vfat: %d\n", space.f_type == 0x4d44);
  SAY("tmpfile", open(".", O_TMPFILE | O_RDWR, 0600));
  int sock = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un name = {.sun_family = AF_UNIX, .sun_path = "socket"};
  SAY("bind", bind(sock, (struct sockaddr *)&name, sizeof name));
  SAY("unlink", unlink("made/kept.txt"));
  SAY("rmdir", rmdir("made"));
  list(".");
  printf("getcwd under picked: %d\n", getcwd(buf, sizeof buf) != NULL && strncmp(buf, "/orivon/picked/", 15) == 0);
}

static void edges(void) {
  char cwd[512], link_text[512] = {0};
  getcwd(cwd, sizeof cwd);
  long n = readlink("/proc/self/cwd", link_text, sizeof link_text - 1);
  printf("/proc/self/cwd: %d\n", n > 0 && strcmp(link_text, cwd) == 0);
  SAY("remove the pick", rmdir(cwd));
  SAY("move the pick", rename(cwd, "/moved"));
  int fd = open(".", O_RDONLY | O_DIRECTORY);
  SAY("openat up and out", openat(fd, "../../app/own.txt", O_RDONLY) >= 0 ? 0 : -1);
  SAY("openat up", openat(fd, "../no-such-pick/x", O_RDONLY));
  chdir("..");
  list(".");
  SAY("mkdir in the list", mkdir("mine", 0777));
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  umask(022);
  if (argc > 1 && strcmp(argv[1], "edges") == 0) edges();
  else work();
  return 0;
}
