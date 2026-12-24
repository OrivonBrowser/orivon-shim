// What programs do with files beyond WASI: named pipes (fifo), memory files and bytes moved between descriptors (moving),
// path-only and unnamed files (opens), and what only root may do (denied). Each case prints what Linux prints.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/acct.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/sendfile.h>
#include <sys/stat.h>
#include <sys/swap.h>
#include <sys/sysmacros.h>
#include <sys/uio.h>
#include <unistd.h>

static const char *errname(int number) {
#define NAME(n) case n: return #n;
  switch (number) {
    NAME(EPERM) NAME(ENOENT) NAME(ENXIO) NAME(EBADF) NAME(EAGAIN) NAME(EEXIST) NAME(ENOTDIR) NAME(EINVAL) NAME(ESPIPE) NAME(EPIPE)
  }
  return "other";
#undef NAME
}
static const char *err(long result) { return result < 0 ? errname(errno) : "ok"; }

static void *writer(void *arg) {
  int fd = open(arg, O_WRONLY);
  write(fd, "from a thread", 13);
  close(fd);
  return 0;
}

static int fifo_main(void) {
  signal(SIGPIPE, SIG_IGN);
  chdir("/tmp");
  unlink("fifo"); unlink("fifo2"); unlink("node"); unlink("moved");
  printf("mkfifo %s\n", err(mkfifo("fifo", 0600)));
  printf("again %s\n", err(mkfifo("fifo", 0600)));
  struct stat st;
  stat("fifo", &st);
  printf("is fifo %d size %ld\n", S_ISFIFO(st.st_mode) != 0, (long)st.st_size);
  printf("nonblock writer %s\n", err(open("fifo", O_WRONLY | O_NONBLOCK)));
  int reader = open("fifo", O_RDONLY | O_NONBLOCK);
  printf("nonblock reader %s\n", err(reader));
  char buf[64] = {0};
  printf("read with no writer %zd\n", read(reader, buf, sizeof buf));
  int w = open("fifo", O_WRONLY | O_NONBLOCK);
  printf("now a writer %s\n", err(w));
  printf("read empty %s\n", err(read(reader, buf, sizeof buf)));
  write(w, "abc", 3);
  struct pollfd p = {reader, POLLIN, 0};
  poll(&p, 1, 100);
  printf("poll in %d\n", (p.revents & POLLIN) != 0);
  int got = read(reader, buf, sizeof buf);
  printf("got %d %.*s\n", got, got, buf);
  close(w);
  printf("end %zd\n", read(reader, buf, sizeof buf));
  close(reader);

  pthread_t thread;
  pthread_create(&thread, 0, writer, "fifo");
  reader = open("fifo", O_RDONLY);
  memset(buf, 0, sizeof buf);
  got = read(reader, buf, sizeof buf);
  pthread_join(thread, 0);
  printf("blocking open got %d %s\n", got, buf);
  close(reader);

  int both = open("fifo", O_RDWR);
  write(both, "x", 1);
  printf("rdwr %zd\n", read(both, buf, 1));
  int w2 = open("fifo", O_WRONLY), r2 = open("fifo", O_RDONLY);
  printf("unlink while open %s\n", err(unlink("fifo")));
  write(w2, "y", 1);
  ssize_t still = read(r2, buf, 1);
  printf("still read %zd %c\n", still, buf[0]);
  close(both); close(r2);
  printf("broken %s\n", err(write(w2, "z", 1)));
  close(w2);
  printf("gone %s\n", err(stat("fifo", &st)));

  printf("mknod fifo %s\n", err(mknod("fifo2", S_IFIFO | 0600, 0)));
  printf("rename %s\n", err(rename("fifo2", "moved")));
  stat("moved", &st);
  printf("moved is fifo %d\n", S_ISFIFO(st.st_mode) != 0);
  printf("mknod file %s\n", err(mknod("node", S_IFREG | 0600, 0)));
  stat("node", &st);
  printf("is file %d\n", S_ISREG(st.st_mode) != 0);
  printf("mknod device %s\n", err(mknod("dev", S_IFCHR | 0600, makedev(1, 3))));
  printf("mkfifo no folder %s\n", err(mkfifo("none/f", 0600)));
  printf("mkfifoat %s\n", err(mkfifoat(AT_FDCWD, "fifo", 0600)));
  unlink("fifo"); unlink("moved"); unlink("node");
  return 0;
}

static void show_moving(const char *label, int fd) {
  char buf[128];
  ssize_t n = pread(fd, buf, sizeof buf, 0);
  printf("%s %zd %.*s\n", label, n, (int)(n < 0 ? 0 : n), buf);
}

