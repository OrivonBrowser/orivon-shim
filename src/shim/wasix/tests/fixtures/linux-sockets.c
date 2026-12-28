// builds: asyncify
// The socket calls a Linux program makes, one part for each argument: each part prints what Linux prints for the same
// source (linux-sockets-expected/). linux/netlink.h, linux/rtnetlink.h and linux/sockios.h are the sysroot's own.
#define _GNU_SOURCE
#include <sys/un.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <stddef.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <errno.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <netinet/udp.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <sys/uio.h>
#include <time.h>
#include <linux/netlink.h>
#include <linux/rtnetlink.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <linux/sockios.h>
#include <sys/ioctl.h>

static inline const char *err(void) {
  switch (errno) {
    case 0: return "ok"; case EADDRINUSE: return "EADDRINUSE"; case ECONNREFUSED: return "ECONNREFUSED"; case ENOENT: return "ENOENT";
    case ENOTCONN: return "ENOTCONN"; case EINVAL: return "EINVAL"; case EAGAIN: return "EAGAIN"; case EPIPE: return "EPIPE";
    case EPROTOTYPE: return "EPROTOTYPE"; case EPERM: return "EPERM"; case EBADF: return "EBADF"; case EOPNOTSUPP: return "EOPNOTSUPP";
    case ENXIO: return "ENXIO"; case EISCONN: return "EISCONN"; case ECONNRESET: return "ECONNRESET"; case EDESTADDRREQ: return "EDESTADDRREQ";
    case EMSGSIZE: return "EMSGSIZE"; case EAFNOSUPPORT: return "EAFNOSUPPORT"; case EPROTONOSUPPORT: return "EPROTONOSUPPORT";
    case EADDRNOTAVAIL: return "EADDRNOTAVAIL"; case ENOTSOCK: return "ENOTSOCK"; case ENODEV: return "ENODEV"; case EINPROGRESS: return "EINPROGRESS";
#ifdef ESOCKTNOSUPPORT
    case ESOCKTNOSUPPORT: return "ESOCKTNOSUPPORT";
#endif
    default: return "other";
  }
}
#define RESULT(x) do { long r_ = (x); printf("%s: %ld %s\n", #x, r_ < 0 ? -1 : r_, r_ < 0 ? err() : ""); } while (0)

static inline socklen_t unix_name(struct sockaddr_un *a, const char *path) {
  memset(a, 0, sizeof *a);
  a->sun_family = AF_UNIX;
  size_t n = strlen(path);
  if (path[0] == '@') { memcpy(a->sun_path + 1, path + 1, n - 1); return offsetof(struct sockaddr_un, sun_path) + n; }
  strcpy(a->sun_path, path);
  return offsetof(struct sockaddr_un, sun_path) + n + 1;
}
static inline void show_name(const char *what, int (*get)(int, struct sockaddr *, socklen_t *), int fd) {
  struct sockaddr_un a;
  memset(&a, 0, sizeof a);
  socklen_t n = sizeof a;
  if (get(fd, (struct sockaddr *)&a, &n) < 0) { printf("%s: %s\n", what, err()); return; }
  if (n == sizeof(sa_family_t)) printf("%s: unnamed\n", what);
  else if (!a.sun_path[0]) printf("%s: abstract %.*s len %d\n", what, (int)(n - 3), a.sun_path + 1, (int)n);
  else printf("%s: path %s len %d\n", what, a.sun_path, (int)n);
}
// ---- unix ----
// Unix sockets by path and by abstract name: stream, datagrams and SOCK_SEQPACKET, the errors programs check, and fork.

static int make(int type, const char *path) {
  struct sockaddr_un a;
  socklen_t n = unix_name(&a, path);
  int fd = socket(AF_UNIX, type, 0);
  if (bind(fd, (struct sockaddr *)&a, n) < 0) { printf("bind %s: %s\n", path, err()); exit(1); }
  return fd;
}
static int dial(int type, const char *path) {
  struct sockaddr_un a;
  socklen_t n = unix_name(&a, path);
  int fd = socket(AF_UNIX, type, 0);
  if (connect(fd, (struct sockaddr *)&a, n) < 0) { printf("connect %s: %s\n", path, err()); close(fd); return -1; }
  return fd;
}

