// builds: asyncify
// Small answers that differed from Linux: a signal's core bit, the scheduling attributes, a /proc folder as a pidfd, an
// O_PATH descriptor, the entropy count, and a corked stream. Prints what Linux prints.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/random.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static void core(void) {
  struct rlimit limit;
  getrlimit(RLIMIT_CORE, &limit);
  limit.rlim_cur = limit.rlim_max;
  setrlimit(RLIMIT_CORE, &limit);
  pid_t child = fork();
  if (child == 0) {
    raise(SIGQUIT);
    _exit(0);
  }
  int status = 0;
  waitpid(child, &status, 0);
  printf("core %d\n", WCOREDUMP(status) != 0);
}

static void attributes(void) {
  struct { uint32_t size, policy; uint64_t flags; int32_t nice; uint32_t priority; uint64_t runtime, deadline, period; } attr = {0};
  long read = syscall(SYS_sched_getattr, 0, &attr, sizeof attr, 0);
  printf("attributes %ld, policy %u\n", read, attr.policy);
}

static void folder(void) {
  pid_t child = fork();
  if (child == 0) for (;;) pause();
  char path[32];
  snprintf(path, sizeof path, "/proc/%d", (int)child);
  int fd = open(path, O_DIRECTORY);
  long sent = syscall(SYS_pidfd_send_signal, fd, SIGTERM, 0, 0);
  int status = 0;
  waitpid(child, &status, 0);
  errno = 0;
  long again = syscall(SYS_pidfd_send_signal, fd, 0, 0, 0);
  printf("pidfd %ld, ended by it %d, then %ld ESRCH %d\n", sent, WTERMSIG(status) == SIGTERM, again, errno == ESRCH);
}

static void only_names(void) {
  int fd = open("/dev/null", O_PATH), count = 0;
  long asked = ioctl(fd, FIONREAD, &count);
  printf("O_PATH %ld EBADF %d\n", asked, errno == EBADF);
  int random = open("/dev/urandom", O_RDONLY);
  long r = ioctl(random, RNDGETENTCNT, &count);
  printf("entropy %ld %d\n", r, count);
}

static void corked(void) {
  struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  socklen_t size = sizeof at;
  int server = socket(AF_INET, SOCK_STREAM, 0);
  bind(server, (struct sockaddr *)&at, sizeof at);
  listen(server, 1);
  getsockname(server, (struct sockaddr *)&at, &size);
  int client = socket(AF_INET, SOCK_STREAM, 0);
  connect(client, (struct sockaddr *)&at, sizeof at);
  int peer = accept(server, 0, 0);
  char got[16];
  send(client, "one ", 4, MSG_MORE);
  usleep(20000);
  printf("held %d\n", recv(peer, got, sizeof got, MSG_DONTWAIT) < 0);
  send(client, "two", 3, 0);
  usleep(20000);
  ssize_t n = recv(peer, got, sizeof got, MSG_DONTWAIT);
  printf("then %.*s\n", (int)(n > 0 ? n : 0), got);
}

int main(void) {
  core();
  attributes();
  folder();
  only_names();
  corked();
  return 0;
}
