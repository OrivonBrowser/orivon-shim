// builds: exceptions
// Random looks at the names of a folder `m` that was there before the program, and random changes of names of its own beside them, by two processes of four
// threads, one at a time in an order the seed gives: what each answered is in `log.0` and `log.1` at the end, so that a run on Linux, where `m` is a folder
// like any other, and one here, where the site ships it, can be compared line by line. Threads hand the turn on by a futex and processes by a pipe.
// usage: names-model <seed> <turns> [<ways>]
// With `files:<n>` for <ways> there are two programs that nobody started together, each told by <n> which it is: they hand the turn on by nothing but files,
// in a way that the seed chooses each time (one of the first <m> with `files:<n>:<m>`), and ask without a pause, so that no other call tells them of anything (handed, awaited).
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
#define TEN "nnnnnnnnnn"
#define FIFTY TEN TEN TEN TEN TEN
#define LONG FIFTY FIFTY FIFTY FIFTY FIFTY "nnnnn"
// What is there from the start, and stays.
static const char *SHIPPED[] = {"m", "m/a", "m/a/index.js", "m/a/package.json", "m/a/lib", "m/a/lib/x.js", "m/a/lib/y.js", "m/b", "m/b/b.js", "m/b/Case.js"};
// What the program makes, moves and takes away.
static const char *OWN[] = {"m/a/own.js", "m/a/own", "m/a/lib/deep", "m/a/lib/deep/z.js", "m/new", "m/new/pkg", "m/new/pkg/index.js", "m/new.js", "m/link.js", "m/a/link", "top"};
// What is never there, or only seems to be.
static const char *NEVER[] = {"m/a.js", "m/a.json", "m/a/node_modules", "m/a/lib/x", "m/a/lib/x.js/y", "m/b.js", "m/b/b.js.json", "m/b/case.js", "m/none/a", "m/none", "m/a/lib/package.json",
  // Written in another way, too long for Linux, or in bytes that are no text.
  "m/a/", "m/a/index.js/", "m//a/index.js", "m/a/./index.js", "m/a/lib/../index.js", "m/a/link/../index.js", "m/a/link/z.js", "m/a/none/../index.js", "m/A/index.js", "M/a/index.js", "m/a/INDEX.js", "m/a/n one.js", "m/a/\xff\xfe.js", "m/a/\xc3\xa9.js",
  "m/a/" LONG, "m/a/" LONG "n", "m/" LONG "/" LONG, "m/a/.", "m/a/..", "m/b/../a/own.js", "m/a/lib/deep/../x.js", "m/a/lib/none/x.js"};
