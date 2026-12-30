// What /proc says of a program's arguments and environment is what its memory holds now: one overwritten there is gone from /proc, as on Linux.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
extern char** environ;
static void show(const char* path) {
  char text[4096];
  FILE* f = fopen(path, "r");
  size_t n = fread(text, 1, sizeof(text), f);
  fclose(f);
  printf("%s:", path);
  for (size_t i = 0; i < n; i++) putchar(text[i] ? text[i] : '|');
  putchar('\n');
}
int main(int argc, char** argv) {
  if (argc == 1) {
    char* args[] = {"named", "first", "second", NULL};
    char* env[] = {"SECRET=hidden", "SHOWN=1", NULL};
    execve("/proc/self/exe", args, env);
    perror("execve");
    return 1;
  }
  char line[2048];
  FILE* f = fopen("/proc/self/stat", "r");
  fgets(line, sizeof(line), f);
  fclose(f);
  unsigned long at[4] = {0};
  int fields = 2, signal = 0;
  for (char* p = strtok(strrchr(line, ')') + 1, " \n"); p; p = strtok(NULL, " \n")) {
    fields++;
    if (fields == 38) signal = atoi(p);
    if (fields >= 48 && fields <= 51) at[fields - 48] = strtoul(p, NULL, 10);
  }
  printf("fields: %d, exit signal %d\n", fields, signal);
  printf("arguments: %d, environment: %d\n", at[0] == (unsigned long) argv[0] && at[1] == at[0] + 19, at[2] == (unsigned long) environ[0] && at[3] == at[2] + 22);
  show("/proc/self/cmdline");
  show("/proc/self/environ");
  unsetenv("SECRET");
  show("/proc/self/environ");
  memset((char*) at[2], 0, strlen("SECRET=hidden"));
  memcpy(argv[1], "other", 5);
  show("/proc/self/environ");
  show("/proc/self/cmdline");
  return 0;
}
