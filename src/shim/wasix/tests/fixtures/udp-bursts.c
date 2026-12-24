// builds: exceptions
// Many datagrams in one call, each way: sendmmsg() keeps their order, each one's address and TTL, answers how many went when the rest do not fit, and
// EAGAIN when none does; recvmmsg() hands over what waits, and says EAGAIN when nothing does. `room` is the page's: it takes nothing until it is told to.

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#define MOST 100

static char data[MOST][64];
static struct iovec iov[MOST];
static struct mmsghdr messages[MOST];
static struct sockaddr_in names[MOST];
static union { struct cmsghdr header; char room[CMSG_SPACE(sizeof(int))]; } control[MOST];

// Numbered from `first`; every third goes to port 2 and has a TTL of its own.
static void made(int first, int count, struct sockaddr_in *to) {
  memset(messages, 0, sizeof messages);
  for (int i = 0; i < count; i++) {
    iov[i] = (struct iovec){ data[i], (size_t)snprintf(data[i], sizeof data[i], "n%d", first + i) };
    names[i] = *to;
    messages[i].msg_hdr = (struct msghdr){ .msg_name = &names[i], .msg_namelen = sizeof names[i], .msg_iov = &iov[i], .msg_iovlen = 1 };
    if (i % 3 != 2) continue;
    names[i].sin_port = htons(2);
    int ttl = 30 + i;
    control[i].header = (struct cmsghdr){ .cmsg_len = CMSG_LEN(sizeof ttl), .cmsg_level = IPPROTO_IP, .cmsg_type = IP_TTL };
    memcpy(CMSG_DATA(&control[i].header), &ttl, sizeof ttl);
    messages[i].msg_hdr.msg_control = &control[i];
    messages[i].msg_hdr.msg_controllen = sizeof control[i];
  }
}

static void told(const char *what, int answer) {
  if (answer < 0) printf("%s: %s\n", what, errno == EAGAIN ? "EAGAIN" : strerror(errno));
  else printf("%s: %d\n", what, answer);
}

int main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  int fd = socket(AF_INET, SOCK_DGRAM, 0);
  struct sockaddr_in any = { .sin_family = AF_INET };
  struct sockaddr_in to = { .sin_family = AF_INET, .sin_port = htons(1) };
  to.sin_addr.s_addr = htonl(0xc0000201);
  if (fd < 0 || bind(fd, (struct sockaddr *)&any, sizeof any) != 0 || fcntl(fd, F_SETFL, O_NONBLOCK) != 0) return 2;
  int sent = 0;
  made(0, 20, &to);
  told("20 sent", sent = sendmmsg(fd, messages, 20, 0));
  made(20, MOST, &to);
  int more = sendmmsg(fd, messages, MOST, 0);
  told("as many as there is room for", more);
  sent += more;
  told("no room", sendmmsg(fd, messages, 20, 0));
  puts("full");
  struct pollfd ready = { .fd = fd, .events = POLLOUT };
  told("room again", poll(&ready, 1, 10000));
  made(sent, 5, &to);
  told("5 sent", sendmmsg(fd, messages, 5, 0));
  told("nothing waits", recvmmsg(fd, messages, 20, 0, NULL));
  puts("listening");

  int got = 0, calls = 0, right = 1;
  while (got < 50) {
    ready.events = POLLIN;
    if (poll(&ready, 1, 10000) != 1) break;
    made(0, 20, &to);
    for (int i = 0; i < 20; i++) { iov[i].iov_len = sizeof data[i]; messages[i].msg_hdr.msg_control = NULL; messages[i].msg_hdr.msg_controllen = 0; }
    int n = recvmmsg(fd, messages, 20, 0, NULL);
    if (n < 0) { told("recvmmsg", n); break; }
    calls++;
    for (int i = 0; i < n; i++) {
      char wanted[16];
      size_t length = (size_t)snprintf(wanted, sizeof wanted, "r%d", got + i);
      if (messages[i].msg_len != length || memcmp(data[i], wanted, length) != 0 || ntohs(names[i].sin_port) != 1000 + got + i) right = 0;
    }
    got += n;
  }
  printf("%d came in order: %d, in few calls: %d\n", got, right, calls <= 10);

  // What a socket that hears no more answers came from nobody.
  struct sockaddr_in from;
  socklen_t length = sizeof from;
  if (connect(fd, (struct sockaddr *)&to, sizeof to) != 0 || shutdown(fd, SHUT_RD) != 0) return 3;
  told("the end", (int)recvfrom(fd, data[0], sizeof data[0], 0, (struct sockaddr *)&from, &length));
  printf("an address of %d bytes\n", (int)length);
  return 0;
}
