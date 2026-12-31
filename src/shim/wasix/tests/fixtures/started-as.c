// The file a program was started from, as it and the programs it starts see it: /proc/self/exe is the path the page names it by.
#include <fcntl.h>
#include <libgen.h>
#include <limits.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char** environ;

static void look(const char* who) {
  char exe[PATH_MAX] = "", other[PATH_MAX] = "", real[PATH_MAX] = "", by_pid[64], name[32] = "", head[4] = "";
  ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
  printf("%s exe: %s (%d)\n", who, exe, n == (ssize_t)strlen(exe));
  snprintf(by_pid, sizeof(by_pid), "/proc/%d/exe", getpid());
  if (readlink(by_pid, other, sizeof(other) - 1) < 0) perror("readlink by pid");
  printf("%s by pid: %s\n", who, strcmp(exe, other) == 0 ? "the same" : other);
  printf("%s realpath: %s\n", who, realpath("/proc/self/exe", real) == NULL ? "none" : strcmp(exe, real) == 0 ? "the same" : real);
  struct stat by_link = {0}, by_name = {0};
  int a = stat("/proc/self/exe", &by_link), b = stat(exe, &by_name);
  printf("%s stat: %d %d %s %s\n", who, a, b, by_link.st_ino == by_name.st_ino && by_link.st_dev == by_name.st_dev ? "one file" : "two files",
         by_link.st_size == by_name.st_size && by_name.st_size > 1000 ? "one size" : "two sizes");
  printf("%s may run: %s\n", who, access(exe, X_OK) == 0 ? "yes" : "no");
  int fd = open(exe, O_RDONLY);
  printf("%s reads: %s\n", who, fd >= 0 && read(fd, head, 4) == 4 && memcmp(head, "\0asm", 4) == 0 ? "a program" : "no program");
  close(fd);
  char beside[PATH_MAX + 16];
  snprintf(beside, sizeof(beside), "%s/beside", dirname(other));
  printf("%s beside it: %s\n", who, access(beside, F_OK) == 0 ? "its data" : "nothing");
  prctl(PR_GET_NAME, name);
  printf("%s name: %s\n", who, name);
}

int main(int argc, char** argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (argc == 1) {
    look("first");
    char* args[] = {argv[0], "child", NULL};
    pid_t pid;
    int status = 0, failed = posix_spawn(&pid, argv[0], NULL, NULL, args, environ);
    if (failed != 0) printf("spawn: %s\n", strerror(failed));
    else waitpid(pid, &status, 0);
    args[1] = "again";
    execv("/proc/self/exe", args);
    perror("execv");
    return 1;
  }
  look(argv[1]);
  return 0;
}
