// What `connect` and `sendto` answer for a path: the file's mode is asked before whether a socket is there.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static struct sockaddr_un at(const char *path) {
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  strcpy(a.sun_path, path);
  return a;
}

static void try(const char *what, const char *path) {
  struct sockaddr_un a = at(path);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  int r = connect(fd, (struct sockaddr *)&a, sizeof a);
  printf("%s: %s\n", what, r ? strerror(errno) : "connected");
  close(fd);
}

static void in(const char *folder) {
  printf("in %s\n", folder);
  if (chdir(folder)) return;
  mkdir("part", 0755);
  struct sockaddr_un a = at("part/s"), d = at("part/d");
  int server = socket(AF_UNIX, SOCK_STREAM, 0), datagrams = socket(AF_UNIX, SOCK_DGRAM, 0);
  if (bind(server, (struct sockaddr *)&a, sizeof a) || listen(server, 9)) perror("listen");
  if (bind(datagrams, (struct sockaddr *)&d, sizeof d)) perror("bind");
  try("as it was made", "part/s");
  chmod("part/s", 0);
  try("mode 0", "part/s");
  chmod("part/s", 0555);
  try("not to be written", "part/s");
  chmod("part/s", 0200);
  try("to be written alone", "part/s");
  int sender = socket(AF_UNIX, SOCK_DGRAM, 0);
  printf("datagram: %zd\n", sendto(sender, "x", 1, 0, (struct sockaddr *)&d, sizeof d));
  chmod("part/d", 0444);
  ssize_t sent = sendto(sender, "x", 1, 0, (struct sockaddr *)&d, sizeof d);
  printf("datagram, not to be written: %zd %s\n", sent, strerror(errno));
  close(open("part/file", O_CREAT | O_WRONLY, 0644));
  try("a file", "part/file");
  chmod("part/file", 0);
  try("a file of mode 0", "part/file");
  chmod("part/s", 0777);
  chmod("part", 0600);
  try("in a folder that may not be entered", "part/s");
  chmod("part", 0755);
  close(server);
  try("closed", "part/s");
  chmod("part/s", 0);
  try("closed, mode 0", "part/s");
  try("nothing there", "part/none");
  unlink("part/s"), unlink("part/d"), unlink("part/file"), rmdir("part");
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IONBF, 0);
  for (int i = 1; i < argc; i++) in(argv[i]);
  return 0;
}
