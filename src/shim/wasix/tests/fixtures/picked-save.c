// The ways programs save a file safely, run on a file the person picked: picked-save.test.ts gives it the pick, and on
// Linux it takes any file (cc picked-save.c && ./a.out <file> <way>...). It prints what each step answers, then what is
// left: the same lines on a Linux disk.

#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static char folder[512], file[600], name[256];

static const char *answer(long result) {
  if (result >= 0) return "ok";
  switch (errno) {
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case EEXIST: return "EEXIST";
    case EACCES: return "EACCES";
    case ENOSPC: return "ENOSPC";
    case EIO: return "EIO";
    case EBUSY: return "EBUSY";
    case EXDEV: return "EXDEV";
  }
  static char text[16];
  snprintf(text, sizeof text, "errno %d", errno);
  return text;
}
#define SAY(label, call) do { long r = (long)(call); printf("%s: %s\n", label, answer(r)); } while (0)

static const char *beside(const char *form) {
  static char path[4][900];
  static int next;
  char leaf[300];
  snprintf(leaf, sizeof leaf, form, name);
  char *out = path[next++ % 4];
  snprintf(out, 900, "%s/%s", folder, leaf);
  return out;
}

static int fill(int fd, const char *text) {
  int good = write(fd, text, strlen(text)) == (long)strlen(text) && fsync(fd) == 0;
  return close(fd) == 0 && good ? 0 : -1;
}

static void show(const char *label, const char *path) {
  char text[128] = {0};
  int fd = open(path, O_RDONLY);
  long n = fd < 0 ? -1 : read(fd, text, sizeof text - 1);
  printf("%s: %s\n", label, n < 0 ? answer(-1) : text);
  if (fd >= 0) close(fd);
}

static int by_name(const void *a, const void *b) { return strcmp(*(char *const *)a, *(char *const *)b); }

static void list(void) {
  char *found[32];
  int n = 0;
  DIR *dir = opendir(folder);
  for (struct dirent *each; dir && (each = readdir(dir)) && n < 32;)
    if (strcmp(each->d_name, ".") && strcmp(each->d_name, "..")) found[n++] = strdup(each->d_name);
  if (dir) closedir(dir);
  qsort(found, n, sizeof *found, by_name);
  printf("list:");
  for (int i = 0; i < n; i++) printf(" %s", found[i]);
  printf("\n");
}

// Qt and most editors' own way: a temporary file beside it, synced, renamed over it.
static void save_tmp(const char *text) {
  const char *temp = beside("%s.tmp");
  int fd = open(temp, O_WRONLY | O_CREAT | O_EXCL, 0666);
  SAY("make", fd);
  SAY("write", fill(fd, text));
  show("before", file);
  SAY("rename over", rename(temp, file));
}

// GLib's g_file_set_contents and g_file_replace: a hidden name from mkstemp, the old file's mode, then the folder synced.
static void save_hidden(const char *text) {
  char temp[900];
  snprintf(temp, sizeof temp, "%s/.%s.XXXXXX", folder, name);
  int fd = mkstemp(temp);
  SAY("make", fd);
  struct stat old;
  SAY("stat", stat(file, &old));
  SAY("chmod", fchmod(fd, old.st_mode & 0777));
  SAY("write", fill(fd, text));
  SAY("rename over", rename(temp, file));
  int dir = open(folder, O_RDONLY | O_DIRECTORY);
  SAY("sync folder", fsync(dir));
  close(dir);
}

// vim: the file renamed aside as the backup, a new one written under its name, the backup removed.
static void save_away(const char *text) {
  const char *backup = beside("%s~");
  SAY("rename aside", rename(file, backup));
  SAY("name free", access(file, F_OK));
  show("backup", backup);
  int fd = open(file, O_WRONLY | O_CREAT | O_EXCL, 0666);
  SAY("make", fd);
  SAY("write", fill(fd, text));
  show("backup", backup);
  SAY("remove backup", unlink(backup));
}

// GIMP and g_file_replace with a backup: a second name for the old file, then a temporary renamed over it.
static void save_link(const char *text) {
  const char *backup = beside("%s~"), *temp = beside(".%s.new");
  SAY("link", link(file, backup));
  SAY("link again", link(file, backup));
  int fd = open(temp, O_WRONLY | O_CREAT | O_TRUNC, 0666);
  SAY("write", fill(fd, text));
  SAY("rename over", rename(temp, file));
  show("backup", backup);
  SAY("remove backup", unlink(backup));
}

// The plain way, which still writes the file where it is.
static void save_inplace(const char *text) {
  int fd = open(file, O_WRONLY | O_TRUNC);
  SAY("open", fd);
  SAY("write", fill(fd, text));
}

// What a save that is refused leaves: the old content, and the temporary for the program to remove.
static void save_refused(const char *text) {
  const char *temp = beside("%s.tmp");
  int fd = open(temp, O_WRONLY | O_CREAT | O_TRUNC, 0666);
  SAY("write", fill(fd, text));
  SAY("rename over", rename(temp, file));
  show("still", file);
  SAY("remove", unlink(temp));
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  snprintf(file, sizeof file, "%s", argv[1]);
  snprintf(folder, sizeof folder, "%s", argv[1]);
  char *slash = strrchr(folder, '/');
  if (!slash) return 2;
  *slash = 0;
  snprintf(name, sizeof name, "%s", slash + 1);
  for (int i = 2; i < argc; i++) {
    char text[64];
    snprintf(text, sizeof text, "saved %s", argv[i]);
    printf("== %s\n", argv[i]);
    if (!strcmp(argv[i], "tmp")) save_tmp(text);
    else if (!strcmp(argv[i], "hidden")) save_hidden(text);
    else if (!strcmp(argv[i], "away")) save_away(text);
    else if (!strcmp(argv[i], "link")) save_link(text);
    else if (!strcmp(argv[i], "inplace")) save_inplace(text);
    else if (!strcmp(argv[i], "refused")) save_refused(text);
    else if (!strcmp(argv[i], "leave")) { int fd = open(beside("%s.left"), O_WRONLY | O_CREAT, 0666); SAY("leave", fill(fd, text)); }
    else if (!strcmp(argv[i], "unclosed")) {
      SAY("rename aside", rename(file, beside("%s~")));
      int fd = open(file, O_WRONLY | O_CREAT, 0666);
      SAY("half", write(fd, "half", 4));
      fflush(stdout);
      for (;;) pause();
    }
    show("now", file);
    list();
  }
  return 0;
}
