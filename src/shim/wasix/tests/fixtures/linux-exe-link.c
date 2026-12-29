// A program started through a symbolic link: /proc/self/exe names the file, and the process goes by the link's name, as on Linux.
#include <stdio.h>
#include <sys/prctl.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
int main(int argc, char** argv) {
  char exe[1024] = "";
  if (readlink("/proc/self/exe", exe, sizeof(exe) - 1) < 0) perror("readlink");
  if (argc > 1) {
    char name[32] = "";
    prctl(PR_GET_NAME, name);
    printf("exe: %s\n", strstr(exe, "other-name") ? "link" : "file");
    printf("name: %s\n", strstr(name, "other-name") ? "link" : "file");
    return 0;
  }
  char link[1100];
  snprintf(link, sizeof(link), "%.*sother-name", (int) (strrchr(exe, '/') + 1 - exe), exe);
  unlink(link);
  if (symlink(exe, link)) perror("symlink");
  pid_t pid = vfork();
  if (pid == 0) {
    char* args[] = {link, "x", NULL};
    execve(link, args, environ);
    perror("execve");
    _exit(127);
  }
  waitpid(pid, 0, 0);
  unlink(link);
  return 0;
}
