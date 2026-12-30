// What making and removing a name in /proc and in a /sys mounted read-only answers. Printed on Linux with /sys mounted so: unshare -m, mount -o remount,bind,ro /sys, an ordinary user.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
#define SAY(what) do { errno = 0; long r = (what); printf("%s: %ld %s\n", #what, r, r < 0 ? strerror(errno) : "ok"); } while (0)
int main(void) {
  SAY(mkdir("/sys/new", 0755));
  SAY(mkdir("/sys/new/inner", 0755));
  SAY(mkdir("/sys/kernel", 0755));
  SAY(symlink("x", "/sys/new"));
  SAY(open("/sys/new", O_CREAT | O_WRONLY, 0644));
  SAY(open("/sys/new/inner", O_CREAT | O_WRONLY, 0644));
  SAY(rmdir("/sys/kernel"));
  SAY(mkdir("/proc/new", 0755));
  SAY(mkdir("/proc/new/inner", 0755));
  SAY(mkdir("/proc/self", 0755));
  SAY(symlink("x", "/proc/new"));
  SAY(open("/proc/new", O_CREAT | O_WRONLY, 0644));
  return 0;
}