static int main_unix(void) {
  struct sockaddr_un a;
  socklen_t n;
  char buffer[64];
  signal(SIGPIPE, SIG_IGN);
  unlink("sock");
  int server = make(SOCK_STREAM, "sock");
  struct stat st;
  RESULT(stat("sock", &st));
  printf("is socket %d, is file %d\n", S_ISSOCK(st.st_mode), S_ISREG(st.st_mode));
  RESULT(open("sock", O_RDONLY));
  n = unix_name(&a, "sock");
  int other = socket(AF_UNIX, SOCK_STREAM, 0);
  RESULT(bind(other, (struct sockaddr *)&a, n));
  RESULT(connect(other, (struct sockaddr *)&a, n));
  RESULT(listen(server, 4));
  show_name("server name", getsockname, server);
  show_name("unbound name", getsockname, other);
  RESULT(connect(other, (struct sockaddr *)&a, n));
  RESULT(connect(other, (struct sockaddr *)&a, n));
  struct pollfd p = { server, POLLIN, 0 };
  RESULT(poll(&p, 1, 1000));
  struct sockaddr_un from;
  socklen_t from_length = sizeof from;
  int accepted = accept(server, (struct sockaddr *)&from, &from_length);
  printf("accepted %d, from length %d\n", accepted >= 0, (int)from_length);
  show_name("accepted name", getsockname, accepted);
  show_name("accepted peer", getpeername, accepted);
  show_name("client peer", getpeername, other);
  RESULT(write(other, "hello", 5));
  RESULT(read(accepted, buffer, sizeof buffer));
  RESULT(write(accepted, "world!", 6));
  RESULT(recv(other, buffer, 3, MSG_PEEK));
  RESULT(recv(other, buffer, sizeof buffer, 0));
  RESULT(recv(other, buffer, sizeof buffer, MSG_DONTWAIT));
  RESULT(send(other, "x", 1, 0));
  RESULT(sendto(other, "x", 1, 0, (struct sockaddr *)&a, n));
  close(accepted);
  RESULT(recv(other, buffer, sizeof buffer, 0));
  RESULT(write(other, "late", 4));
  close(other);
  // Nobody listens once the socket closes, and the file stays.
  close(server);
  RESULT(stat("sock", &st));
  printf("still a socket %d\n", S_ISSOCK(st.st_mode));
  dial(SOCK_STREAM, "sock");
  RESULT(rename("sock", "sock2"));
  dial(SOCK_STREAM, "sock");
  RESULT(unlink("sock2"));
  dial(SOCK_STREAM, "sock2");

  // A rename keeps a listener; an unlink loses its name and another may take it.
  server = make(SOCK_STREAM, "r1");
  listen(server, 1);
  RESULT(rename("r1", "r2"));
  other = dial(SOCK_STREAM, "r2");
  printf("through the new name %d\n", other >= 0);
  close(other);
  unlink("r2");
  int second = make(SOCK_STREAM, "r2");
  printf("name taken again %d\n", second >= 0);
  close(second);
  close(server);
  unlink("r2");

  // Datagrams.
  unlink("d1");
  unlink("d2");
  int d1 = make(SOCK_DGRAM, "d1");
  int d2 = socket(AF_UNIX, SOCK_DGRAM, 0);
  n = unix_name(&a, "d1");
  RESULT(sendto(d2, "one", 3, 0, (struct sockaddr *)&a, n));
  RESULT(sendto(d2, "three", 5, 0, (struct sockaddr *)&a, n));
  from_length = sizeof from;
  RESULT(recvfrom(d1, buffer, 2, MSG_TRUNC, (struct sockaddr *)&from, &from_length));
  printf("unbound sender length %d\n", (int)from_length);
  RESULT(recv(d1, buffer, sizeof buffer, 0));
  RESULT(send(d2, "x", 1, 0));
  n = unix_name(&a, "d2");
  bind(d2, (struct sockaddr *)&a, n);
  n = unix_name(&a, "d1");
  RESULT(connect(d2, (struct sockaddr *)&a, n));
  RESULT(send(d2, "named", 5, 0));
  from_length = sizeof from;
  RESULT(recvfrom(d1, buffer, sizeof buffer, 0, (struct sockaddr *)&from, &from_length));
  printf("from %s\n", from.sun_path);
  RESULT(sendto(d1, "back", 4, 0, (struct sockaddr *)&from, from_length));
  RESULT(recv(d2, buffer, sizeof buffer, 0));
  close(d1);
  RESULT(send(d2, "gone", 4, 0));
  close(d2);

  // SOCK_SEQPACKET keeps the boundaries of a connection.
  int pair[2];
  RESULT(socketpair(AF_UNIX, SOCK_SEQPACKET, 0, pair));
  write(pair[0], "ab", 2);
  write(pair[0], "cde", 3);
  struct iovec iov = { buffer, sizeof buffer };
  struct msghdr m = { 0 };
  m.msg_iov = &iov;
  m.msg_iovlen = 1;
  long got = recvmsg(pair[1], &m, 0);
  printf("seqpacket %ld eor %d\n", got, !!(m.msg_flags & MSG_EOR));
  RESULT(read(pair[1], buffer, 1));
  RESULT(recv(pair[1], buffer, sizeof buffer, MSG_DONTWAIT));
  int type;
  socklen_t type_length = sizeof type;
  getsockopt(pair[0], SOL_SOCKET, SO_TYPE, &type, &type_length);
  printf("type is seqpacket %d\n", type == SOCK_SEQPACKET);
  close(pair[1]);
  RESULT(write(pair[0], "x", 1));
  RESULT(read(pair[0], buffer, 1));
  close(pair[0]);
  unlink("sq");
  server = make(SOCK_SEQPACKET, "sq");
  listen(server, 1);
  dial(SOCK_STREAM, "sq");
  other = dial(SOCK_SEQPACKET, "sq");
  accepted = accept(server, 0, 0);
  write(other, "packet", 6);
  RESULT(read(accepted, buffer, sizeof buffer));
  close(other);
  close(accepted);
  close(server);

  // Abstract names, and a connection a child makes.
  server = make(SOCK_STREAM, "@orivon-abstract");
  listen(server, 1);
  show_name("abstract server", getsockname, server);
  fflush(stdout);
  pid_t child = fork();
  if (child == 0) {
    int fd = dial(SOCK_STREAM, "@orivon-abstract");
    show_name("child peer", getpeername, fd);
    write(fd, "from child", 10);
    close(fd);
    _exit(0);
  }
  accepted = accept4(server, 0, 0, SOCK_CLOEXEC | SOCK_NONBLOCK);
  int status;
  waitpid(child, &status, 0);
  printf("cloexec %d nonblock %d\n", !!(fcntl(accepted, F_GETFD) & FD_CLOEXEC), !!(fcntl(accepted, F_GETFL) & O_NONBLOCK));
  RESULT(read(accepted, buffer, sizeof buffer));
  close(accepted);
  close(server);
  dial(SOCK_STREAM, "@orivon-abstract");
  // Autobind.
  int auto1 = socket(AF_UNIX, SOCK_DGRAM, 0);
  a.sun_family = AF_UNIX;
  RESULT(bind(auto1, (struct sockaddr *)&a, sizeof(sa_family_t)));
  struct sockaddr_un own;
  socklen_t own_length = sizeof own;
  getsockname(auto1, (struct sockaddr *)&own, &own_length);
  printf("autobound abstract %d length %d\n", own.sun_path[0] == 0, (int)own_length);
  // Non-blocking accept and connect errors.
  server = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK, 0);
  unlink("nb");
  n = unix_name(&a, "nb");
  bind(server, (struct sockaddr *)&a, n);
  listen(server, 0);
  RESULT(accept(server, 0, 0));
  RESULT(connect(socket(AF_UNIX, SOCK_STREAM, 0), (struct sockaddr *)&a, n));
  int extra = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK, 0);
  RESULT(connect(extra, (struct sockaddr *)&a, n));
  RESULT(listen(socket(AF_UNIX, SOCK_DGRAM, 0), 1));
  RESULT(socket(AF_UNIX, SOCK_STREAM, 6));
  RESULT(socket(AF_INET, SOCK_RAW, 1));
  RESULT(socket(AF_INET, SOCK_SEQPACKET, 0));
  RESULT(socket(AF_INET, SOCK_STREAM, 17));
  RESULT(socket(99, SOCK_STREAM, 0));
  unlink("nb");
  return 0;
}

// ---- control ----
// Control data: descriptors passed over a socket, who sent them, and what happens to the ones nobody takes.

static int send_fds(int sock, const int *fds, int count, const char *text) {
  struct iovec iov = { (void *)text, strlen(text) };
  union { char bytes[CMSG_SPACE(sizeof(int) * 8)]; struct cmsghdr align; } control = { { 0 } };
  struct msghdr m = { 0 };
  m.msg_iov = &iov;
  m.msg_iovlen = 1;
  if (count) {
    m.msg_control = control.bytes;
    m.msg_controllen = CMSG_SPACE(sizeof(int) * count);
    struct cmsghdr *c = CMSG_FIRSTHDR(&m);
    c->cmsg_level = SOL_SOCKET;
    c->cmsg_type = SCM_RIGHTS;
    c->cmsg_len = CMSG_LEN(sizeof(int) * count);
    memcpy(CMSG_DATA(c), fds, sizeof(int) * count);
  }
  return sendmsg(sock, &m, 0);
}

