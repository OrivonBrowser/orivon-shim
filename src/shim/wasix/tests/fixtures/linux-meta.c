// Modes, owners, times, links and attributes, through the C library. `linux-meta <case>` in an empty folder.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

static const char *err(long result) {
  if (result >= 0) return "ok";
  switch (errno) {
    case EACCES: return "EACCES";
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case EEXIST: return "EEXIST";
    default: return "other";
  }
}

static void set(void) {
  int fd = open("kept", O_CREAT | O_WRONLY | O_TRUNC, 0600);
  write(fd, "hi", 2);
  close(fd);
  struct stat st;
  stat("kept", &st);
  printf("made %o mine %d\n", st.st_mode & 07777, st.st_uid == getuid());
  printf("chmod %s\n", err(chmod("kept", 0751)));
  struct timespec times[2] = {{1000, 5}, {2000, 6}};
  printf("times %s\n", err(utimensat(AT_FDCWD, "kept", times, 0)));
  printf("xattr %s\n", err(setxattr("kept", "user.tag", "v", 1, 0)));
  printf("link %s\n", err(link("kept", "second")));
  printf("chown %s %s\n", err(chown("kept", getuid(), -1)), err(chown("kept", getuid() + 1, -1)));
}

static void get(void) {
  struct stat st;
  if (stat("second", &st)) { printf("%s\n", err(-1)); return; }
  printf("mode %o links %d\n", st.st_mode & 07777, (int)st.st_nlink);
  printf("times %lld.%09ld %lld.%09ld\n", (long long)st.st_atim.tv_sec, st.st_atim.tv_nsec, (long long)st.st_mtim.tv_sec, st.st_mtim.tv_nsec);
  char value[8] = "";
  printf("xattr %d %s\n", (int)getxattr("kept", "user.tag", value, sizeof value), value);
}

static void denied(void) {
  close(open("locked", O_CREAT | O_WRONLY, 0644));
  chmod("locked", 0);
  printf("open %s access %s\n", err(open("locked", O_RDONLY)), err(access("locked", R_OK)));
  mkdir("shut", 0755);
  chmod("shut", 0555);
  printf("new name %s\n", err(open("shut/new", O_CREAT | O_WRONLY, 0644)));
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  if (!strcmp(which, "set")) set();
  else if (!strcmp(which, "get")) get();
  else if (!strcmp(which, "denied")) denied();
  return 0;
}
