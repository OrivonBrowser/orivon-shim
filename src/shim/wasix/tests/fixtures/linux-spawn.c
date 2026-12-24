// builds: asyncify
// The program child_process tests start: the first argument names the case. It does what programs do with the
// descriptors, environment and signals their Node parent gave them.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/file.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/wait.h>

static volatile sig_atomic_t terminated;
static void on_term(int s) { (void)s; terminated = 1; }

static const char *type_of(int fd) {
  struct stat st;
  if (fstat(fd, &st) < 0) return "closed";
  if (S_ISSOCK(st.st_mode)) return "socket";
  if (S_ISFIFO(st.st_mode)) return "fifo";
  if (S_ISREG(st.st_mode)) return "file";
  if (S_ISCHR(st.st_mode)) return "char";
  if (S_ISDIR(st.st_mode)) return "folder";
  return "other";
}

static int read_line(int fd, char *line, int size) {
  int at = 0;
  while (at < size - 1) {
    char c;
    ssize_t n = read(fd, &c, 1);
    if (n <= 0) return at == 0 ? (int)n - 1 : at;
    if (c == '\n') break;
    line[at++] = c;
  }
  line[at] = 0;
  return at;
}

static void all(int fd, const char *text) {
  size_t left = strlen(text);
  while (left > 0) {
    ssize_t n = write(fd, text, left);
    if (n <= 0) { fprintf(stderr, "write %d: %s\n", fd, strerror(errno)); return; }
    text += n; left -= (size_t)n;
  }
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IONBF, 0);
  if (!strcmp(what, "argv0")) { printf("%s\n", argv[0]); return 0; }
  if (!strcmp(what, "types")) {
    for (int fd = 3; fd < 7; fd++) printf("%d:%s ", fd, type_of(fd));
    printf("\n");
    return 0;
  }
  if (!strcmp(what, "duplex")) {
    // Reads a line on 3, answers it upper-cased on 3, and copies 4 to 5 until the end.
    char line[256];
    if (read_line(3, line, sizeof line) < 0) return 2;
    for (char *p = line; *p; p++) if (*p >= 'a' && *p <= 'z') *p -= 32;
    all(3, line); all(3, "\n");
    char block[4096];
    ssize_t n;
    long total = 0;
    while ((n = read(4, block, sizeof block)) > 0) { total += n; if (write(5, block, (size_t)n) != n) return 3; }
    printf("copied=%ld end=%d\n", total, (int)n);
    return 0;
  }
  if (!strcmp(what, "flood")) {
    // More than any window, on 3, while the parent reads.
    char block[8192];
    memset(block, 'x', sizeof block);
    for (int i = 0; i < 128; i++) { if (write(3, block, sizeof block) != (ssize_t)sizeof block) return 3; }
    return 0;
  }
  if (!strcmp(what, "write3")) { all(3, "on three\n"); return 0; }
  if (!strcmp(what, "cat")) {
    char block[4096];
    ssize_t n;
    while ((n = read(0, block, sizeof block)) > 0) if (write(1, block, (size_t)n) != n) return 3;
    return 0;
  }
  if (!strcmp(what, "both")) { all(1, "out\n"); all(2, "err\n"); return 0; }
  if (!strcmp(what, "ipc")) {
    const char *named = getenv("NODE_CHANNEL_FD");
    const char *mode = getenv("NODE_CHANNEL_SERIALIZATION_MODE");
    if (named == NULL) { printf("no channel\n"); return 2; }
    int fd = atoi(named);
    // The parent may close first: the echo is then lost, and the program goes on.
    signal(SIGPIPE, SIG_IGN);
    printf("fd=%d mode=%s type=%s\n", fd, mode ? mode : "-", type_of(fd));
    all(fd, "{\"ready\":true}\n{\"cmd\":\"NODE_X\"}\n");
    char line[512];
    while (read_line(fd, line, sizeof line) >= 0) {
      printf("got=%s\n", line);
      all(fd, "{\"echo\":");
      all(fd, line);
      all(fd, "}\n");
      if (strstr(line, "bye") != NULL) return 7;
    }
    printf("channel closed\n");
    return 0;
  }
  if (!strcmp(what, "group")) {
    signal(SIGTERM, on_term);
    printf("leader=%d session=%d\n", getpgrp() == getpid(), getsid(0) == getpid());
    int ready[2];
    if (pipe(ready) < 0) return 2;
    pid_t child = fork();
    if (child == 0) {
      all(ready[1], "r");
      while (!terminated) usleep(10000);
      all(1, "grandchild terminated\n");
      _exit(0);
    }
    char c;
    if (read(ready[0], &c, 1) != 1) return 2;
    all(1, "ready\n");
    while (!terminated) usleep(10000);
    while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
    all(1, "child terminated\n");
    return 0;
  }
  if (!strcmp(what, "tick")) {
    all(1, "ready\n");
    for (;;) usleep(10000);
  }
  if (!strcmp(what, "who")) { printf("uid=%d gid=%d\n", getuid() != 0, getgid() != 0); return 0; }
  // As a shell the site ships at /bin/sh is run.
  if (!strcmp(what, "-c")) { printf("the site's shell, argv0 %s, line: %s\n", argv[0], argc > 2 ? argv[2] : ""); return 0; }
  // What follows is what a program asks of the computer: each proves an option the host is started with.
  if (!strcmp(what, "watch")) {
    int events = inotify_init();
    if (inotify_add_watch(events, ".", IN_CREATE) < 0) return 2;
    all(1, "ready\n");
    union { struct inotify_event event; char bytes[512]; } got;
    if (read(events, &got, sizeof got) <= 0) return 3;
    printf("created %s\n", got.event.name);
    return 0;
  }
  if (!strcmp(what, "lock")) {
    int fd = open("locked", O_CREAT | O_RDWR, 0644);
    printf("lock=%d\n", flock(fd, LOCK_EX));
    return 0;
  }
  if (!strcmp(what, "connect")) {
    struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(7) };
    inet_pton(AF_INET, "192.0.2.1", &to.sin_addr);
    int got = connect(socket(AF_INET, SOCK_STREAM, 0), (struct sockaddr *)&to, sizeof to);
    printf("connect=%d\n", got);
    return 0;
  }
  if (!strcmp(what, "again")) {
    char *again[] = { "again", "argv0", NULL };
    execv("/bin/spawn.wasm", again);
    printf("exec failed %d\n", errno);
    return 1;
  }
  if (!strcmp(what, "tty")) {
    struct winsize size = { 0 };
    ioctl(0, TIOCGWINSZ, &size);
    printf("tty=%d%d%d size=%dx%d\n", isatty(0), isatty(1), isatty(2), size.ws_col, size.ws_row);
    return 0;
  }
  if (!strcmp(what, "machine")) {
    char host[256] = "";
    gethostname(host, sizeof host);
    struct statvfs space;
    int got = statvfs(".", &space);
    printf("host=%s cpus=%ld space=%d blocks=%llu uid=%d pid=%d\n", host, sysconf(_SC_NPROCESSORS_ONLN), got,
      got == 0 ? (unsigned long long)space.f_blocks * space.f_frsize : 0ULL, getuid(), getpid());
    return 0;
  }
  printf("unknown %s\n", what);
  return 1;
}