static int receive(int sock, int *fds, int room, size_t space, int flags, const char *what) {
  char text[32] = { 0 };
  struct iovec iov = { text, sizeof text - 1 };
  union { char bytes[256]; struct cmsghdr align; } control;
  struct msghdr m = { 0 };
  m.msg_iov = &iov;
  m.msg_iovlen = 1;
  m.msg_control = control.bytes;
  m.msg_controllen = space;
  long got = recvmsg(sock, &m, flags);
  int count = 0;
  printf("%s: %ld \"%s\" flags%s", what, got < 0 ? -1 : got, got < 0 ? err() : text, m.msg_flags & MSG_CTRUNC ? " CTRUNC" : "");
  if (got >= 0)
    for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) {
      if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS) {
        count = (c->cmsg_len - CMSG_LEN(0)) / sizeof(int);
        memcpy(fds, CMSG_DATA(c), sizeof(int) * (count < room ? count : room));
        printf(", rights %d", count);
      } else if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_CREDENTIALS) {
        struct ucred u;
        memcpy(&u, CMSG_DATA(c), sizeof u);
        printf(", creds pid %s uid %s", u.pid == getpid() ? "mine" : u.pid == getppid() ? "parent" : "child", u.uid == getuid() || (getuid() == 0 && u.uid == 1000) ? "ours" : "other");
      }
    }
  puts("");
  return count;
}

static int main_control(void) {
  int pair[2], fds[8];
  socketpair(AF_UNIX, SOCK_STREAM, 0, pair);
  // A pipe's end goes to a child, which writes into it.
  int pipes[2];
  pipe(pipes);
  int file = open("passed.txt", O_CREAT | O_TRUNC | O_RDWR, 0600);
  write(file, "0123456789", 10);
  lseek(file, 4, SEEK_SET);
  pid_t child = fork();
  if (child == 0) {
    close(pair[0]);
    int got[2];
    int n = receive(pair[1], got, 2, CMSG_SPACE(sizeof(int) * 2), 0, "child received");
    if (n == 2) {
      write(got[0], "via child", 9);
      char rest[16] = { 0 };
      read(got[1], rest, 4);
      printf("child reads the file from %s\n", rest);
    }
    fflush(stdout);
    _exit(0);
  }
  close(pair[1]);
  int give[2] = { pipes[1], file };
  send_fds(pair[0], give, 2, "take");
  close(pipes[1]);
  int status;
  waitpid(child, &status, 0);
  char buffer[32] = { 0 };
  RESULT(read(pipes[0], buffer, sizeof buffer));
  printf("pipe says %s\n", buffer);
  RESULT(read(pipes[0], buffer, sizeof buffer));
  printf("shared offset %ld\n", (long)lseek(file, 0, SEEK_CUR));
  close(pair[0]);

  // A socket of the family, and a received descriptor with and without close-on-exec.
  socketpair(AF_UNIX, SOCK_DGRAM, 0, pair);
  int inner[2];
  socketpair(AF_UNIX, SOCK_STREAM, 0, inner);
  send_fds(pair[0], &inner[1], 1, "sock");
  receive(pair[1], fds, 8, 64, MSG_CMSG_CLOEXEC, "with cloexec");
  printf("cloexec %d\n", !!(fcntl(fds[0], F_GETFD) & FD_CLOEXEC));
  write(fds[0], "through", 7);
  memset(buffer, 0, sizeof buffer);
  RESULT(read(inner[0], buffer, sizeof buffer));
  printf("%s\n", buffer);
  close(fds[0]);

  // Room for too few, and none at all: what does not fit is closed.
  int two[2];
  pipe(two);
  int three[3] = { two[1], two[1], two[1] };
  send_fds(pair[0], three, 3, "three");
  int n = receive(pair[1], fds, 8, CMSG_LEN(sizeof(int)), 0, "room for one");
  for (int i = 0; i < n; i++) close(fds[i]);
  send_fds(pair[0], three, 1, "none");
  receive(pair[1], fds, 8, 0, 0, "no room");
  send_fds(pair[0], three, 1, "plain");
  RESULT(read(pair[1], buffer, sizeof buffer));
  close(two[1]);
  RESULT(read(two[0], buffer, 1));
  // One nobody receives goes with the socket.
  pipe(two);
  send_fds(pair[0], &two[1], 1, "lost");
  close(two[1]);
  close(pair[0]);
  close(pair[1]);
  RESULT(read(two[0], buffer, 1));

  // A stream stops after what carried descriptors.
  socketpair(AF_UNIX, SOCK_STREAM, 0, pair);
  send_fds(pair[0], 0, 0, "aa");
  int zero = open("/dev/null", O_RDONLY);
  send_fds(pair[0], &zero, 1, "bb");
  send_fds(pair[0], 0, 0, "cc");
  n = receive(pair[1], fds, 8, 64, 0, "first");
  receive(pair[1], fds, 8, 64, 0, "second");
  // An invalid descriptor.
  int bad = 500;
  RESULT(send_fds(pair[0], &bad, 1, "x"));

  // Credentials, asked for.
  int one = 1;
  RESULT(setsockopt(pair[1], SOL_SOCKET, SO_PASSCRED, &one, sizeof one));
  send_fds(pair[0], 0, 0, "who");
  receive(pair[1], fds, 8, 64, 0, "with creds");
  struct ucred u;
  socklen_t length = sizeof u;
  getsockopt(pair[0], SOL_SOCKET, SO_PEERCRED, &u, &length);
  printf("peer pid mine %d uid ours %d len %d\n", u.pid == getpid(), u.uid == getuid() || (getuid() == 0 && u.uid == 1000), (int)length);
  fflush(stdout);
  child = fork();
  if (child == 0) {
    send_fds(pair[0], 0, 0, "kid");
    _exit(0);
  }
  waitpid(child, &status, 0);
  receive(pair[1], fds, 8, 64, 0, "from a child");
  unlink("passed.txt");
  return 0;
}

// ---- options ----
// Every option a program may ask of a socket: what it reads before anything is set, what setting does, and what reads back.