#define COUNT(list) ((int)(sizeof list / sizeof *list))
static uint32_t seed; static int turns, me, in, out; static char root[4096]; static char *logs; static int files = -1; static size_t used, room;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t moved = PTHREAD_COND_INITIALIZER; static int turn;
static uint32_t rnd(uint32_t *s) { uint32_t x = *s; x ^= x << 13; x ^= x >> 17; x ^= x << 5; return *s = x; }
static uint32_t mix(uint32_t a, uint32_t b) { uint32_t h = a * 2654435761u ^ (b + 0x9e3779b9u) * 40503u; h ^= h >> 15; h *= 2246822519u; h ^= h >> 13; return h ? h : 1; }
static uint32_t crc(const unsigned char *p, long n) { uint32_t h = 2166136261u; for (long i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u; return h; }
static void put(const char *fmt, ...) { if (room - used < 1200) logs = realloc(logs, room = room * 2 + 4096); va_list a; __builtin_va_start(a, fmt); used += vsnprintf(logs + used, room - used, fmt, a); __builtin_va_end(a); }
static const char *named(int e) { static __thread char n[12]; switch (e) { case ENOENT: return "ENOENT"; case EEXIST: return "EEXIST"; case ENOTDIR: return "ENOTDIR"; case EISDIR: return "EISDIR"; case ENOTEMPTY: return "ENOTEMPTY"; case EINVAL: return "EINVAL"; case ELOOP: return "ELOOP"; case EACCES: return "EACCES"; case ENAMETOOLONG: return "ENAMETOOLONG"; default: sprintf(n, "e%d", e); return n; } }
static const char *any(uint32_t *s) { int at = rnd(s) % (COUNT(SHIPPED) + COUNT(OWN) * 2 + COUNT(NEVER)); if (at < COUNT(SHIPPED)) return SHIPPED[at]; at -= COUNT(SHIPPED); return at < COUNT(OWN) * 2 ? OWN[at / 2] : NEVER[at - COUNT(OWN) * 2]; }
// Most looks of a turn are at names of one folder, as a program's that loads modules: only then is a thread told the rest of them.
static const char *FOLDERS[] = {"m", "m/a", "m/a/lib", "m/b"};
// What was changed last is looked at more than anything else, by whoever has the turn.
static const char *recent[2];
static const char *near(uint32_t *s, const char *folder) { if (recent[0] && rnd(s) % 4 == 0) return recent[rnd(s) % 2]; const char *name = any(s); if (!strchr(name, '/')) name = "m/a"; if (rnd(s) % 5) for (int i = 0; i < 30 && !(strrchr(name, '/') - name == (long)strlen(folder) && !strncmp(name, folder, strlen(folder))); i++) if (!strchr(name = any(s), '/')) name = "m/a"; return name; }
static const char *whole(const char *name) { static __thread char paths[2][5000]; static __thread int which; char *path = paths[which ^= 1]; snprintf(path, sizeof paths[0], "%s/%s", root, name); return path; }
// The dates of what is there from the start, and those that are set, are old; what a program makes has the date of the run, which is nobody's to compare.
static long dated(long seconds) { return seconds < 1000000000 ? seconds : 0; }
// How many names a folder shows, their sum, and whether the numbers in the listing are those `stat` gives.
static long listing(const char *path, uint32_t *sum) {
  DIR *d = opendir(path); if (!d) return -1; long n = 0; struct dirent *e; struct stat st;
  while ((e = readdir(d))) { if (e->d_name[0] == '.' || !strncmp(e->d_name, "turn", 4)) continue; n++; *sum += crc((unsigned char *)e->d_name, strlen(e->d_name)); if (fstatat(dirfd(d), e->d_name, &st, AT_SYMLINK_NOFOLLOW)) n += 10000; else if (st.st_ino != e->d_ino) n += 1000; }
  closedir(d); errno = 0; return n;
}
static const char *SHIPPED_FILES[] = {"m/a/index.js", "m/a/package.json", "m/a/lib/x.js", "m/b/b.js"};
static void look(int t, uint32_t *s, int step, const char *folder) {
  const char *name = near(s, folder), *path = whole(name), *what; struct stat st; int how = rnd(s) % 14; long r; uint32_t c = 0; char kind = '-'; errno = 0;
  // A path from the working folder, now and then, which is the same place.
  if (rnd(s) % 6 == 0) path = name;
  if (how < 6) {
    // By statx, as libuv asks, whose answer this thread may know.
    struct statx x; what = how < 4 ? "stat" : "lstat"; r = statx(AT_FDCWD, path, how < 4 ? 0 : AT_SYMLINK_NOFOLLOW, STATX_BASIC_STATS, &x);
    if (!r) { st.st_mode = x.stx_mode; st.st_size = x.stx_size; kind = S_ISDIR(st.st_mode) ? 'd' : S_ISLNK(st.st_mode) ? 'l' : 'f'; c = st.st_mode & 0777; if (kind == 'f') r = st.st_size, c |= (uint32_t)dated(x.stx_mtime.tv_sec) << 9; if (kind == 'l') c = 0; }
  } else if (how == 6) { what = "access"; r = access(path, rnd(s) % 3 ? rnd(s) % 2 ? F_OK : R_OK : X_OK); }
  else if (how == 7) { what = "nofollow"; int fd = open(path, O_RDONLY | O_NOFOLLOW); r = fd < 0 ? -1 : 0; if (fd >= 0) close(fd); }
  else if (how == 8) { what = "folder"; int fd = open(path, O_RDONLY | O_DIRECTORY); r = fd < 0 ? -1 : 0; if (fd >= 0) close(fd); }
  else if (how == 9) {
    // The file that is open is the one of that name.
    what = "same"; struct stat now; int fd = open(path, O_RDONLY); r = fd < 0 ? -1 : 0; if (fd >= 0) { r = fstat(fd, &st) || stat(path, &now) ? 3 : st.st_ino == now.st_ino && st.st_dev == now.st_dev; close(fd); }
  } else if (how == 10) { what = "list"; r = listing(rnd(s) % 3 ? whole(folder) : path, &c); }
  else if (how == 11) { what = "empty"; struct statx x; int fd = open(path, O_PATH); r = fd < 0 ? -1 : statx(fd, "", AT_EMPTY_PATH, STATX_BASIC_STATS, &x); if (!r) kind = S_ISDIR(x.stx_mode) ? 'd' : 'f', c = x.stx_mode & 0777; int e = errno; if (fd >= 0) close(fd); errno = e; }
  else if (how == 12) { what = "from"; char at[300]; snprintf(at, sizeof at, "%s", folder); struct statx x; int fd = open(whole(at), O_RDONLY | O_DIRECTORY); size_t n = strlen(folder); r = fd < 0 ? -1 : statx(fd, !strncmp(name, folder, n) && name[n] == '/' && name[n + 1] && name[n + 1] != '/' ? name + n + 1 : "../m", 0, STATX_BASIC_STATS, &x); if (!r) kind = S_ISDIR(x.stx_mode) ? 'd' : 'f', c = x.stx_mode & 0777; int e = errno; if (fd >= 0) close(fd); errno = e; }
  else { static __thread unsigned char buf[70000]; what = "read"; int fd = open(path, O_RDONLY); r = fd < 0 ? -1 : 0; if (fd >= 0 && !fstat(fd, &st) && S_ISREG(st.st_mode)) { long n; while ((n = read(fd, buf + r, sizeof buf - r)) > 0) r += n; c = crc(buf, r); } int e = errno; if (fd >= 0) close(fd); errno = e; }
  put("%05d.%02d p%d t%d %s %s = %ld %s %c %08x\n", turn, step, me, t, what, strlen(name) > 200 ? strlen(name) > 300 ? "two long names" : strlen(name) == 259 ? "a long name" : "a longer name" : name, r, r < 0 ? named(errno) : "-", kind, c);
}
static void change(int t, uint32_t *s, int step) {
  const char *name = OWN[rnd(s) % COUNT(OWN)], *other = OWN[rnd(s) % COUNT(OWN)], *what; char path[5000]; snprintf(path, sizeof path, "%s/%s", root, name); long r = -1; uint32_t x = rnd(s); errno = 0;
  // The modes of folders come last: from the first that nobody may enter on, threads look for nothing by themselves.
  int which = rnd(s) % (turn < turns * 3 / 4 ? 14 : 15);
  // Modes and dates are in no disk here: another program is told of them by a message, which may come after the file that hands the turn on.
  if (files >= 0 && (which == 8 || which == 10 || which == 11 || which == 14)) which = 0;
  recent[0] = name, recent[1] = which == 7 || which == 12 ? other : which == 9 ? "m/a/link" : name;
  switch (which) {
    case 0: case 1: case 2: { what = "make"; int fd = open(path, O_CREAT | O_WRONLY | (x % 3 ? 0 : O_EXCL) | (x % 5 ? 0 : O_TRUNC), 0644); r = fd < 0 ? -1 : 0; if (fd >= 0) { char b[50]; memset(b, 'a' + x % 26, sizeof b); r = write(fd, b, 1 + x % 50); close(fd); } break; }
    case 3: case 4: what = "mkdir"; r = mkdir(path, 0755); break;
    case 5: what = "unlink"; r = unlink(path); if (r && (errno == EISDIR || errno == EPERM)) errno = EISDIR; break;
    case 6: what = "rmdir"; r = rmdir(path); break;
    case 7: { what = "rename"; r = rename(path, whole(other)); /* Which of several refusals is told is another test's. */ if (r) errno = EINVAL; break; }
    case 8: what = "chmod"; r = chmod(path, x % 2 ? 0755 : 0700); break;
    case 9: { static const char *TO[] = {"own", "own.js", "../b", "lib"}; what = "symlink"; r = symlink(TO[x % 4], whole("m/a/link")); name = TO[x % 4]; break; }
    case 10: { static const mode_t MODE[] = {0644, 0600, 0200, 0755}; what = "chmod"; name = SHIPPED_FILES[rnd(s) % COUNT(SHIPPED_FILES)]; r = chmod(whole(name), MODE[x % 4]); break; }
    case 11: { what = "date"; name = SHIPPED_FILES[rnd(s) % COUNT(SHIPPED_FILES)]; struct timespec to[2] = {{0, UTIME_OMIT}, {600000000 + x % 1000, 0}}; r = utimensat(AT_FDCWD, whole(name), to, 0); break; }
    case 12: {
      // A child on this thread and in its memory, which looks and makes.
      what = "child"; int st = 0; char one[5000]; snprintf(one, sizeof one, "%s", whole(other)); pid_t child = vfork();
      if (!child) { struct stat now; int was = !stat(path, &now); int made = x % 2 ? !mkdir(one, 0755) : !rmdir(one); _exit(was | made << 1 | !stat(one, &now) << 2 | !access(path, F_OK) << 3); }
      r = child < 0 ? -1 : waitpid(child, &st, 0) == child ? WEXITSTATUS(st) : -2; break;
    }
    case 13: {
      // From a folder of its own, which may go while it is the working folder.
      what = "away"; struct stat now; r = chdir(path); if (r) break;
      r = (stat("../index.js", &now) == 0) | (stat("z.js", &now) == 0) << 1 | (stat(".", &now) == 0) << 2; if (x % 2) r |= (rmdir(path) == 0) << 3;
      r |= !stat("z.js", &now) << 5 | !stat(path, &now) << 7 | !stat(whole("m/a/index.js"), &now) << 8; if (chdir(*root ? root : "/")) r = -3; break;
    }
    case 14: { static const mode_t MODE[] = {0755, 0600, 0, 0711}; what = "chmod"; name = FOLDERS[rnd(s) % COUNT(FOLDERS)]; r = chmod(whole(name), MODE[x % 4]); break; }
  }
  put("%05d.%02d p%d t%d %s %s %s = %ld %s\n", turn, step, me, t, what, name, other, r, r < 0 ? named(errno) : "-");
}
// The turn goes to another program by files alone. `turn` holds the number of the turn; a lock or a name says when to read it, or its own content does.
enum { BY_STAT, BY_OPEN, BY_ACCESS, BY_TAKING, BY_LINK, BY_LISTING, BY_CONTENT, BY_THE_SAME_FILE, BY_LOCK_FILE, BY_LOCK_FOLDER, BY_LOCK_RENAMED, BY_RECORD_LOCK, WAYS };
static int ways = WAYS;
static int way(int n) { return mix(seed * 13 + 5, n) % ways; }
static const char *mark(int n, int beside) { static __thread char names[2][100]; snprintf(names[beside], 100, beside ? "m/a/turn.%d" : "turn.%d", n); return whole(names[beside]); }
static void number(int n) { char b[9]; sprintf(b, "%08d", n); int fd = open(whole("turn"), O_CREAT | O_WRONLY, 0644); if (fd < 0 || pwrite(fd, b, 8, 0) != 8) put("no number\n"); if (fd >= 0) close(fd); }
static int read_number(int fd) { char b[9] = "0"; if (fd < 0 || pread(fd, b, 8, 0) != 8) return 0; return atoi(b); }
static int numbered(void) { int fd = open(whole("turn"), O_RDONLY), n = read_number(fd); if (fd >= 0) close(fd); return n; }
static int locks = -1;
static int take(int by) {
  if (by == BY_LOCK_FILE) { int fd = open(whole("turn.lock"), O_CREAT | O_EXCL | O_WRONLY, 0644); if (fd >= 0) close(fd); return fd >= 0; }
  if (by == BY_LOCK_FOLDER) return !mkdir(whole("turn.dir"), 0755);
  if (by == BY_LOCK_RENAMED) { char held[20]; sprintf(held, "turn.held%d", me); return !rename(whole("turn.free"), whole(held)); }
  struct flock l = {.l_type = F_WRLCK, .l_whence = SEEK_SET}; return !fcntl(locks, F_SETLK, &l);
}
static void give(int by) {
  int r; char held[20]; sprintf(held, "turn.held%d", me); struct flock l = {.l_type = F_UNLCK, .l_whence = SEEK_SET};
  if (by == BY_LOCK_FILE) r = unlink(whole("turn.lock")); else if (by == BY_LOCK_FOLDER) r = rmdir(whole("turn.dir")); else if (by == BY_LOCK_RENAMED) r = rename(whole(held), whole("turn.free")); else r = fcntl(locks, F_SETLK, &l);
  if (r) put("a lock is gone: %d\n", errno);
}
static void handed(int n) {
  if (files < 0) { if (write(out, "x", 1) != 1) put("nobody reads\n"); return; }
  int by = way(n), beside = mix(seed, n * 3 + 1) % 2;
  if (by >= BY_LOCK_FILE) { while (!take(by)) {} number(n); give(by); return; }
  if (by >= BY_CONTENT) { number(n); return; }
  // Beside the names that are looked at, where nobody has shut that folder.
  for (int at = beside; at >= 0; at--) { char to[5000]; snprintf(to, sizeof to, "%s", mark(n, at)); int r = by == BY_OPEN ? mkdir(to, 0755) : by == BY_LINK ? symlink("own", to) : -2; if (r == -2) { number(n); r = by == BY_ACCESS ? link(whole("turn"), to) : open(to, O_CREAT | O_EXCL | O_WRONLY, 0644); if (r > 0) close(r); } if (r >= 0) return; }
  put("nowhere to say it: %d\n", errno);
}
static int awaited(int n) {
  if (files < 0) { char b; return read(in, &b, 1) == 1; }
  int by = way(n), same = by == BY_THE_SAME_FILE ? open(whole("turn"), O_CREAT | O_RDONLY, 0644) : -1; struct stat st; char to[20]; struct timespec from, now; clock_gettime(CLOCK_MONOTONIC, &from);
  // Now and then the lock is free, and the turn given, the first time this one asks, which makes no call before.
  if (mix(seed, n * 5 + 2) % 2) do clock_gettime(CLOCK_MONOTONIC, &now); while ((now.tv_sec - from.tv_sec) * 1000 + (now.tv_nsec - from.tv_nsec) / 1000000 < 120);
  for (;;) {
    clock_gettime(CLOCK_MONOTONIC, &now); if (now.tv_sec - from.tv_sec > 40) return 0;
    if (by >= BY_LOCK_FILE) { if (!take(by)) continue; int is = numbered() == n; give(by); if (is) return 1; continue; }
    if (by == BY_CONTENT) { if (numbered() == n) return 1; continue; }
    if (by == BY_THE_SAME_FILE) { if (read_number(same) == n) { close(same); return 1; } continue; }
    for (int at = 0; at < 2; at++) {
      const char *name = mark(n, at);
      if (by == BY_STAT && !lstat(name, &st)) return 1;
      if (by == BY_OPEN) { int fd = open(name, O_RDONLY); if (fd >= 0) { close(fd); return 1; } }
      if (by == BY_ACCESS && !access(name, F_OK)) return 1;
      if (by == BY_TAKING && !unlink(name)) return 1;
      if (by == BY_LINK && readlink(name, to, sizeof to) == 3) return 1;
      if (by == BY_LISTING) { char is[20]; sprintf(is, "turn.%d", n); DIR *d = opendir(whole(at ? "m/a" : ".")); struct dirent *e; int found = 0; while (d && (e = readdir(d))) found |= !strcmp(e->d_name, is); if (d) closedir(d); if (found) return 1; }
    }
  }
}
static uint32_t whose(int n) { return mix(seed * 7 + 1, n) >> 5; }
static void *thread(void *arg) {
  int t = (int)(intptr_t)arg;
  pthread_mutex_lock(&lock);
  for (;;) {
    while (turn < turns && !((int)(whose(turn) % 5 == 0) == me && (int)(whose(turn) / 5 % 4) == t)) {
      // The first thread of the process waits for the other process where the turn is its.
      if ((int)(whose(turn) % 5 == 0) != me && t == 0) { int next = turn; while (next < turns && (int)(whose(next) % 5 == 0) != me) next++; if (next < turns || me == 0) { pthread_mutex_unlock(&lock); if (!awaited(next)) { put("the other is gone\n"); next = turns; } pthread_mutex_lock(&lock); } turn = next; pthread_cond_broadcast(&moved); }
      else pthread_cond_wait(&moved, &lock);
    }
    if (turn >= turns) break;
    uint32_t s = mix(seed, turn); int n = 5 + rnd(&s) % 40; const char *folder = FOLDERS[rnd(&s) % COUNT(FOLDERS)];
    for (int i = 0; i < n; i++) if (rnd(&s) % 20 == 0) change(t, &s, i); else look(t, &s, i, folder);
    turn++;
    if (turn < turns ? (int)(whose(turn) % 5 == 0) != me : me == 1) handed(turn);
    pthread_cond_broadcast(&moved);
  }
  pthread_mutex_unlock(&lock);
  return 0;
}
int main(int argc, char **argv) {
  seed = atoi(argv[1]); turns = atoi(argv[2]); pid_t child = 0; umask(022);
  // The folder that holds `m`, where that is not the working folder it is started in.
  if (getenv("AT") && chdir(getenv("AT"))) return 2;
  if (!getcwd(root, sizeof root)) return 2;
  if (!strcmp(root, "/")) *root = 0;
  if (argc == 4 && sscanf(argv[3], "files:%d:%d", &files, &ways) >= 1) {
    me = files; locks = open(whole("turn.record"), O_CREAT | O_RDWR, 0644); if (locks < 0) return 5;
    if (!me) { int fd = open(whole("turn.free"), O_CREAT | O_WRONLY, 0644); if (fd < 0) return 5; close(fd); }
  } else if (argc == 3) {
    int to[2], from[2]; if (pipe(to) || pipe(from)) return 2;
    char a[16], b[16]; sprintf(a, "%d", to[0]); sprintf(b, "%d", from[1]); fcntl(to[1], F_SETFD, FD_CLOEXEC); fcntl(from[0], F_SETFD, FD_CLOEXEC);
    char *args[] = {argv[0], argv[1], argv[2], a, b, 0}; int e = posix_spawn(&child, "/proc/self/exe", 0, 0, args, environ); if (e) { fprintf(stderr, "spawn: %s\n", strerror(e)); return 2; }
    close(to[0]); close(from[1]); in = from[0]; out = to[1];
  } else { me = 1; in = atoi(argv[3]); out = atoi(argv[4]); }
  pthread_t th[4]; for (int i = 0; i < 4; i++) pthread_create(&th[i], 0, thread, (void *)(intptr_t)i);
  for (int i = 0; i < 4; i++) pthread_join(th[i], 0);
  if (child) { int st; waitpid(child, &st, 0); if (st) { printf("child %x\n", st); return 4; } }
  char file[8] = "log.0"; file[4] += me; int l = open(file, O_CREAT | O_WRONLY | O_TRUNC, 0644); if (write(l, logs, used) != (long)used) return 3; close(l);
  return 0;
}
