// builds: exceptions
// What a program stores in a shared mapping of a file reaches the file: each read sees it, and so does whoever reads the
// file once the program is over, however it ended. The program starts itself for each case and reads what is left.
// `file` is the name of a case; what is printed is what Linux prints.

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/sendfile.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static const char *self;
#define PAGE 65536
#define PAGES 4
static const char *file = "/tmp/mapped-files-data";

static int fd;
static char *map(int pages, off_t from, int flags) {
  char *m = mmap(0, pages * PAGE, PROT_READ | PROT_WRITE, flags, fd, from * PAGE);
  if (m == MAP_FAILED) { perror("mmap"); exit(9); }
  return m;
}

/** Runs this program again for one case, and answers its status as wait gives it. */
static int again(const char *what) {
  char *argv[] = { (char *)self, (char *)what, 0 };
  pid_t child;
  int status, error = posix_spawn(&child, self, 0, 0, argv, environ);
  if (error) { printf("spawn: %s\n", strerror(error)); exit(8); }
  waitpid(child, &status, 0);
  return status;
}

/** The first bytes of each page, as far as they are text, and the size. */
static void left(const char *what) {
  int f = open(file, O_RDONLY);
  struct stat st;
  fstat(f, &st);
  printf("%s:", what);
  for (int page = 0; page < PAGES; page++) {
    char text[24] = "";
    pread(f, text, sizeof text - 1, page * PAGE);
    printf(" [%s]", text);
  }
  char last[8] = "";
  pread(f, last, 4, PAGES * PAGE - 4);
  printf(" .. [%s], %lld bytes\n", last, (long long)st.st_size);
  close(f);
}

static void *ends(void *arg) { strcpy((char *)arg + PAGE, "by a thread"); _exit(4); }

/** Memory given back and taken again, full of what no file may get. */
static void reuse(void) {
  for (int i = 0; i < 128; i++) {
    size_t length = PAGE * (1 + i / 2 % 4);
    memset(i % 2 ? malloc(length) : mmap(0, length, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), 'X', length);
  }
}