#define V(level, name) { level, name, #name }
struct row { int level, name; const char *text; };
static const struct row rows[] = {
  V(SOL_SOCKET, SO_ACCEPTCONN), V(SOL_SOCKET, SO_BROADCAST), V(SOL_SOCKET, SO_BSDCOMPAT), V(SOL_SOCKET, SO_DEBUG), V(SOL_SOCKET, SO_DOMAIN),
  V(SOL_SOCKET, SO_DONTROUTE), V(SOL_SOCKET, SO_ERROR), V(SOL_SOCKET, SO_KEEPALIVE), V(SOL_SOCKET, SO_MARK), V(SOL_SOCKET, SO_NO_CHECK),
  V(SOL_SOCKET, SO_OOBINLINE), V(SOL_SOCKET, SO_PASSCRED), V(SOL_SOCKET, SO_PASSSEC), V(SOL_SOCKET, SO_PEEK_OFF), V(SOL_SOCKET, SO_PRIORITY),
  V(SOL_SOCKET, SO_PROTOCOL), V(SOL_SOCKET, SO_RCVLOWAT), V(SOL_SOCKET, SO_REUSEADDR), V(SOL_SOCKET, SO_REUSEPORT), V(SOL_SOCKET, SO_RXQ_OVFL),
  V(SOL_SOCKET, SO_SELECT_ERR_QUEUE), V(SOL_SOCKET, SO_SNDLOWAT), V(SOL_SOCKET, SO_TIMESTAMP), V(SOL_SOCKET, SO_TIMESTAMPNS),
  V(SOL_SOCKET, SO_TYPE), V(SOL_SOCKET, SO_WIFI_STATUS), V(SOL_SOCKET, SO_NOFCS), V(SOL_SOCKET, SO_LOCK_FILTER), V(SOL_SOCKET, SO_MAX_PACING_RATE),
  V(SOL_SOCKET, SO_ZEROCOPY), V(SOL_SOCKET, SO_BINDTOIFINDEX), V(SOL_SOCKET, SO_TXTIME), V(SOL_SOCKET, SO_CNX_ADVICE), V(SOL_SOCKET, SO_BPF_EXTENSIONS),
  V(IPPROTO_IP, IP_TOS), V(IPPROTO_IP, IP_TTL), V(IPPROTO_IP, IP_HDRINCL), V(IPPROTO_IP, IP_RECVOPTS), V(IPPROTO_IP, IP_RETOPTS),
  V(IPPROTO_IP, IP_PKTINFO), V(IPPROTO_IP, IP_MTU_DISCOVER), V(IPPROTO_IP, IP_RECVERR), V(IPPROTO_IP, IP_RECVTTL), V(IPPROTO_IP, IP_RECVTOS),
  V(IPPROTO_IP, IP_MTU), V(IPPROTO_IP, IP_FREEBIND), V(IPPROTO_IP, IP_PASSSEC), V(IPPROTO_IP, IP_TRANSPARENT), V(IPPROTO_IP, IP_ORIGDSTADDR),
  V(IPPROTO_IP, IP_MINTTL), V(IPPROTO_IP, IP_NODEFRAG), V(IPPROTO_IP, IP_CHECKSUM), V(IPPROTO_IP, IP_BIND_ADDRESS_NO_PORT),
  V(IPPROTO_IP, IP_RECVFRAGSIZE), V(IPPROTO_IP, IP_MULTICAST_TTL), V(IPPROTO_IP, IP_MULTICAST_LOOP), V(IPPROTO_IP, IP_MULTICAST_ALL),
  V(IPPROTO_IP, IP_UNICAST_IF), V(IPPROTO_IP, IP_ROUTER_ALERT),
  V(IPPROTO_IPV6, IPV6_V6ONLY), V(IPPROTO_IPV6, IPV6_UNICAST_HOPS), V(IPPROTO_IPV6, IPV6_MULTICAST_HOPS), V(IPPROTO_IPV6, IPV6_MULTICAST_LOOP),
  V(IPPROTO_IPV6, IPV6_MULTICAST_IF), V(IPPROTO_IPV6, IPV6_MTU_DISCOVER), V(IPPROTO_IPV6, IPV6_RECVERR), V(IPPROTO_IPV6, IPV6_RECVPKTINFO),
  V(IPPROTO_IPV6, IPV6_RECVHOPLIMIT), V(IPPROTO_IPV6, IPV6_RECVTCLASS), V(IPPROTO_IPV6, IPV6_TCLASS), V(IPPROTO_IPV6, IPV6_DONTFRAG),
  V(IPPROTO_IPV6, IPV6_AUTOFLOWLABEL), V(IPPROTO_IPV6, IPV6_ADDR_PREFERENCES), V(IPPROTO_IPV6, IPV6_MINHOPCOUNT), V(IPPROTO_IPV6, IPV6_TRANSPARENT),
  V(IPPROTO_IPV6, IPV6_FREEBIND), V(IPPROTO_IPV6, IPV6_UNICAST_IF), V(IPPROTO_IPV6, IPV6_RECVFRAGSIZE), V(IPPROTO_IPV6, IPV6_RECVPATHMTU),
  V(IPPROTO_IPV6, IPV6_RECVDSTOPTS), V(IPPROTO_IPV6, IPV6_RECVHOPOPTS), V(IPPROTO_IPV6, IPV6_RECVRTHDR), V(IPPROTO_IPV6, IPV6_MULTICAST_ALL),
  V(IPPROTO_IPV6, IPV6_CHECKSUM), V(IPPROTO_IPV6, IPV6_MTU),
  V(IPPROTO_TCP, TCP_NODELAY), V(IPPROTO_TCP, TCP_MAXSEG), V(IPPROTO_TCP, TCP_CORK), V(IPPROTO_TCP, TCP_KEEPIDLE), V(IPPROTO_TCP, TCP_KEEPINTVL),
  V(IPPROTO_TCP, TCP_KEEPCNT), V(IPPROTO_TCP, TCP_SYNCNT), V(IPPROTO_TCP, TCP_LINGER2), V(IPPROTO_TCP, TCP_DEFER_ACCEPT),
  V(IPPROTO_TCP, TCP_WINDOW_CLAMP), V(IPPROTO_TCP, TCP_QUICKACK), V(IPPROTO_TCP, TCP_THIN_LINEAR_TIMEOUTS), V(IPPROTO_TCP, TCP_THIN_DUPACK),
  V(IPPROTO_TCP, TCP_USER_TIMEOUT), V(IPPROTO_TCP, TCP_FASTOPEN), V(IPPROTO_TCP, TCP_TIMESTAMP), V(IPPROTO_TCP, TCP_NOTSENT_LOWAT),
  V(IPPROTO_TCP, TCP_SAVE_SYN), V(IPPROTO_TCP, TCP_FASTOPEN_CONNECT), V(IPPROTO_TCP, TCP_FASTOPEN_NO_COOKIE), V(IPPROTO_TCP, TCP_INQ),
  V(IPPROTO_TCP, TCP_TX_DELAY), V(IPPROTO_TCP, TCP_REPAIR), V(IPPROTO_TCP, TCP_ULP),
  V(IPPROTO_UDP, UDP_CORK), V(IPPROTO_UDP, UDP_SEGMENT), V(IPPROTO_UDP, UDP_GRO), V(IPPROTO_UDP, UDP_NO_CHECK6_TX), V(IPPROTO_UDP, UDP_NO_CHECK6_RX),
};

static const char *name(int e) {
  switch (e) {
    case 0: return "ok"; case EPERM: return "EPERM"; case ENOPROTOOPT: return "ENOPROTOOPT"; case EINVAL: return "EINVAL";
    case ENOENT: return "ENOENT"; case EOPNOTSUPP: return "EOPNOTSUPP"; case EACCES: return "EACCES"; case ENODEV: return "ENODEV";
    case ENOTCONN: return "ENOTCONN"; case EDOM: return "EDOM"; case EBUSY: return "EBUSY"; case ENOTTY: return "ENOTTY";
    case EADDRNOTAVAIL: return "EADDRNOTAVAIL"; case EFAULT: return "EFAULT";
    default: return "other";
  }
}

