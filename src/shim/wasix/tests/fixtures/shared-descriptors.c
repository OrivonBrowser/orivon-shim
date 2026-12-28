// builds: exceptions
// Reads of one large file by threads that share descriptors. usage: shared <file of bytes i*7+(i>>8)> ; says ok or what differs.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/sendfile.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static const char *path; static long size;
static unsigned char want(long i) { return i * 7 + (i >> 8); }
static atomic_int bad;
static void check(int ok, const char *what) { if (!ok) { bad++; printf("WRONG %s\n", what); } }
static int right(const unsigned char *b, long at, long n) { for (long i = 0; i < n; i++) if (b[i] != want(at + i)) return 0; return 1; }
// One descriptor, four threads: each byte once.
static int one; static atomic_long total;
static void *part(void *x) { unsigned char b[5000]; unsigned s = (intptr_t)x * 77 + 1; for (;;) { long n = 1 + rand_r(&s) % 4999, r = read(one, b, n); if (r <= 0) break; total += r;
  } return 0; }
static void *seeker(void *x) { for (int i = 0; i < 20000; i++) lseek(one, 1, SEEK_CUR); return 0; }
// A thread cancelled while it reads: what it was told it read is where the file is.
static atomic_int slot; static _Atomic long told;
static void *reads(void *x) { int fd = *(int *)x; unsigned char b[100]; for (;;) { long r = read(fd, b, 37); if (r > 0) told += r; if (r <= 0) { lseek(fd, 0, SEEK_SET); told = 0; } } }
// Descriptors closed and opened while others read them.
static atomic_int stop, shared_fd = 200;
static void *churn(void *x) { while (!stop) { int low = open(path, O_RDONLY), fd = fcntl(low, F_DUPFD, 200); close(low); shared_fd = fd; for (volatile int i = 0; i < 300; i++); close(fd); } return 0; }
static void *steal(void *x) { char b[64]; while (!stop) read(shared_fd, b, 50); return 0; }
static atomic_long robbed, rounds;
static void *own(void *x) { unsigned char b[200]; while (!stop) { int fd = open(path, O_RDONLY); long at = 0; for (int i = 0; i < 12; i++) { long r = read(fd, b, 100); if (r != 100 || !right(b, at, r)) { robbed++; break; } at += r; } rounds++; close(fd); } return 0; }
static volatile sig_atomic_t hits; static int sfd; static void on(int s) { hits++; char b[3]; pread(sfd, b, 3, 5); }
int main(int argc, char **argv) {
  if (argc > 2) { int fd = atoi(argv[2]); unsigned char b[64]; long at = lseek(fd, 0, SEEK_CUR), n = read(fd, b, 64); printf("%s %s\n", argv[3], n == 64 && right(b, at, 64) ? "right" : "WRONG"); return 0; }
  path = argv[1]; int fd = open(path, O_RDONLY); struct stat st; fstat(fd, &st); size = st.st_size; setvbuf(stdout, 0, _IONBF, 0);
  pthread_t t[4]; one = open(path, O_RDONLY); for (intptr_t i = 0; i < 4; i++) pthread_create(&t[i], 0, part, (void *)i); for (int i = 0; i < 4; i++) pthread_join(t[i], 0);
  check(total == size, "four threads on one descriptor"); check(lseek(one, 0, SEEK_CUR) == size, "the place after them");
  lseek(one, 0, SEEK_SET); for (int i = 0; i < 4; i++) pthread_create(&t[i], 0, seeker, 0); for (int i = 0; i < 4; i++) pthread_join(t[i], 0); check(lseek(one, 0, SEEK_CUR) == 80000, "80,000 steps by four threads");
#ifndef __GLIBC__ // whose cancellation may lose what a read has done (its bug 12683)
  for (int i = 0; i < 200; i++) { int f = open(path, O_RDONLY); told = 0; pthread_create(&t[0], 0, reads, &f); for (volatile int j = 0; j < (i * 9973) % 60000; j++); pthread_cancel(t[0]); pthread_join(t[0], 0); long at = lseek(f, 0, SEEK_CUR); if (at != told) { printf("WRONG cancelled: told %ld, at %ld\n", (long)told, at); bad++; break; } close(f); }
#endif
  pthread_create(&t[0], 0, churn, 0); pthread_create(&t[1], 0, steal, 0); pthread_create(&t[2], 0, own, 0); sleep(1); stop = 1; for (int i = 0; i < 3; i++) pthread_join(t[i], 0);
  if (robbed) { printf("WRONG %ld of %ld files moved by a read of another\n", (long)robbed, (long)rounds); bad++; }
  unsigned char b[300]; lseek(fd, 1000, SEEK_SET); int d = dup(fd), e = fcntl(fd, F_DUPFD, 50); check(read(d, b, 10) == 10 && right(b, 1000, 10) && read(e, b, 10) == 10 && right(b, 1010, 10) && read(fd, b, 10) == 10 && right(b, 1020, 10), "copies of a descriptor");
  int left; check(ioctl(fd, FIONREAD, &left) == 0 && left == size - 1030, "FIONREAD");
  struct iovec v[3] = {{b, 5}, {0, 0}, {b + 5, 6}}; check(readv(fd, v, 3) == 11 && right(b, 1030, 11), "readv"); check(preadv(fd, v, 3, 77) == 11 && right(b, 77, 11), "preadv");
  check(read(fd, (void *)0xfffffff0ul, 100) == -1 && errno == EFAULT, "a bad pointer"); check(lseek(fd, 0, SEEK_CUR) == 1041, "the place after a bad pointer");
  check(lseek(fd, -5000000, SEEK_CUR) == -1 && errno == EINVAL, "a seek before the start"); check(write(fd, b, 1) == -1 && errno == EBADF, "a write"); check(open(path, O_RDWR) == -1 && (errno == EROFS || errno == EACCES), "opened to write");
  check(lseek(fd, size + 10, SEEK_SET) == size + 10 && read(fd, b, 5) == 0, "past the end"); check(lseek(fd, 5000000000ll, SEEK_SET) == 5000000000ll || errno == EINVAL, "far past the end"); lseek(fd, 2000, SEEK_SET);
  unsigned char *m = mmap(0, size, PROT_READ | PROT_WRITE, MAP_PRIVATE, fd, 0); check(m != MAP_FAILED && right(m, 0, size), "mapped"); if (m != MAP_FAILED) { memset(m, 0, size); check(pread(fd, b, 100, 500) == 100 && right(b, 500, 100), "after a private mapping was written"); munmap(m, size); }
  int p[2]; pipe(p); check(sendfile(p[1], fd, 0, 100) == 100 && read(p[0], b, 100) == 100 && right(b, 2000, 100) && lseek(fd, 0, SEEK_CUR) == 2100, "sendfile");
  sfd = fd; signal(SIGUSR1, on); for (int i = 0; i < 300; i++) { kill(getpid(), SIGUSR1); if (read(fd, b, 1) != 1 || !right(b, 2100 + i, 1)) { check(0, "reads with signals"); break; } } check(hits > 0, "signals"); lseek(fd, 2100, SEEK_SET);
  pid_t child; char n[16]; sprintf(n, "%d", fd); char *a[] = {argv[0], argv[1], n, "child", 0}; posix_spawn(&child, "/proc/self/exe", 0, 0, a, environ); int s; waitpid(child, &s, 0); check(lseek(fd, 0, SEEK_CUR) == 2164, "the place after a child read"); check(read(fd, b, 9) == 9 && right(b, 2164, 9), "after a child");
  a[3] = "exec"; printf(bad ? "%d wrong\n" : "ok\n", (int)bad); execv("/proc/self/exe", a); return 1;
}
