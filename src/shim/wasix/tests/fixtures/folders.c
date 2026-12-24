// builds: exceptions published
// The number a program's first file gets, with each library, and each started by the other: the paths it is given name the
// next programs, `exec` or `spawn` says how the first of them is started.

#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  struct stat st;
  int paths = stat("/file", &st) | stat("file", &st);
  // Left open, so that the next program has it.
  printf("opens at %d, paths %d\n", open("file", O_RDONLY), paths);
  if (argc < 3) return 0;
  char *next[10] = {argv[2], argv[1]};
  for (int i = 3; i < argc && i < 10; i++) next[i - 1] = argv[i];
  if (strcmp(argv[1], "exec") == 0) execv(argv[2], next);
  pid_t pid;
  if (posix_spawn(&pid, argv[2], 0, 0, next, environ) != 0) return 1;
  int status;
  waitpid(pid, &status, 0);
  return 0;
}