static void show(int fd, const struct row *r) {
  unsigned char buffer[64];
  socklen_t length = sizeof buffer;
  memset(buffer, 0, sizeof buffer);
  if (getsockopt(fd, r->level, r->name, buffer, &length) < 0) { printf(" get %s", name(errno)); return; }
  int value = 0;
  memcpy(&value, buffer, length < 4 ? length : 4);
  if (r->level == SOL_SOCKET && r->name == SO_DOMAIN) value = value == AF_INET ? 4 : value == AF_UNIX ? 1 : -1;
  // A clock.
  if (r->level == IPPROTO_TCP && r->name == TCP_TIMESTAMP) value = value != 0;
  printf(" get %d/%u", value, (unsigned)length);
}

static int main_options(void) {
  static const struct { const char *text; int family, type; } kinds[] = {
    { "tcp", AF_INET, SOCK_STREAM }, { "udp", AF_INET, SOCK_DGRAM }, { "unix", AF_UNIX, SOCK_STREAM },
  };
  for (unsigned k = 0; k < sizeof kinds / sizeof *kinds; k++) {
    for (unsigned i = 0; i < sizeof rows / sizeof *rows; i++) {
      const struct row *r = &rows[i];
      if ((r->level == IPPROTO_TCP && kinds[k].type != SOCK_STREAM) || (r->level == IPPROTO_UDP && kinds[k].type != SOCK_DGRAM)) continue;
      if (r->level == IPPROTO_IPV6) continue;
      if (kinds[k].family == AF_UNIX && r->level != SOL_SOCKET && r->name != TCP_NODELAY && r->name != IP_TTL) continue;
      int fd = socket(kinds[k].family, kinds[k].type, 0);
      if (fd < 0) { printf("%s socket %s\n", kinds[k].text, name(errno)); return 1; }
      printf("%s %s:", kinds[k].text, r->text);
      show(fd, r);
      int one = 1;
      errno = 0;
      int set = setsockopt(fd, r->level, r->name, &one, sizeof one);
      printf(" set %s", set < 0 ? name(errno) : "ok");
      show(fd, r);
      puts("");
      close(fd);
    }
  }
  // Bigger and odd values that programs set.
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  static const struct { int level, name, value; } sets[] = {
    { SOL_SOCKET, SO_RCVBUF, 4096 }, { SOL_SOCKET, SO_SNDBUF, 100000 }, { SOL_SOCKET, SO_SNDBUF, 100 }, { SOL_SOCKET, SO_RCVLOWAT, 1000 },
    { IPPROTO_IP, IP_TTL, 0 }, { IPPROTO_IP, IP_TTL, 300 }, { IPPROTO_IP, IP_TOS, 0x10 }, { IPPROTO_IP, IP_MTU_DISCOVER, 2 },
    { IPPROTO_TCP, TCP_KEEPIDLE, 60 }, { IPPROTO_TCP, TCP_KEEPIDLE, 0 }, { IPPROTO_TCP, TCP_KEEPCNT, 500 }, { IPPROTO_TCP, TCP_MAXSEG, 1000 },
    { IPPROTO_TCP, TCP_LINGER2, 10 }, { IPPROTO_TCP, TCP_DEFER_ACCEPT, 5 }, { IPPROTO_TCP, TCP_USER_TIMEOUT, 5000 }, { IPPROTO_TCP, TCP_SYNCNT, 200 },
  };
  for (unsigned i = 0; i < sizeof sets / sizeof *sets; i++) {
    int set = setsockopt(fd, sets[i].level, sets[i].name, &sets[i].value, 4);
    printf("set %u %d: %s", i, sets[i].value, set < 0 ? name(errno) : "ok");
    struct row r = { sets[i].level, sets[i].name, "" };
    show(fd, &r);
    puts("");
  }
  char congestion[16] = { 0 };
  socklen_t length = sizeof congestion;
  printf("congestion get %d %u\n", getsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, congestion, &length), (unsigned)length);
  printf("congestion set reno %s\n", setsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, "reno", 4) ? name(errno) : "ok");
  printf("congestion set nothing %s\n", setsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, "none", 4) ? name(errno) : "ok");
  printf("ulp %s\n", setsockopt(fd, IPPROTO_TCP, TCP_ULP, "tls", 3) ? name(errno) : "ok");
  struct timeval tv = { 2, 500000 };
  printf("rcvtimeo set %d", setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv));
  struct timeval back;
  length = sizeof back;
  getsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &back, &length);
  printf(" get %ld.%06ld %u\n", (long)back.tv_sec, (long)back.tv_usec, (unsigned)length);
  printf("linger set %d", setsockopt(fd, SOL_SOCKET, SO_LINGER, &(struct linger){ 1, 3 }, sizeof(struct linger)));
  struct linger lg;
  length = sizeof lg;
  getsockopt(fd, SOL_SOCKET, SO_LINGER, &lg, &length);
  printf(" get %d %d %u\n", lg.l_onoff, lg.l_linger, (unsigned)length);
  struct tcp_info info;
  length = sizeof info;
  int got = getsockopt(fd, IPPROTO_TCP, TCP_INFO, &info, &length);
  printf("info unconnected %d state %d\n", got, got ? -1 : info.tcpi_state);
  // An option no level has, and a level a socket does not have.
  int value = 1;
  printf("unknown %s\n", setsockopt(fd, SOL_SOCKET, 0x7777, &value, 4) ? name(errno) : "ok");
  printf("level %s\n", setsockopt(fd, 250, 1, &value, 4) ? name(errno) : "ok");
  printf("udp on tcp %s\n", setsockopt(fd, IPPROTO_UDP, UDP_CORK, &value, 4) ? name(errno) : "ok");
  printf("badfd %s\n", setsockopt(99, SOL_SOCKET, SO_REUSEADDR, &value, 4) ? (errno == EBADF ? "EBADF" : "other") : "ok");
  printf("not socket %s\n", setsockopt(1, SOL_SOCKET, SO_REUSEADDR, &value, 4) ? (errno == ENOTSOCK ? "ENOTSOCK" : "other") : "ok");
  return 0;
}

// ---- datagrams ----
// Datagrams and streams over loopback: many messages in one call, what a packet was told about, peeking, corking and
// segmenting, and the flags programs pass.

static struct sockaddr_in here(int port) {
  struct sockaddr_in a = { 0 };
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return a;
}
static int udp(struct sockaddr_in *bound) {
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in a = here(0);
  socklen_t n = sizeof a;
  bind(fd, (struct sockaddr *)&a, n);
  getsockname(fd, (struct sockaddr *)bound, &n);
  return fd;
}

