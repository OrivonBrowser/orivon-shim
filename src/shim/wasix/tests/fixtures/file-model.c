// builds: exceptions
// Random calls on a few files by two processes of four threads, one at a time in an order the seed gives: what each
// answered is in `log.0` and `log.1` at the end, so that a run on Linux and one here can be compared line by line. Threads hand the turn on
// by a futex and processes by a pipe. usage: model <seed> <turns> ; runs in a folder `w` it makes.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/sendfile.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
#define SLOTS 8
static const char *NAMES[] = {"a", "b", "c", "d", "sub/e", "sub/f"};
#define FILES 6
static uint32_t seed; static int turns, me, in, out;
static int fds[SLOTS]; static char *logs; static size_t used, room;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t moved = PTHREAD_COND_INITIALIZER; static int turn;
static uint32_t rnd(uint32_t *s) { uint32_t x = *s; x ^= x << 13; x ^= x >> 17; x ^= x << 5; return *s = x; }
static uint32_t mix(uint32_t a, uint32_t b) { uint32_t h = a * 2654435761u ^ (b + 0x9e3779b9u) * 40503u; h ^= h >> 15; h *= 2246822519u; h ^= h >> 13; return h ? h : 1; }
static uint32_t crc(const unsigned char *p, long n) { uint32_t h = 2166136261u; for (long i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u; return h; }
static void put(const char *fmt, ...) { if (room - used < 400) logs = realloc(logs, room = room * 2 + 4096); va_list a; __builtin_va_start(a, fmt); used += vsnprintf(logs + used, room - used, fmt, a); __builtin_va_end(a); }
static const char *named(int e) { static __thread char n[12]; switch (e) { case ENOENT: return "ENOENT"; case EEXIST: return "EEXIST"; case EBADF: return "EBADF"; case EINVAL: return "EINVAL"; case EACCES: return "EACCES"; case ENODEV: return "ENODEV"; case EIO: return "EIO"; case ESTALE: return "ESTALE"; case EAGAIN: return "EAGAIN"; default: sprintf(n, "e%d", e); return n; } }
// Copies between parts of one file that may overlap are left out: their answer depends on pages in flight.
static int apart(int a, int b) { struct stat x, y; return !fstat(a, &x) && !fstat(b, &y) && x.st_ino != y.st_ino; }
static void act(int t, uint32_t *s, int step) {
  static __thread unsigned char buf[80000];
  int slot = rnd(s) % SLOTS, op = rnd(s) % 40, fd = fds[slot]; const char *name = NAMES[rnd(s) % FILES], *other = NAMES[rnd(s) % FILES];
  long r = 0; uint32_t c = 0; const char *what = "?"; errno = 0; uint32_t x = rnd(s), y = rnd(s);
  if (fd < 0) op = 0;
  long at = (y >> 8) % 3 == 0 ? y % 60000 : y % 3000;
  if (op == 0) {
    static const int FL[] = {O_RDONLY, O_RDWR, O_RDWR, O_RDWR | O_CREAT, O_RDWR | O_CREAT, O_WRONLY | O_CREAT, O_WRONLY | O_CREAT | O_TRUNC, O_RDWR | O_CREAT | O_TRUNC, O_WRONLY | O_CREAT | O_APPEND, O_RDWR | O_CREAT | O_APPEND, O_RDWR | O_CREAT | O_EXCL, O_RDWR | O_SYNC};
    if (fd >= 0) { what = "close"; r = close(fd); fds[slot] = -1; }
    else { what = "open"; int f = x % 12; int got = open(name, FL[f], 0644); r = got < 0 ? -1 : f; fds[slot] = got; }
  } else if (op <= 3) { what = "read"; long n = x % 4 == 0 ? y % 70000 : y % 600; r = read(fd, buf, n); if (r > 0) c = crc(buf, r); }
  else if (op <= 7) { what = "pread"; long n = x % 4 == 0 ? x % 70000 : x % 600; r = pread(fd, buf, n, at); if (r > 0) c = crc(buf, r); }
  else if (op <= 14) { what = "writes"; int n = 1 + x % 60; for (int i = 0; i < n; i++) { unsigned char b[7]; int l = 1 + (x >> 8) % 7; memset(b, 33 + (step * 7 + i) % 90, l); long w = write(fd, b, l); if (w < 0) { r = -1; break; } r += w; } }
  else if (op <= 20) { what = "pwrites"; int n = 1 + x % 40; for (int i = 0; i < n; i++) { unsigned char b[9]; int l = 1 + (x >> 8) % 9; memset(b, 33 + (step * 5 + i) % 90, l); long w = pwrite(fd, b, l, x % 3 ? at + i * l : (at + i * 977) % 60000); if (w < 0) { r = -1; break; } r += w; } }
  else if (op == 21) { what = "big"; long n = 1 + x % 40000; for (long i = 0; i < n; i++) buf[i] = 33 + (i * 31 + step) % 90; r = write(fd, buf, n); }
  else if (op <= 23) { what = "seek"; r = x % 3 == 0 ? lseek(fd, at, SEEK_SET) : x % 3 == 1 ? lseek(fd, (long)(y % 200) - 100, SEEK_CUR) : lseek(fd, -(long)(y % 100), SEEK_END); }
  else if (op == 24) { what = "ftruncate"; r = ftruncate(fd, at); }
  else if (op == 25) { what = "truncate"; r = truncate(name, at); }
  else if (op == 26) { struct stat st; what = "fstat"; r = fstat(fd, &st); if (!r) r = st.st_size; c = st.st_nlink; }
  else if (op == 27) { struct stat st; what = "stat"; r = stat(name, &st); if (!r) r = st.st_size, c = st.st_nlink; }
  else if (op == 28) { what = "rename"; r = rename(name, other); }
  else if (op == 29) { what = "unlink"; r = unlink(name); }
  else if (op == 30) { what = "link"; r = x % 3 ? 0 : link(name, other); }
  else if (op == 31) { what = "list"; DIR *d = opendir(x & 1 ? "." : "sub"); struct dirent *e; while (d && (e = readdir(d))) if (e->d_name[0] != '.' && e->d_name[0] != 'l') { r++; c += crc((void *)e->d_name, strlen(e->d_name)); } if (d) closedir(d); }
  else if (op == 32) { what = "fsync"; r = x & 1 ? fsync(fd) : fdatasync(fd); }
  else if (op == 33) { what = "dup"; int to = rnd(s) % SLOTS; if (to != slot && fds[to] >= 0) r = dup2(fd, fds[to]) < 0 ? -1 : 0; }
  else if (op == 34) { what = "map"; struct stat st; if (fstat(fd, &st) == 0 && st.st_size > 0) { unsigned char *m = mmap(0, st.st_size, PROT_READ, x & 1 ? MAP_PRIVATE : MAP_SHARED, fd, 0); r = m == MAP_FAILED ? -1 : st.st_size; if (r > 0) { c = crc(m, r); munmap(m, r); } } }
  else if (op == 35) { what = "mapwrite"; struct stat st; if (fstat(fd, &st) == 0 && st.st_size > 10) { unsigned char *m = mmap(0, st.st_size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0); r = m == MAP_FAILED ? -1 : st.st_size; if (r > 0) { for (int i = 0; i < 5; i++) m[(at + i * 131) % r] = 'A' + (step + i) % 26; if (x & 1) msync(m, r, MS_SYNC); munmap(m, r); } } }
  else if (op == 36) { what = "sendfile"; int to = fds[rnd(s) % SLOTS]; off_t o = at; if (to >= 0 && apart(to, fd)) { r = sendfile(to, fd, &o, 1 + x % 3000); c = o; } }
  else if (op == 37) { what = "writev"; struct iovec v[3] = {{"ab", 2}, {"", 0}, {"cdefg", 1 + x % 5}}; r = writev(fd, v, 3); }
  else if (op == 38) { what = "copyrange"; int to = fds[rnd(s) % SLOTS]; off_t o = at, p = y % 5000; if (to >= 0 && apart(to, fd)) { r = copy_file_range(fd, &o, to, &p, 1 + x % 3000, 0); c = o + p; } }
  else { what = "flock"; r = flock(fd, LOCK_EX | LOCK_NB); flock(fd, LOCK_UN); r = r < 0 ? -1 : 0; }
  put("%05d.%02d p%d t%d %s s%d %s %s = %ld %s %08x\n", turn, step, me, t, what, slot, name, other, r, r < 0 ? named(errno) : "-", c);
}
static uint32_t whose(int n) { return mix(seed * 7 + 1, n) >> 5; }
static void *thread(void *arg) {
  int t = (int)(intptr_t)arg;
  pthread_mutex_lock(&lock);
  for (;;) {
    while (turn < turns && !((int)(whose(turn) % 2) == me && (int)(whose(turn) / 2 % 4) == t)) {
      // The first thread of the process waits for the other process where the turn is its.
      if ((int)(whose(turn) % 2) != me && t == 0) { int next = turn; while (next < turns && (int)(whose(next) % 2) != me) next++; if (next < turns || me == 0) { char b; pthread_mutex_unlock(&lock); if (read(in, &b, 1) != 1) { put("the other is gone\n"); next = turns; } pthread_mutex_lock(&lock); } turn = next; pthread_cond_broadcast(&moved); }
      else pthread_cond_wait(&moved, &lock);
    }
    if (turn >= turns) break;
    uint32_t s = mix(seed, turn); int n = 1 + rnd(&s) % 6;
    for (int i = 0; i < n; i++) act(t, &s, i);
    turn++;
    if (turn < turns ? (int)(whose(turn) % 2) != me : me == 1) if (write(out, "x", 1) != 1) put("nobody reads\n");
    pthread_cond_broadcast(&moved);
  }
  pthread_mutex_unlock(&lock);
  return 0;
}
int main(int argc, char **argv) {
  seed = atoi(argv[1]); turns = atoi(argv[2]); pid_t child = 0;
  for (int i = 0; i < SLOTS; i++) fds[i] = -1;
  if (argc == 3) {
    mkdir("w", 0755); if (chdir("w")) return 2; mkdir("sub", 0755); int to[2], from[2]; if (pipe(to) || pipe(from)) return 2;
    char a[16], b[16]; sprintf(a, "%d", to[0]); sprintf(b, "%d", from[1]); fcntl(to[1], F_SETFD, FD_CLOEXEC); fcntl(from[0], F_SETFD, FD_CLOEXEC);
    char *args[] = {argv[0], argv[1], argv[2], a, b, 0}; int e = posix_spawn(&child, "/proc/self/exe", 0, 0, args, environ); if (e) { fprintf(stderr, "spawn: %s\n", strerror(e)); return 2; }
    close(to[0]); close(from[1]); in = from[0]; out = to[1];
  } else { me = 1; in = atoi(argv[3]); out = atoi(argv[4]); }
  // The files a turn that is not ours at the end was waiting for.
  pthread_t th[4]; for (int i = 0; i < 4; i++) pthread_create(&th[i], 0, thread, (void *)(intptr_t)i);
  for (int i = 0; i < 4; i++) pthread_join(th[i], 0);
  if (child) { int st; waitpid(child, &st, 0); if (st) put("child %x\n", st); child = 0; static unsigned char all[400000]; for (int i = 0; i < FILES; i++) { int f = open(NAMES[i], O_RDONLY); struct stat s; long n = f < 0 ? -1 : read(f, all, sizeof all); if (f >= 0) fstat(f, &s); put("END %s %ld %08x %d\n", NAMES[i], n, n > 0 ? crc(all, n) : 0, f < 0 ? 0 : (int)s.st_nlink); close(f); } }
  char file[8] = "log.0"; file[4] += me; int l = open(file, O_CREAT | O_WRONLY | O_TRUNC, 0644); if (write(l, logs, used) != (long)used) return 3; close(l);
  if (child) { int st; waitpid(child, &st, 0); if (st) printf("child %x\n", st); }
  return 0;
}
