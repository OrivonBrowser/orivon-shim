// A program a page serves and runs with `spawn`'s `inPage`: started as `tool <file> <args...>`, it uses what such a program
// has, a stream to the page at descriptor 3, its standard files, the file it is to run and its folder. It can be started
// before its command line is known (../../../worker/wasix-held.ts): `tool --wait <order> <file> <bytes>`.

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int writeAll(int fd, const char *bytes, size_t length) {
  for (size_t at = 0; at < length;) {
    ssize_t put = write(fd, bytes + at, length - at);
    if (put < 0) return -1;
    at += put;
  }
  return 0;
}

static long copy(int from, int to) {
  static char bytes[1 << 16];
  long total = 0;
  for (;;) {
    ssize_t got = read(from, bytes, sizeof bytes);
    if (got <= 0) return got < 0 ? -1 : total;
    if (writeAll(to, bytes, got) != 0) return -1;
    total += got;
  }
}

/* `count` bytes, each the low byte of its place. */
static void counted(int fd, long count) {
  static char bytes[1 << 16];
  for (long at = 0; at < count; at += sizeof bytes) {
    size_t size = count - at < (long)sizeof bytes ? (size_t)(count - at) : sizeof bytes;
    for (size_t i = 0; i < size; i++) bytes[i] = (char)(at + (long)i);
    if (writeAll(fd, bytes, size) != 0) return;
  }
}

__asm__(".section .custom_section.orivon.waits,\"\",@\n.ascii \"--wait\"\n.text\n");

/* All of a file that says it holds nothing, as the order does. */
static char *whole(const char *path) {
  static char bytes[2][4096];
  static int used;
  char *into = bytes[used++];
  int fd = open(path, O_RDONLY);
  ssize_t got = 0, length = 0;
  while (fd >= 0 && (got = read(fd, into + length, sizeof bytes[0] - 1 - length)) > 0) length += got;
  if (fd >= 0) close(fd);
  into[length] = 0;
  return fd < 0 || got < 0 ? NULL : into;
}

/* The texts of a JSON list, none of which has an escape. */
static int listed(char *json, char **into, int most) {
  int count = 0;
  for (char *at = strchr(json, '"'); at != NULL && count < most; at = strchr(at, '"')) {
    into[count++] = ++at;
    at = strchr(at, '"');
    *at++ = 0;
  }
  return count;
}

int main(int argc, char **argv) {
  static char *asked[16];
  if (argc == 5 && strcmp(argv[1], "--wait") == 0) {
    const char *ahead = whole(argv[4]);
    printf("ready to run %s: %s\n", argv[3], ahead == NULL ? strerror(errno) : ahead);
    const char *compiled = getenv("PROGRAM_COMPILED");
    if (compiled != NULL) printf("bytecode at %s\n", compiled);
    if (getenv("LEAVES") != NULL) return 9;
    /* A file of the app's, which there is none to answer for yet. */
    struct stat about;
    int looked = getenv("LOOKS") == NULL ? 0 : stat(argv[3], &about);
    if (getenv("LOOKS") != NULL) printf("looked for its file: %s\n", looked < 0 ? strerror(errno) : "there");
    char *order = whole(argv[2]);
    if (order == NULL) return 1;
    argc = listed(order, asked, 16);
    argv = asked;
  }
  const char *what = argc > 2 ? argv[2] : "echo";
  if (strcmp(what, "info") == 0) {
    char folder[512] = "";
    char text[64] = "";
    getcwd(folder, sizeof folder);
    for (int i = 0; i < argc; i++) printf("argv %d %s\n", i, argv[i]);
    printf("cwd %s\n", folder);
    int script = open(argv[1], O_RDONLY);
    ssize_t got = script < 0 ? -1 : read(script, text, sizeof text - 1);
    printf("file %s\n", got < 0 ? strerror(errno) : text);
    printf("file to write %s\n", open(argv[1], O_WRONLY) < 0 ? "refused" : "open");
    printf("file to remove %s\n", unlink(argv[1]) < 0 ? "refused" : "removed");
    int made = open("made.txt", O_WRONLY | O_CREAT, 0600);
    printf("a file in its folder %s\n", made >= 0 && write(made, "kept", 4) == 4 ? "written" : strerror(errno));
    fputs("to stderr\n", stderr);
    return 0;
  }
  if (strcmp(what, "stdin") == 0) {
    copy(0, 1);
    return 3;
  }
  if (strcmp(what, "crash") == 0) {
    writeAll(2, "going down\n", 11);
    abort();
  }
  if (strcmp(what, "last") == 0) {
    counted(3, 300000);
    counted(1, 300000);
    return 5;
  }
  if (strcmp(what, "flood") == 0) {
    signal(SIGPIPE, SIG_IGN);
    counted(1, 4 << 20);
    counted(2, 4 << 20);
    writeAll(3, "through", 7);
    return 0;
  }
  if (strcmp(what, "spin") == 0) {
    writeAll(3, "spinning", 8);
    for (volatile long i = 0;; i++) {}
  }
  if (strcmp(what, "wait") == 0) {
    writeAll(3, "waiting", 7);
    for (;;) sleep(1);
  }
  /* What comes on descriptor 3 goes back, and the program leaves when the page closes its end. */
  return copy(3, 3) < 0 ? 1 : 0;
}