static int moving_main(void) {
  chdir("/tmp");
  int mem = memfd_create("name", MFD_ALLOW_SEALING | MFD_CLOEXEC);
  printf("memfd %s\n", err(mem));
  printf("write %zd\n", write(mem, "abcdefgh", 8));
  struct stat st;
  fstat(mem, &st);
  printf("regular %d size %ld links %d\n", S_ISREG(st.st_mode) != 0, (long)st.st_size, (int)st.st_nlink);
  void *map = mmap(0, 8, PROT_READ, MAP_SHARED, mem, 0);
  printf("mapped %.8s\n", (char *)map);
  munmap(map, 8);
  char path[32];
  snprintf(path, sizeof path, "/proc/self/fd/%d", mem);
  int again = open(path, O_RDONLY);
  printf("reopen %s\n", err(again));
  show_moving("through proc", again);
  printf("seals %d\n", fcntl(mem, F_GET_SEALS));
  printf("seal grow %s\n", err(fcntl(mem, F_ADD_SEALS, F_SEAL_GROW | F_SEAL_SHRINK)));
  printf("grow %s\n", err(pwrite(mem, "x", 1, 20)));
  printf("inside %s\n", err(pwrite(mem, "X", 1, 0)));
  printf("truncate %s %s\n", err(ftruncate(mem, 2)), err(ftruncate(mem, 100)));
  printf("seal write %s\n", err(fcntl(mem, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_SEAL)));
  printf("write now %s\n", err(pwrite(mem, "Y", 1, 0)));
  printf("seal more %s\n", err(fcntl(mem, F_ADD_SEALS, F_SEAL_FUTURE_WRITE)));
  printf("seals %d\n", fcntl(mem, F_GET_SEALS));
  int plain = memfd_create("plain", 0);
  printf("plain seals %d add %s\n", fcntl(plain, F_GET_SEALS), err(fcntl(plain, F_ADD_SEALS, F_SEAL_WRITE)));
  printf("bad flags %s\n", err(memfd_create("x", 0x1000)));
  int file = open("moving", O_CREAT | O_TRUNC | O_RDWR, 0644);
  printf("file seals %s\n", err(fcntl(file, F_GET_SEALS)));

  write(file, "0123456789", 10);
  int copy = open("moving.copy", O_CREAT | O_TRUNC | O_RDWR, 0644);
  off_t from = 2, to = 0;
  printf("copy_file_range %zd", copy_file_range(file, &from, copy, &to, 5, 0));
  printf(" offsets %ld %ld position %ld\n", (long)from, (long)to, (long)lseek(file, 0, SEEK_CUR));
  show_moving("copy", copy);
  lseek(file, 8, SEEK_SET);
  ssize_t first = copy_file_range(file, 0, copy, 0, 100, 0);
  ssize_t then = copy_file_range(file, 0, copy, 0, 100, 0);
  printf("copy from position %zd then %zd\n", first, then);
  printf("copy flags %s\n", err(copy_file_range(file, 0, copy, 0, 1, 1)));
  off_t at = 0;
  lseek(copy, 0, SEEK_END);
  printf("sendfile %zd offset", sendfile(copy, file, &at, 4));
  printf(" %ld\n", (long)at);
  show_moving("copy", copy);

  int in[2], out[2];
  pipe(in);
  pipe(out);
  at = 1;
  printf("splice file to pipe %zd\n", splice(file, &at, in[1], 0, 6, 0));
  printf("tee %zd\n", tee(in[0], out[1], 100, 0));
  char buf[64];
  ssize_t n = read(out[0], buf, sizeof buf);
  printf("tee copy %zd %.*s\n", n, (int)n, buf);
  int dest = open("moving.spliced", O_CREAT | O_TRUNC | O_RDWR, 0644);
  printf("splice pipe to file %zd\n", splice(in[0], 0, dest, 0, 100, 0));
  show_moving("spliced", dest);
  printf("splice empty %s\n", err(splice(in[0], 0, dest, 0, 1, SPLICE_F_NONBLOCK)));
  printf("splice no pipe %s\n", err(splice(file, 0, dest, 0, 1, 0)));
  off_t zero = 0;
  printf("pipe offset %s\n", err(splice(in[0], &zero, dest, 0, 1, 0)));
  struct iovec parts[2] = {{"vm", 2}, {"splice", 6}};
  printf("vmsplice %zd\n", vmsplice(in[1], parts, 2, 0));
  n = read(in[0], buf, sizeof buf);
  printf("read %zd %.*s\n", n, (int)n, buf);
  printf("vmsplice to file %s\n", err(vmsplice(file, parts, 2, 0)));
  close(in[1]);
  printf("splice at end %zd\n", splice(in[0], 0, dest, 0, 10, 0));
  unlink("moving"); unlink("moving.copy"); unlink("moving.spliced");
  return 0;
}

