// builds: asyncify
// What the everyday tools do with a file's type, a link's own descriptor and their first chdir.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

int main(void) {
  struct stat st;
  char to[16];
  mkdir("/tmp/tools", 0755);
  mkdir("/tmp/tools/sub", 0755);
  if (chdir("/tmp/tools")) return 1;
  close(open("f", O_CREAT | O_WRONLY, 0644));
  symlink("f", "l");
  mkfifo("p", 0644);
  stat("f", &st);
  printf("IFTODT: %d\n", IFTODT(st.st_mode) == DT_REG);
  DIR *dir = opendir(".");
  for (struct dirent *e; (e = readdir(dir));)
    if (e->d_name[0] == 'p') printf("fifo's d_type: %d\n", e->d_type == DT_FIFO);
  closedir(dir);
  ssize_t n = readlinkat(open("l", O_PATH | O_NOFOLLOW), "", to, sizeof to - 1);
  printf("the link's own: %.*s\n", (int)(n < 0 ? 0 : n), to);
  n = readlinkat(open("f", O_PATH | O_NOFOLLOW), "", to, sizeof to);
  printf("a file's own: %d %d\n", (int)n, errno == ENOENT);
  int r = link("f/", "x");
  printf("link of file/: %d %d\n", r, errno == ENOTDIR);
  r = symlink("f", "s/");
  printf("symlink to name/: %d %d\n", r, errno == ENOENT);
  n = readlink("f/", to, sizeof to);
  printf("readlink file/: %d %d\n", (int)n, errno == ENOTDIR);
  r = rmdir("./");
  printf("rmdir ./: %d %d\n", r, errno == EINVAL);
  struct timespec old[2] = {{-1, 500000000}, {-1, 500000000}};
  utimensat(AT_FDCWD, "f", old, 0);
  stat("f", &st);
  printf("before 1970: %lld %ld\n", (long long)st.st_mtim.tv_sec, (long)st.st_mtim.tv_nsec);
  r = chdir("sub");
  printf("chdir by name: %d\n", r);
  return 0;
}
