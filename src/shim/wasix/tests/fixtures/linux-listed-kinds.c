// What a listing says each name is (d_type), without a look at any, as on Linux.
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
static const char* names[] = {"dir", "fifo", "file", "link", "mode", "sock"};
static void list(void) {
  int types[6] = {-1, -1, -1, -1, -1, -1};
  DIR* d = opendir("kinds");
  for (struct dirent* e; (e = readdir(d));)
    for (int i = 0; i < 6; i++) if (!strcmp(e->d_name, names[i])) types[i] = e->d_type;
  closedir(d);
  for (int i = 0; i < 6; i++) printf("%s %s\n", names[i], types[i] == DT_DIR ? "folder" : types[i] == DT_FIFO ? "fifo" : types[i] == DT_REG ? "file" : types[i] == DT_LNK ? "link" : types[i] == DT_SOCK ? "socket" : "?");
}
int main(void) {
  mkdir("kinds", 0755);
  mkdir("kinds/dir", 0755);
  mkfifo("kinds/fifo", 0644);
  close(open("kinds/file", O_CREAT | O_WRONLY, 0644));
  close(open("kinds/mode", O_CREAT | O_WRONLY, 0600));
  symlink("dir", "kinds/link");
  int s = socket(AF_UNIX, SOCK_STREAM, 0);
  struct sockaddr_un at = {.sun_family = AF_UNIX, .sun_path = "kinds/sock"};
  if (bind(s, (struct sockaddr*) &at, sizeof(at))) perror("bind");
  // What the host remembers of the names it made is old by then.
  usleep(700000);
  list();
  close(s);
  rename("kinds/sock", "kinds/was");
  close(open("kinds/sock", O_CREAT | O_WRONLY, 0644));
  list();
  const char* made[] = {"kinds/dir", "kinds/fifo", "kinds/file", "kinds/link", "kinds/mode", "kinds/sock", "kinds/was", "kinds"};
  for (int i = 0; i < 8; i++) if (remove(made[i])) perror(made[i]);
  return 0;
}
