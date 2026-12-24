// builds: asyncify
// The ids, groups and mask a program starts with, and what a child of it has (linux-identity.test.ts).
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

// getsid and getpgid, asked of the host by number.
__attribute__((import_module("orivon_32v1"), import_name("syscall")))
long long host(int number, long long a, long long b, long long c, long long d, long long e, long long f);
#define ASK(number, a) ((int) host(number, a, 0, 0, 0, 0, 0))

int main(void) {
  uid_t r, e, s;
  gid_t gr, ge, gs, groups[4];
  printf("ids: %d %d %d %d\n", (int) getuid(), (int) geteuid(), (int) getgid(), (int) getegid());
  getresuid(&r, &e, &s);
  getresgid(&gr, &ge, &gs);
  printf("saved: %d %d\n", (int) s, (int) gs);
  printf("groups: %d %d\n", getgroups(0, NULL), getgroups(4, groups));
  errno = 0;
  int answer = getgroups(-1, groups);
  printf("groups of -1: %d %d\n", answer, errno == EINVAL);
  mode_t first = umask(07027);
  printf("umask: %03o then %03o\n", (unsigned) first, (unsigned) umask(027));
  int pid = getpid();
  printf("leads its session and group: %d %d %d %d\n", ASK(156, 0) == pid, ASK(155, 0) == pid, ASK(156, pid) == pid, ASK(155, pid) == pid);
  printf("of no process: %d %d\n", ASK(156, 999999) == -ESRCH, ASK(155, 999999) == -ESRCH);
  fflush(stdout);
  if (fork() == 0) {
    printf("child: umask %03o, session and group %d %d, user %d\n", (unsigned) umask(0), ASK(156, 0) == pid, ASK(155, 0) == pid, (int) getuid());
    exit(0);
  }
  wait(NULL);
  printf("parent's mask kept: %03o\n", (unsigned) umask(022));
  return 0;
}
