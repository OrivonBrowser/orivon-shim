// RLIMIT_AS as a program finds it, lowers it, hands it to a child and lifts it (linux-address-limit.test.ts).
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/sysinfo.h>
#include <sys/wait.h>

extern char **environ;

static void tell(const char *when) {
  struct rlimit limit;
  if (getrlimit(RLIMIT_AS, &limit)) { perror("getrlimit"); return; }
  if (limit.rlim_cur == RLIM_INFINITY) printf("%s: unlimited\n", when);
  else printf("%s: %llu MiB\n", when, (unsigned long long)limit.rlim_cur >> 20);
  fflush(stdout);
}

int main(int argc, char **argv) {
  if (argc > 1) { tell("child"); return 0; }
  struct sysinfo about;
  sysinfo(&about);
  printf("computer: %llu MiB\n", (unsigned long long)about.totalram * about.mem_unit >> 20);
  tell("start");
  struct rlimit limit = {1ull << 30, RLIM_INFINITY};
  if (setrlimit(RLIMIT_AS, &limit)) perror("lower");
  char *args[] = {argv[0], "child", NULL};
  pid_t child;
  int status = posix_spawn(&child, "/proc/self/exe", NULL, NULL, args, environ);
  if (status) printf("spawn: %s\n", strerror(status));
  else waitpid(child, &status, 0);
  limit.rlim_cur = RLIM_INFINITY;
  if (setrlimit(RLIMIT_AS, &limit)) perror("lift");
  tell("lifted");
  return 0;
}
