// builds: exceptions
// Unix sockets by path between a program and the app's other parts (../path-sockets.test.ts). `serve <path> <n>` answers
// n connections with what they send, `connect <path> <bytes>` sends that many and checks what comes back, `hold <path>`
// waits for the other end to leave, `leave <path>` accepts and ends without closing, `look <path>` says what is there.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static const char *told(int number) {
  switch (number) {
    case 0: return "ok";
    case ENOENT: return "ENOENT";
    case ECONNREFUSED: return "ECONNREFUSED";
    case EADDRINUSE: return "EADDRINUSE";
    case EPIPE: return "EPIPE";
    case ECONNRESET: return "ECONNRESET";
    case ENXIO: return "ENXIO";
    case EINVAL: return "EINVAL";
    case EOPNOTSUPP: return "EOPNOTSUPP";
    default: return strerror(number);
  }
}

static struct sockaddr_un named(const char *path, socklen_t *length) {
  struct sockaddr_un at = { .sun_family = AF_UNIX };
  // `@name` is an abstract name.
  strncpy(at.sun_path, path, sizeof at.sun_path - 1);
  if (path[0] == '@') at.sun_path[0] = 0;
  *length = path[0] == '@' ? offsetof(struct sockaddr_un, sun_path) + strlen(path) : sizeof at;
  return at;
}

static int listening(const char *path) {
  socklen_t length;
  struct sockaddr_un at = named(path, &length);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (bind(fd, (struct sockaddr *)&at, length) != 0) { printf("bind %s\n", told(errno)); fflush(stdout); return -1; }
  if (listen(fd, 8) != 0) { printf("listen %s\n", told(errno)); fflush(stdout); return -1; }
  printf("listening\n");
  fflush(stdout);
  return fd;
}

static int connected(const char *path) {
  socklen_t length;
  struct sockaddr_un at = named(path, &length);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (connect(fd, (struct sockaddr *)&at, length) == 0) return fd;
  printf("connect %s\n", told(errno));
  return -1;
}

static void who(int fd) {
  struct ucred peer = { -1, -1, -1 };
  socklen_t length = sizeof peer;
  if (getsockopt(fd, SOL_SOCKET, SO_PEERCRED, &peer, &length) != 0) printf("peer %s\n", told(errno));
  else printf("peer %s, pid %d\n", peer.uid == getuid() && peer.gid == getgid() ? "is this user" : "is another user", (int)peer.pid);
}

static int echo(int fd) {
  static char block[70000];
  long total = 0;
  for (;;) {
    ssize_t got = read(fd, block, sizeof block);
    if (got < 0) { printf("read %s\n", told(errno)); return -1; }
    if (got == 0) break;
    for (ssize_t sent = 0; sent < got;) {
      ssize_t now = write(fd, block + sent, got - sent);
      if (now < 0) { printf("write %s\n", told(errno)); return -1; }
      sent += now;
    }
    total += got;
  }
  printf("answered %ld\n", total);
  return 0;
}

int main(int count, char **args) {
  signal(SIGPIPE, SIG_IGN);
  const char *what = args[1], *path = args[2];
  long number = count > 3 ? atol(args[3]) : 1;
  if (strcmp(what, "serve") == 0) {
    int server = listening(path);
    if (server < 0) return 1;
    for (long i = 0; i < number; i++) {
      int fd = accept(server, NULL, NULL);
      if (fd < 0) { printf("accept %s\n", told(errno)); return 1; }
      who(fd);
      echo(fd);
      close(fd);
      fflush(stdout);
    }
    close(server);
    unlink(path);
    return 0;
  }
  if (strcmp(what, "leave") == 0) {
    int server = listening(path);
    if (server < 0) return 1;
    int fd = accept(server, NULL, NULL);
    write(fd, "last words", 10);
    return 0;
  }
  if (strcmp(what, "hold") == 0) {
    int server = listening(path);
    if (server < 0) return 1;
    int fd = accept(server, NULL, NULL);
    char byte;
    struct pollfd one = { fd, POLLIN, 0 };
    int ready = poll(&one, 1, 20000);
    printf("poll %d%s%s\n", ready, one.revents & POLLIN ? " in" : "", one.revents & POLLHUP ? " hangup" : "");
    printf("read %zd\n", read(fd, &byte, 1));
    printf("write %s\n", write(fd, "x", 1) < 0 ? told(errno) : "ok");
    return 0;
  }
  if (strcmp(what, "connect") == 0) {
    int fd = connected(path);
    if (fd < 0) return 1;
    who(fd);
    static unsigned char out[50000], in[50000];
    long sent = 0, got = 0, wrong = 0;
    int shut = 0;
    fcntl(fd, F_SETFL, O_NONBLOCK);
    for (;;) {
      struct pollfd one = { fd, POLLIN | (sent < number ? POLLOUT : 0), 0 };
      if (poll(&one, 1, 20000) <= 0) { printf("stuck at %ld sent, %ld back\n", sent, got); return 1; }
      if (sent < number && (one.revents & POLLOUT)) {
        long size = number - sent < (long)sizeof out ? number - sent : (long)sizeof out;
        for (long i = 0; i < size; i++) out[i] = (unsigned char)((sent + i) * 31 >> 3);
        ssize_t now = write(fd, out, size);
        if (now < 0 && errno != EAGAIN) { printf("write %s\n", told(errno)); return 1; }
        if (now > 0) sent += now;
      }
      if (sent == number && !shut) { shut = 1; shutdown(fd, SHUT_WR); }
      if (one.revents & (POLLIN | POLLHUP)) {
        ssize_t now = read(fd, in, sizeof in);
        if (now < 0 && errno != EAGAIN) { printf("read %s\n", told(errno)); return 1; }
        if (now == 0) break;
        for (ssize_t i = 0; i < now; i++) wrong += in[i] != (unsigned char)((got + i) * 31 >> 3);
        if (now > 0) got += now;
      }
    }
    printf("sent %ld, back %ld, wrong %ld\n", sent, got, wrong);
    return 0;
  }
  if (strcmp(what, "pass") == 0) {
    int fd = connected(path);
    if (fd < 0) return 1;
    char data = 'x', control[CMSG_SPACE(sizeof(int))] = { 0 };
    struct iovec one = { &data, 1 };
    struct msghdr message = { .msg_iov = &one, .msg_iovlen = 1, .msg_control = control, .msg_controllen = sizeof control };
    struct cmsghdr *header = CMSG_FIRSTHDR(&message);
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    header->cmsg_len = CMSG_LEN(sizeof(int));
    *(int *)CMSG_DATA(header) = 1;
    printf("a descriptor %s\n", sendmsg(fd, &message, 0) < 0 ? told(errno) : "ok");
    return 0;
  }
  struct stat about;
  if (lstat(path, &about) != 0) { printf("stat %s\n", told(errno)); return 1; }
  printf("%s of %lld\n", S_ISSOCK(about.st_mode) ? "a socket" : "no socket", (long long)about.st_size);
  int fd = open(path, O_RDONLY);
  printf("open %s\n", fd < 0 ? told(errno) : "ok");
  return 0;
}
