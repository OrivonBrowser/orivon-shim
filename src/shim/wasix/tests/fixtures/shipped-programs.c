// builds: exceptions
// A program that starts others a package brought beside it: `shipped-programs <file>...` says of each its mode, whether
// it may be run, and what came of starting it. With the word `child` first, or as a script's interpreter, it is one of them.

#include <errno.h>
#include <libgen.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "child")) {
    printf("started with %d:", argc);
    for (int i = 1; i < argc; i++) printf(" %s", basename(argv[i]));
    puts("");
    return 3;
  }
  for (int i = 1; i < argc; i++) {
    struct stat st;
    int found = stat(argv[i], &st);
    printf("%s: stat %d, mode %o, access %d\n", basename(argv[i]), found, (unsigned)st.st_mode, access(argv[i], X_OK));
    fflush(stdout);
    char *args[] = { argv[i], "child", 0 };
    pid_t pid;
    int status = 0, error = posix_spawn(&pid, argv[i], 0, 0, args, environ);
    if (!error) waitpid(pid, &status, 0);
    printf("spawn: %s, status %d\n", error ? strerror(error) : "ok", WEXITSTATUS(status));
  }
  return 0;
}