static int one(const char *what) {
  fd = open(file, O_RDWR);
  #define CASE(name) if (!strcmp(what, name))
  CASE("partner") {
    char *m = map(PAGES, 0, MAP_SHARED), b[16] = "", *argv[] = { "partner", 0 };
    for (int turn = 0; turn < 3; turn++) {
      pid_t child;
      sprintf(m, "turn %d", turn);
      if (posix_spawn(&child, "/partner.wasm", 0, 0, argv, environ)) return 1;
      waitpid(child, 0, 0);
      pread(fd, b, 15, 100);
      printf("and leaves %s\n", b);
      fflush(stdout);
    }
    _exit(0);
  }
  CASE("reader") { char b[16] = ""; pread(fd, b, 15, 0); printf("another program reads: %s\n", b); fflush(stdout); return 0; }
  CASE("writer") { pwrite(fd, "theirs", 6, 100); return 0; }
  char *m = map(PAGES, 0, MAP_SHARED);
  strcpy(m, "stored");
  CASE("exit") { memcpy(m + PAGES * PAGE - 4, "end", 3); exit(3); }
  CASE("return") return 5;
  CASE("_exit") _exit(6);
  CASE("closed") { close(fd); strcpy(m + PAGE, "after close"); _exit(0); }
  CASE("killed") { raise(SIGKILL); }
  CASE("aborted") { abort(); }
  CASE("terminated") { kill(getpid(), SIGTERM); pause(); }
  CASE("thread") { pthread_t t; pthread_create(&t, 0, ends, m); for (volatile int i = 0;; i++) usleep(1000); }
  CASE("exec") { char *argv[] = { (char *)self, "nothing", 0 }; execv(self, argv); }
  CASE("synced") { msync(m, PAGES * PAGE, MS_SYNC); strcpy(m, "after msync"); _exit(0); }
  CASE("synced in part") { msync(m + PAGE, PAGE, MS_SYNC); strcpy(m, "after part"); strcpy(m + 3 * PAGE, "third"); _exit(0); }
  CASE("unmapped in part") { strcpy(m + 2 * PAGE, "second"); munmap(m + PAGE, PAGE); reuse(); strcpy(m, "after munmap"); _exit(0); }
  CASE("unmapped") { munmap(m, PAGES * PAGE); reuse(); _exit(0); }
  CASE("unmapped, one of two") { char *n = map(1, 1, MAP_SHARED); strcpy(n, "window"); munmap(m, PAGES * PAGE); reuse(); munmap(n, PAGE); _exit(0); }
  CASE("grown") { munmap(m + 2 * PAGE, 2 * PAGE); char *n = mremap(m, 2 * PAGE, PAGES * PAGE, MREMAP_MAYMOVE); reuse(); if (n == MAP_FAILED) perror("mremap"); _exit(0); }
  CASE("shrunk") { ftruncate(fd, 10); m[20] = 'x'; strcpy(m, "short"); _exit(0); }
  // Each of these gives pages back in its own way, and uses them for something else before it ends.
  CASE("synced, the rest unmapped") { msync(m, PAGE, MS_SYNC); munmap(m + PAGE, 3 * PAGE); reuse(); _exit(0); }
  CASE("unmapped, the rest synced") { munmap(m, PAGE); msync(m + PAGE, 3 * PAGE, MS_SYNC); reuse(); _exit(0); }
  CASE("moved") {
    char *to = mmap(0, PAGES * PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (mremap(m, PAGES * PAGE, PAGES * PAGE, MREMAP_MAYMOVE | MREMAP_FIXED, to) != to) perror("mremap");
    reuse();
    _exit(0);
  }
  CASE("unmapped past a limit") {
    struct rlimit least = { PAGE, PAGE };
    signal(SIGXFSZ, SIG_IGN);
    setrlimit(RLIMIT_FSIZE, &least);
    munmap(m + 2 * PAGE, PAGE);
    reuse();
    _exit(0);
  }
  CASE("mapped over") { mmap(m, 2 * PAGE, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0); memset(m, 'X', 2 * PAGE); _exit(0); }
  CASE("unmapped by a vfork child") {
    pid_t child = vfork();
    if (child == 0) { munmap(m + PAGE, PAGE); _exit(0); }
    waitpid(child, 0, 0);
    reuse();
    _exit(0);
  }
  // What changes the file after a store, and is not to be undone by it.
  CASE("cut and longer") { strcpy(m + 2 * PAGE, "cut off"); ftruncate(fd, PAGE); ftruncate(fd, PAGES * PAGE); _exit(0); }
  CASE("emptied and longer") { strcpy(m + 2 * PAGE, "cut off"); close(open(file, O_WRONLY | O_CREAT | O_TRUNC, 0644)); ftruncate(fd, PAGES * PAGE); _exit(0); }
  CASE("written over") { strcpy(m + 98, "mine and more"); again("writer"); char b[16] = ""; pread(fd, b, 13, 98); printf("both programs' bytes: %s\n", b); fflush(stdout); _exit(0); }
  CASE("private") { munmap(m, PAGES * PAGE); char *p = map(1, 0, MAP_PRIVATE); strcpy(p, "private"); _exit(0); }
  CASE("beside another") { again("writer"); strcpy(m, "mine"); _exit(0); }
  CASE("read") {
    char b[16] = "";
    pread(fd, b, 15, 0);
    printf("pread: %s\n", b);
    strcpy(m, "again");
    memset(b, 0, sizeof b);
    read(fd, b, 15);
    printf("read: %s\n", b);
    strcpy(m, "other");
    int other = open(file, O_RDONLY);
    memset(b, 0, sizeof b);
    read(other, b, 15);
    printf("another descriptor: %s\n", b);
    strcpy(m, "copied");
    int copy = open("/tmp/mapped-files-copy", O_RDWR | O_CREAT | O_TRUNC, 0644);
    off_t from = 0;
    sendfile(copy, other, &from, 15);
    memset(b, 0, sizeof b);
    pread(copy, b, 15, 0);
    printf("sendfile: %s\n", b);
    strcpy(m, "for others");
    fflush(stdout);
    again("reader");
    pwrite(fd, "WRITTEN", 7, 0);
    printf("in memory after pwrite: %s\n", m);
    memset(b, 0, sizeof b);
    pread(fd, b, 15, 0);
    printf("and in the file: %s\n", b);
    fflush(stdout);
    _exit(0);
  }
  return 0;
}

int main(int argc, char **argv) {
#ifdef __wasm__
  self = "/program.wasm";
#else
  self = argv[0];
#endif
  if (argc > 1 && !strcmp(argv[1], "nothing")) return 7;
  if (argc > 1) {
    if (!strcmp(argv[1], "partner")) ftruncate(open(file, O_RDWR | O_CREAT | O_TRUNC, 0644), PAGES * PAGE);
    return one(argv[1]);
  }
  static const char *cases[] = { "read", "exit", "return", "_exit", "closed", "killed", "aborted", "terminated", "thread", "exec", "synced", "synced in part",
    "unmapped in part", "unmapped", "unmapped, one of two", "grown", "shrunk",
    "synced, the rest unmapped", "unmapped, the rest synced", "moved", "unmapped past a limit", "mapped over", "unmapped by a vfork child", "cut and longer", "emptied and longer", "written over",
    "private", "beside another" };
  for (unsigned i = 0; i < sizeof cases / sizeof *cases; i++) {
    unlink(file);
    int f = open(file, O_RDWR | O_CREAT, 0644);
    ftruncate(f, PAGES * PAGE);
    pwrite(f, "first", 5, PAGE);
    close(f);
    int status = again(cases[i]);
    printf("%s %d, ", WIFSIGNALED(status) ? "signal" : "status", WIFSIGNALED(status) ? WTERMSIG(status) : WEXITSTATUS(status));
    left(cases[i]);
    fflush(stdout);
  }
  int f = open(file, O_RDONLY);
  char b[8] = "";
  pread(f, b, 6, 100);
  printf("the other program's bytes: %s\n", b);
  return 0;
}
