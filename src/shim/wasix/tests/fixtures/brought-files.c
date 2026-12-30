// builds: exceptions
// A program that comes with files of its own: `brought-files <what> [args]`.
//   args       its arguments, the variable FROM and the folder it is in
//   see F...   of each path: what it is, its size and mode, its first bytes, and whether it can be written, removed or run
//   list D     the names in a folder, sorted
//   walk D     how many files and bytes are below a folder
//   again P    starts the program at the path P, with what follows, and says how it ended
//   ipc        Node's channel at NODE_CHANNEL_FD: says hello, and sends back each line it hears
// Started with a path first (as a script's interpreter), it does `args`.

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static long files, bytes;

static void walk(const char *dir) {
  DIR *d = opendir(dir);
  if (!d) return;
  for (struct dirent *entry; (entry = readdir(d));) {
    if (!strcmp(entry->d_name, ".") || !strcmp(entry->d_name, "..")) continue;
    char path[4096];
    struct stat s;
    snprintf(path, sizeof path, "%s/%s", dir, entry->d_name);
    if (stat(path, &s)) continue;
    if (S_ISDIR(s.st_mode)) walk(path);
    else { files++; bytes += s.st_size; }
  }
  closedir(d);
}

static void see(const char *path) {
  struct stat s;
  if (stat(path, &s)) { printf("%s: %s\n", path, strerror(errno)); return; }
  if (S_ISDIR(s.st_mode)) { printf("%s: folder\n", path); return; }
  char head[17] = { 0 };
  int fd = open(path, O_RDONLY);
  ssize_t got = read(fd, head, 16);
  for (ssize_t i = 0; i < got; i++) if (head[i] < 32 || head[i] > 126) head[i] = '.';
  close(fd);
  printf("%s: %ld bytes, mode %o, '%s', run %d", path, (long)s.st_size, (unsigned)(s.st_mode & 07777), head, access(path, X_OK) == 0);
  fd = open(path, O_WRONLY);
  printf(", write %s", fd < 0 ? "refused" : "allowed");
  if (fd >= 0) close(fd);
  printf(", access %s", access(path, W_OK) ? "refused" : "allowed");
  printf(", remove %s\n", unlink(path) ? "refused" : "allowed");
}

static int byName(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void list(const char *dir) {
  char *names[256];
  int count = 0;
  DIR *d = opendir(dir);
  if (!d) { printf("%s: %s\n", dir, strerror(errno)); return; }
  for (struct dirent *entry; (entry = readdir(d));) if (entry->d_name[0] != '.' && count < 256) names[count++] = strdup(entry->d_name);
  closedir(d);
  qsort(names, count, sizeof *names, byName);
  printf("%s:", dir);
  for (int i = 0; i < count; i++) printf(" %s", names[i]);
  puts("");
}

static int again(char **argv) {
  pid_t pid;
  int status = 0;
  int error = posix_spawn(&pid, argv[0], 0, 0, argv, environ);
  if (error) { printf("again: %s\n", strerror(error)); return 1; }
  waitpid(pid, &status, 0);
  printf("again: ended with %d\n", WEXITSTATUS(status));
  return 0;
}

static int ipc(void) {
  const char *at = getenv("NODE_CHANNEL_FD");
  if (!at) { puts("no channel"); return 1; }
  int fd = atoi(at);
  const char hello[] = "{\"hello\":\"from the program\"}\n";
  if (write(fd, hello, sizeof hello - 1) < 0) return 2;
  char line[4096];
  for (ssize_t got; (got = read(fd, line, sizeof line)) > 0;) if (write(fd, line, got) < 0) return 3;
  return 4;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "args";
  if (!strcmp(what, "see")) for (int i = 2; i < argc; i++) see(argv[i]);
  else if (!strcmp(what, "list")) for (int i = 2; i < argc; i++) list(argv[i]);
  else if (!strcmp(what, "walk")) { walk(argv[2]); printf("%ld files, %ld bytes\n", files, bytes); }
  else if (!strcmp(what, "again")) { fflush(stdout); return again(argv + 2); }
  else if (!strcmp(what, "ipc")) return ipc();
  else {
    char self[4096] = { 0 }, cwd[4096] = { 0 };
    if (readlink("/proc/self/exe", self, sizeof self - 1) < 0) strcpy(self, strerror(errno));
    printf("%s", self);
    for (int i = 0; i < argc; i++) printf(" [%s]", argv[i]);
    printf(" from %s in %s\n", getenv("FROM") ? getenv("FROM") : "nobody", getcwd(cwd, sizeof cwd - 1));
    return 7;
  }
  return 0;
}