static void packet(int fd) {
  char data[64] = { 0 };
  struct iovec iov = { data, sizeof data - 1 };
  union { char bytes[512]; struct cmsghdr align; } control;
  struct sockaddr_in from;
  struct msghdr m = { &from, sizeof from, &iov, 1, control.bytes, sizeof control.bytes, 0 };
  m.msg_name = &from;
  m.msg_namelen = sizeof from;
  m.msg_iov = &iov;
  m.msg_iovlen = 1;
  m.msg_control = control.bytes;
  m.msg_controllen = sizeof control.bytes;
  long got = recvmsg(fd, &m, 0);
  printf("packet %ld %s", got, data);
  int seen[5] = { 0 };
  for (struct cmsghdr *c = CMSG_FIRSTHDR(&m); c; c = CMSG_NXTHDR(&m, c)) {
    if (c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_TIMESTAMP) {
      struct timeval tv;
      memcpy(&tv, CMSG_DATA(c), sizeof tv);
      seen[0] = tv.tv_sec > 1000000000 && tv.tv_usec >= 0 && tv.tv_usec < 1000000;
    } else if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_PKTINFO) {
      struct in_pktinfo info;
      memcpy(&info, CMSG_DATA(c), sizeof info);
      seen[1] = info.ipi_ifindex == 1 && info.ipi_addr.s_addr == htonl(INADDR_LOOPBACK);
    } else if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_TTL) {
      int ttl;
      memcpy(&ttl, CMSG_DATA(c), sizeof ttl);
      seen[2] = ttl;
    } else if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_TOS) seen[3] = *(unsigned char *)CMSG_DATA(c);
    else if (c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_ORIGDSTADDR) {
      struct sockaddr_in to;
      memcpy(&to, CMSG_DATA(c), sizeof to);
      seen[4] = to.sin_addr.s_addr == htonl(INADDR_LOOPBACK) && to.sin_port != 0;
    }
  }
  printf(" time %d pktinfo %d ttl %d tos %d dest %d flags %d\n", seen[0], seen[1], seen[2], seen[3], seen[4], m.msg_flags);
}

