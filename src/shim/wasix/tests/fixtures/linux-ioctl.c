// The ioctl requests every file has (linux-ioctl.test.ts).
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <unistd.h>

static void waiting(const char *what, int fd) {
  int count = -1;
  errno = 0;
  if (ioctl(fd, FIONREAD, &count) == 0) printf("%s waiting: %d\n", what, count);
  else printf("%s waiting: ENOTTY %d\n", what, errno == ENOTTY);
}

static void refused(const char *what, int answer, int wanted) {
  printf("%s: %d %d\n", what, answer, errno == wanted);
}

int main(void) {
  int ends[2], pair[2], on = 1, off = 0, answer;
  char byte[16];
  if (pipe(ends) != 0 || socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) return 1;
  waiting("empty pipe", ends[0]);
  write(ends[1], "hello", 5);
  waiting("pipe", ends[0]);
  write(pair[1], "abc", 3);
  waiting("socket", pair[0]);
  int file = open("ioctl.tmp", O_RDWR | O_CREAT | O_TRUNC, 0600);
  write(file, "0123456789", 10);
  lseek(file, 4, SEEK_SET);
  waiting("file", file);
  waiting("folder", open("/", O_RDONLY | O_DIRECTORY));

  printf("FIONBIO on: %d\n", ioctl(ends[0], FIONBIO, &on));
  printf("O_NONBLOCK: %d\n", (fcntl(ends[0], F_GETFL) & O_NONBLOCK) != 0);
  read(ends[0], byte, sizeof byte);
  errno = 0;
  answer = read(ends[0], byte, sizeof byte);
  refused("empty read", answer, EAGAIN);
  printf("FIONBIO off: %d\n", ioctl(ends[0], FIONBIO, &off));
  printf("O_NONBLOCK: %d\n", (fcntl(ends[0], F_GETFL) & O_NONBLOCK) != 0);

  ioctl(ends[0], FIOCLEX);
  printf("close on exec: %d\n", fcntl(ends[0], F_GETFD) & FD_CLOEXEC);
  ioctl(ends[0], FIONCLEX);
  printf("close on exec: %d\n", fcntl(ends[0], F_GETFD) & FD_CLOEXEC);
  answer = ioctl(pair[0], FIOASYNC, &on);
  printf("FIOASYNC: %d %d\n", answer, ioctl(pair[0], FIOASYNC, &off));

  errno = 0;
  answer = ioctl(ends[0], 0x12345, &on);
  refused("unknown request", answer, ENOTTY);
  errno = 0;
  answer = ioctl(999, FIONBIO, &on);
  refused("bad descriptor", answer, EBADF);
  errno = 0;
  answer = ioctl(ends[0], FIONREAD, (int *) 0xfffffff0u);
  refused("bad pointer", answer, EFAULT);
  return 0;
}
