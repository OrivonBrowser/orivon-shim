// builds: exceptions
// What descriptors 0, 1 and 2 say they are: isatty, the type fstat gives, and what libuv's uv_guess_handle makes of one.
// Without a terminal they are pipes, and the same source prints on Linux what it prints here:
//
//   cc -o standard standard.c && echo | { ./standard 2>&1 1>&3 | cat >&2; } 3>&1 | cat

#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

// The branches of uv_guess_handle (libuv src/unix/tty.c) a standard descriptor can take, in its order.
static const char *guess(int fd) {
  struct sockaddr_storage address;
  struct stat s;
  socklen_t length = sizeof address;
  int type;
  if (isatty(fd)) return "UV_TTY";
  if (fstat(fd, &s) != 0) return "UV_UNKNOWN_HANDLE";
  if (S_ISREG(s.st_mode) || S_ISCHR(s.st_mode)) return "UV_FILE";
  if (S_ISFIFO(s.st_mode)) return "UV_NAMED_PIPE";
  if (!S_ISSOCK(s.st_mode)) return "UV_UNKNOWN_HANDLE";
  if (getsockname(fd, (struct sockaddr *)&address, &length) != 0) return "UV_UNKNOWN_HANDLE";
  length = sizeof type;
  if (getsockopt(fd, SOL_SOCKET, SO_TYPE, &type, &length) != 0) return "UV_UNKNOWN_HANDLE";
  if (type == SOCK_STREAM && address.ss_family == AF_UNIX) return "UV_NAMED_PIPE";
  return "UV_UNKNOWN_HANDLE";
}

int main(void) {
  for (int fd = 0; fd < 3; fd++) {
    struct stat s;
    int found = fstat(fd, &s) == 0;
    fprintf(stderr, "%d: isatty %d, %s, %s\n", fd, isatty(fd),
            !found ? "nothing" : S_ISCHR(s.st_mode) ? "character device" : S_ISSOCK(s.st_mode) ? "socket" : "other", guess(fd));
  }
  // send is a socket's, which a pipe refuses.
  fprintf(stderr, "sent: %d\n", (int)send(1, "out\n", 4, 0));
  return 0;
}