static int main_datagrams(void) {
  signal(SIGPIPE, SIG_IGN);
  struct sockaddr_in a, b;
  int one = 1, zero = 0;
  int rx = udp(&a), tx = udp(&b);
  RESULT(setsockopt(rx, SOL_SOCKET, SO_TIMESTAMP, &one, sizeof one));
  RESULT(setsockopt(rx, IPPROTO_IP, IP_PKTINFO, &one, sizeof one));
  RESULT(setsockopt(rx, IPPROTO_IP, IP_RECVTTL, &one, sizeof one));
  RESULT(setsockopt(rx, IPPROTO_IP, IP_RECVTOS, &one, sizeof one));
  RESULT(setsockopt(rx, IPPROTO_IP, IP_RECVORIGDSTADDR, &one, sizeof one));
  int ttl = 7, tos = 4;
  setsockopt(tx, IPPROTO_IP, IP_TTL, &ttl, sizeof ttl);
  setsockopt(tx, IPPROTO_IP, IP_TOS, &tos, sizeof tos);
  RESULT(sendto(tx, "first", 5, 0, (struct sockaddr *)&a, sizeof a));
  packet(rx);
  // A datagram's own TTL and type of service.
  union { char bytes[CMSG_SPACE(sizeof(int))]; struct cmsghdr align; } control = { { 0 } };
  struct iovec iov = { "second", 6 };
  struct msghdr m = { 0 };
  m.msg_name = &a;
  m.msg_namelen = sizeof a;
  m.msg_iov = &iov;
  m.msg_iovlen = 1;
  m.msg_control = control.bytes;
  m.msg_controllen = sizeof control.bytes;
  struct cmsghdr *c = CMSG_FIRSTHDR(&m);
  c->cmsg_level = IPPROTO_IP;
  c->cmsg_type = IP_TTL;
  c->cmsg_len = CMSG_LEN(sizeof(int));
  ttl = 3;
  memcpy(CMSG_DATA(c), &ttl, sizeof ttl);
  RESULT(sendmsg(tx, &m, 0));
  packet(rx);
  setsockopt(rx, SOL_SOCKET, SO_TIMESTAMP, &zero, sizeof zero);
  setsockopt(rx, IPPROTO_IP, IP_PKTINFO, &zero, sizeof zero);
  setsockopt(rx, IPPROTO_IP, IP_RECVTTL, &zero, sizeof zero);
  setsockopt(rx, IPPROTO_IP, IP_RECVTOS, &zero, sizeof zero);
  setsockopt(rx, IPPROTO_IP, IP_RECVORIGDSTADDR, &zero, sizeof zero);

  // sendmmsg and recvmmsg.
  struct mmsghdr out[3] = { 0 };
  struct iovec parts[3] = { { "aa", 2 }, { "bbbb", 4 }, { "c", 1 } };
  for (int i = 0; i < 3; i++) {
    out[i].msg_hdr.msg_name = &a;
    out[i].msg_hdr.msg_namelen = sizeof a;
    out[i].msg_hdr.msg_iov = &parts[i];
    out[i].msg_hdr.msg_iovlen = 1;
  }
  RESULT(sendmmsg(tx, out, 3, 0));
  printf("lengths %u %u %u\n", out[0].msg_len, out[1].msg_len, out[2].msg_len);
  struct mmsghdr in[4] = { 0 };
  char room[4][16];
  struct iovec into[4];
  struct sockaddr_in froms[4];
  for (int i = 0; i < 4; i++) {
    into[i] = (struct iovec){ room[i], sizeof room[i] };
    in[i].msg_hdr.msg_name = &froms[i];
    in[i].msg_hdr.msg_namelen = sizeof froms[i];
    in[i].msg_hdr.msg_iov = &into[i];
    in[i].msg_hdr.msg_iovlen = 1;
  }
  RESULT(recvmmsg(rx, in, 4, MSG_WAITFORONE, 0));
  printf("got %u %u %u from the sender %d\n", in[0].msg_len, in[1].msg_len, in[2].msg_len, froms[0].sin_port == b.sin_port);
  struct timespec limit = { 0, 1 };
  sendto(tx, "t", 1, 0, (struct sockaddr *)&a, sizeof a);
  sendto(tx, "u", 1, 0, (struct sockaddr *)&a, sizeof a);
  RESULT(recvmmsg(rx, in, 4, 0, &limit));
  RESULT(recvmmsg(rx, in, 4, MSG_DONTWAIT, 0));
  RESULT(recv(rx, room[0], 4, MSG_DONTWAIT));
  RESULT(recv(rx, room[0], 4, MSG_ERRQUEUE));
  // Truncation and peeking.
  char small[4];
  sendto(tx, "0123456789", 10, 0, (struct sockaddr *)&a, sizeof a);
  RESULT(recv(rx, small, 4, MSG_PEEK | MSG_TRUNC));
  RESULT(recv(rx, small, 4, MSG_PEEK));
  struct iovec s = { small, 4 };
  struct msghdr t = { 0 };
  t.msg_iov = &s;
  t.msg_iovlen = 1;
  long got = recvmsg(rx, &t, 0);
  printf("truncated %ld flag %d\n", got, !!(t.msg_flags & MSG_TRUNC));
  // Corked and segmented.
  RESULT(setsockopt(tx, IPPROTO_UDP, UDP_CORK, &one, sizeof one));
  connect(tx, (struct sockaddr *)&a, sizeof a);
  send(tx, "co", 2, 0);
  send(tx, "rk", 2, 0);
  RESULT(recv(rx, room[0], 16, MSG_DONTWAIT));
  RESULT(setsockopt(tx, IPPROTO_UDP, UDP_CORK, &zero, sizeof zero));
  RESULT(recv(rx, room[0], 16, 0));
  send(tx, "mo", 2, MSG_MORE);
  send(tx, "re", 2, 0);
  RESULT(recv(rx, room[0], 16, 0));
  int segment = 3;
  RESULT(setsockopt(tx, IPPROTO_UDP, UDP_SEGMENT, &segment, sizeof segment));
  RESULT(send(tx, "abcdefgh", 8, 0));
  RESULT(recv(rx, room[0], 16, 0));
  RESULT(recv(rx, room[0], 16, 0));
  RESULT(recv(rx, room[0], 16, 0));

  // TCP over loopback.
  int server = socket(AF_INET, SOCK_STREAM, 0);
  struct sockaddr_in listening = here(0);
  socklen_t n = sizeof listening;
  setsockopt(server, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  bind(server, (struct sockaddr *)&listening, n);
  getsockname(server, (struct sockaddr *)&listening, &n);
  listen(server, 4);
  struct tcp_info info;
  socklen_t size = sizeof info;
  getsockopt(server, IPPROTO_TCP, TCP_INFO, &info, &size);
  printf("listening state %d\n", info.tcpi_state);
  int client = socket(AF_INET, SOCK_STREAM, 0);
  RESULT(connect(client, (struct sockaddr *)&listening, sizeof listening));
  int conn = accept(server, 0, 0);
  size = sizeof info;
  getsockopt(client, IPPROTO_TCP, TCP_INFO, &info, &size);
  printf("established %d rtt %d\n", info.tcpi_state, info.tcpi_rtt > 0);
  int low = 6;
  RESULT(setsockopt(conn, SOL_SOCKET, SO_RCVLOWAT, &low, sizeof low));
  send(client, "abc", 3, 0);
  struct timeval wait = { 0, 200000 };
  setsockopt(conn, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof wait);
  char text[32] = { 0 };
  RESULT(recv(conn, text, sizeof text, MSG_DONTWAIT));
  send(client, "defgh", 5, 0);
  usleep(100000);
  RESULT(recv(conn, text, sizeof text, 0));
  int off = 2;
  RESULT(setsockopt(conn, SOL_SOCKET, SO_PEEK_OFF, &off, sizeof off));
  send(client, "01234567", 8, 0);
  usleep(100000);
  memset(text, 0, sizeof text);
  RESULT(recv(conn, text, 3, MSG_PEEK));
  printf("peeked %s\n", text);
  RESULT(recv(conn, text, 3, MSG_PEEK));
  printf("peeked %s\n", text);
  RESULT(recv(conn, text, 4, 0));
  printf("read %.4s\n", text);
  RESULT(send(conn, "m", 1, MSG_MORE | MSG_NOSIGNAL));
  RESULT(recv(client, text, 1, MSG_WAITALL));
  RESULT(shutdown(conn, SHUT_WR));
  RESULT(recv(client, text, 1, 0));
  RESULT(send(conn, "x", 1, MSG_NOSIGNAL));
  close(conn);
  usleep(100000);
  send(client, "y", 1, 0);
  usleep(100000);
  errno = 0;
  long late = send(client, "z", 1, MSG_NOSIGNAL);
  printf("after the peer left: %s\n", late < 0 ? (errno == EPIPE || errno == ECONNRESET ? "broken" : err()) : "ok");
  return 0;
}

// ---- netlink ----
// NETLINK_ROUTE as programs ask it: a dump of links and of addresses, and a single link by its index.

static int dump(int fd, int type, int family) {
  struct { struct nlmsghdr h; struct rtgenmsg g; } request;
  memset(&request, 0, sizeof request);
  request.h.nlmsg_len = NLMSG_LENGTH(sizeof request.g);
  request.h.nlmsg_type = type;
  request.h.nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP;
  request.h.nlmsg_seq = 41;
  request.g.rtgen_family = family;
  struct sockaddr_nl kernel = { 0 };
  kernel.nl_family = AF_NETLINK;
  return sendto(fd, &request, request.h.nlmsg_len, 0, (struct sockaddr *)&kernel, sizeof kernel) < 0;
}

static int main_netlink(void) {
  int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, NETLINK_ROUTE);
  struct sockaddr_nl own = { 0 };
  own.nl_family = AF_NETLINK;
  RESULT(bind(fd, (struct sockaddr *)&own, sizeof own));
  socklen_t n = sizeof own;
  getsockname(fd, (struct sockaddr *)&own, &n);
  printf("port id %d length %d\n", own.nl_pid != 0, (int)n);
  static const int kinds[2] = { RTM_GETLINK, RTM_GETADDR };
  for (int k = 0; k < 2; k++) {
    dump(fd, kinds[k], AF_UNSPEC);
    int done = 0, lo = 0, loopback4 = 0, more = 0;
    while (!done) {
      long size = recv(fd, 0, 0, MSG_PEEK | MSG_TRUNC);
      if (size <= 0) { printf("recv %s\n", err()); return 1; }
      char *buffer = malloc(size);
      int got = recv(fd, buffer, size, 0);
      for (struct nlmsghdr *h = (struct nlmsghdr *)buffer; NLMSG_OK(h, got); h = NLMSG_NEXT(h, got)) {
        if (h->nlmsg_type == NLMSG_DONE) { done = 1; break; }
        if (h->nlmsg_type == NLMSG_ERROR) { printf("error\n"); return 1; }
        more += h->nlmsg_seq == 41 && (h->nlmsg_flags & NLM_F_MULTI) && h->nlmsg_pid == own.nl_pid;
        if (h->nlmsg_type == RTM_NEWLINK) {
          struct ifinfomsg *info = NLMSG_DATA(h);
          int room = IFLA_PAYLOAD(h);
          for (struct rtattr *a = IFLA_RTA(info); RTA_OK(a, room); a = RTA_NEXT(a, room))
            if (a->rta_type == IFLA_IFNAME && !strcmp(RTA_DATA(a), "lo"))
              lo = info->ifi_index == 1 && (info->ifi_flags & 0x8) != 0 && info->ifi_type == 772;
        } else if (h->nlmsg_type == RTM_NEWADDR) {
          struct ifaddrmsg *info = NLMSG_DATA(h);
          int room = IFA_PAYLOAD(h);
          for (struct rtattr *a = IFA_RTA(info); RTA_OK(a, room); a = RTA_NEXT(a, room)) {
            if (info->ifa_family == AF_INET && a->rta_type == IFA_LOCAL) {
              unsigned char *b = RTA_DATA(a);
              loopback4 |= b[0] == 127 && info->ifa_prefixlen == 8 && info->ifa_index == 1 && info->ifa_scope == RT_SCOPE_HOST;
            }
          }
        }
      }
      free(buffer);
    }
    if (k == 0) printf("links: lo %d, several %d\n", lo, more > 0);
    else printf("addresses: loopback %d, several %d\n", loopback4, more > 0);
  }
  // A family with no dump of its own, as libtorrent asks with, is every family.
  dump(fd, RTM_GETADDR, AF_PACKET);
  int packet = 0;
  for (int done = 0; !done;) {
    char every[32768];
    int got = recv(fd, every, sizeof every, 0);
    if (got <= 0) break;
    for (struct nlmsghdr *h = (struct nlmsghdr *)every; NLMSG_OK(h, got); h = NLMSG_NEXT(h, got)) {
      if (h->nlmsg_type == NLMSG_DONE || h->nlmsg_type == NLMSG_ERROR) { done = 1; break; }
      packet += h->nlmsg_type == RTM_NEWADDR;
    }
  }
  printf("addresses asked as AF_PACKET: %d\n", packet > 0);
  struct { struct nlmsghdr h; struct ifinfomsg i; } one = { 0 };
  one.h.nlmsg_len = sizeof one;
  one.h.nlmsg_type = RTM_GETLINK;
  one.h.nlmsg_flags = NLM_F_REQUEST;
  one.i.ifi_index = 1;
  RESULT(send(fd, &one, sizeof one, 0) > 0);
  char answer[4096];
  long got = recv(fd, answer, sizeof answer, 0);
  struct nlmsghdr *h = (struct nlmsghdr *)answer;
  printf("one link %d type %d\n", got > 0, h->nlmsg_type == RTM_NEWLINK);
  one.i.ifi_index = 999;
  send(fd, &one, sizeof one, 0);
  got = recv(fd, answer, sizeof answer, 0);
  struct nlmsgerr *error = NLMSG_DATA(h);
  printf("no such link %d %d\n", h->nlmsg_type == NLMSG_ERROR, error->error == -ENODEV);
  RESULT(socket(AF_NETLINK, SOCK_STREAM, 0));
  int uevent = socket(AF_NETLINK, SOCK_DGRAM, 15);
  struct sockaddr_nl group = { 0 };
  group.nl_family = AF_NETLINK;
  group.nl_groups = 1;
  RESULT(bind(uevent, (struct sockaddr *)&group, sizeof group));
  RESULT(recv(uevent, answer, sizeof answer, MSG_DONTWAIT));
  return 0;
}