static int opens_main(void) {
  chdir("/tmp");
  unlink("opens/file"); unlink("opens/linked"); unlink("opens/link"); rmdir("opens");
  mkdir("opens", 0755);
  int f = open("opens/file", O_CREAT | O_WRONLY, 0644);
  write(f, "12345", 5);
  close(f);
  symlink("file", "opens/link");

  int dir = open("opens", O_PATH | O_DIRECTORY);
  int path = openat(dir, "file", O_PATH);
  char buf[16];
  struct stat st;
  printf("path open %s\n", err(path));
  printf("read %s\n", err(read(path, buf, 1)));
  printf("write %s\n", err(write(path, "x", 1)));
  int got = fstat(path, &st);
  printf("fstat %s %ld\n", err(got), (long)st.st_size);
  printf("openat the dir %s\n", err(openat(dir, "file", O_RDONLY)));
  int link = openat(dir, "link", O_PATH | O_NOFOLLOW);
  fstat(link, &st);
  printf("link itself %d\n", S_ISLNK(st.st_mode) != 0);
  printf("fchdir a path dir %s\n", err(fchdir(dir)));
  chdir("/tmp");
  printf("path of nothing %s\n", err(open("opens/none", O_PATH)));
  printf("path dir on file %s\n", err(open("opens/file", O_PATH | O_DIRECTORY)));

  int tmp = open("opens", O_TMPFILE | O_RDWR, 0600);
  printf("tmpfile %s\n", err(tmp));
  write(tmp, "content", 7);
  int count = 0;
  char command[64];
  fstat(tmp, &st);
  printf("links %d size %ld\n", (int)st.st_nlink, (long)st.st_size);
  snprintf(command, sizeof command, "/proc/self/fd/%d", tmp);
  printf("linkat %s\n", err(linkat(AT_FDCWD, command, AT_FDCWD, "opens/linked", AT_SYMLINK_FOLLOW)));
  write(tmp, "!", 1);
  close(tmp);
  int back = open("opens/linked", O_RDONLY);
  int n = read(back, buf, sizeof buf);
  printf("linked reads %d %.*s\n", n, n, buf);
  close(back);
  printf("tmpfile read only %s\n", err(open("opens", O_TMPFILE | O_RDONLY, 0600)));
  printf("tmpfile on a file %s\n", err(open("opens/file", O_TMPFILE | O_RDWR, 0600)));

  printf("noatime %s\n", err(open("opens/file", O_RDONLY | O_NOATIME)));
  printf("direct %s\n", err(open("opens/file", O_RDONLY | O_DIRECT)));
  printf("ndelay %s\n", err(open("opens/file", O_RDONLY | O_NDELAY | O_LARGEFILE | O_ASYNC)));
  int a = open("opens/file", O_RDONLY);
  int b = dup(a), c = open("opens/file", O_RDONLY);
  printf("same %d other %d\n", fcntl(a, F_DUPFD_QUERY, b), fcntl(a, F_DUPFD_QUERY, c));
  printf("unknown %s\n", err(fcntl(a, 5000)));
  (void)count;
  return 0;
}

static int denied_main(void) {
  chdir("/tmp");
  printf("chroot %s\n", err(chroot("/tmp")));
  printf("chroot missing %s\n", err(chroot("/tmp/none")));
  printf("mount %s\n", err(mount("none", "/tmp", "tmpfs", 0, 0)));
  printf("umount %s\n", err(umount("/tmp")));
  printf("umount2 %s\n", err(umount2("/tmp", MNT_DETACH)));
  printf("umount2 bad %s\n", err(umount2("/tmp", 0x100)));
  printf("swapon %s\n", err(swapon("/tmp/none", 0)));
  printf("swapoff %s\n", err(swapoff("/tmp/none")));
  printf("acct %s\n", err(acct(0)));
  printf("handle %s\n", err(open_by_handle_at(AT_FDCWD, &(struct file_handle){0}, O_RDONLY)) );
  return 0;
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  setvbuf(stdout, 0, _IONBF, 0);
  if (strcmp(which, "fifo") == 0) return fifo_main();
  if (strcmp(which, "moving") == 0) return moving_main();
  if (strcmp(which, "opens") == 0) return opens_main();
  if (strcmp(which, "denied") == 0) return denied_main();
  return 64;
}