// ---- interfaces ----
// The interfaces as ioctl and getifaddrs tell them. Every computer has lo; what else it has differs.

static int main_interfaces(void) {
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  struct ifreq r;
  memset(&r, 0, sizeof r);
  strcpy(r.ifr_name, "lo");
  RESULT(ioctl(fd, SIOCGIFINDEX, &r));
  printf("index %d\n", r.ifr_ifindex);
  RESULT(ioctl(fd, SIOCGIFFLAGS, &r));
  printf("up %d loopback %d running %d\n", !!(r.ifr_flags & IFF_UP), !!(r.ifr_flags & IFF_LOOPBACK), !!(r.ifr_flags & IFF_RUNNING));
  RESULT(ioctl(fd, SIOCGIFADDR, &r));
  printf("address %s family %d\n", inet_ntoa(((struct sockaddr_in *)&r.ifr_addr)->sin_addr), r.ifr_addr.sa_family == AF_INET);
  RESULT(ioctl(fd, SIOCGIFNETMASK, &r));
  printf("netmask %s\n", inet_ntoa(((struct sockaddr_in *)&r.ifr_netmask)->sin_addr));
  RESULT(ioctl(fd, SIOCGIFMTU, &r));
  printf("mtu %d\n", r.ifr_mtu);
  RESULT(ioctl(fd, SIOCGIFHWADDR, &r));
  printf("loopback hardware %d %d\n", r.ifr_hwaddr.sa_family, r.ifr_hwaddr.sa_data[0]);
  memset(&r, 0, sizeof r);
  r.ifr_ifindex = 1;
  RESULT(ioctl(fd, SIOCGIFNAME, &r));
  printf("name %s\n", r.ifr_name);
  strcpy(r.ifr_name, "nothing0");
  RESULT(ioctl(fd, SIOCGIFINDEX, &r));
  struct ifreq table[16];
  struct ifconf conf;
  conf.ifc_len = sizeof table;
  conf.ifc_req = table;
  RESULT(ioctl(fd, SIOCGIFCONF, &conf));
  int lo = 0;
  for (unsigned i = 0; i < conf.ifc_len / sizeof *table; i++) lo |= !strcmp(table[i].ifr_name, "lo");
  printf("conf lists lo %d, whole records %d\n", lo, conf.ifc_len % (int)sizeof *table == 0);
  conf.ifc_buf = 0;
  RESULT(ioctl(fd, SIOCGIFCONF, &conf));
  printf("size needed %d\n", conf.ifc_len > 0);
  int n = -1;
  RESULT(ioctl(fd, SIOCOUTQ, &n));
  printf("unsent %d\n", n);
  RESULT(ioctl(fd, SIOCATMARK, &n) < 0);
  RESULT(ioctl(1000, SIOCGIFFLAGS, &r));
  int pipes[2];
  pipe(pipes);
  RESULT(ioctl(pipes[0], SIOCGIFFLAGS, &r));
  printf("if_nametoindex %u %u\n", if_nametoindex("lo"), if_nametoindex("nothing0"));
  char name[IF_NAMESIZE] = "";
  printf("if_indextoname %s\n", if_indextoname(1, name) ? name : err());
  struct if_nameindex *all = if_nameindex();
  printf("nameindex first %u %s\n", all[0].if_index, all[0].if_name);
  if_freenameindex(all);
  struct ifaddrs *list;
  RESULT(getifaddrs(&list));
  int v4 = 0;
  for (struct ifaddrs *i = list; i; i = i->ifa_next)
    if (i->ifa_addr && i->ifa_addr->sa_family == AF_INET && !strcmp(i->ifa_name, "lo"))
      v4 = ((struct sockaddr_in *)i->ifa_netmask)->sin_addr.s_addr == htonl(0xff000000) && (i->ifa_flags & IFF_LOOPBACK) && (i->ifa_flags & IFF_UP);
  printf("getifaddrs lo %d\n", v4);
  freeifaddrs(list);
  return 0;
}

int main(int argc, char **argv) {
  if (argc < 2) return 64;
  if (!strcmp(argv[1], "unix")) return main_unix();
  if (!strcmp(argv[1], "control")) return main_control();
  if (!strcmp(argv[1], "options")) return main_options();
  if (!strcmp(argv[1], "datagrams")) return main_datagrams();
  if (!strcmp(argv[1], "netlink")) return main_netlink();
  if (!strcmp(argv[1], "interfaces")) return main_interfaces();
  return 64;
}
