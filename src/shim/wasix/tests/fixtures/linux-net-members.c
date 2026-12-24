// What a program sees of the newer members of orivon.net: a group heard from outside, the port its peer sees, a
// server on one address, a reset on a zero linger, and a resolver.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#define GROUP "239.7.7.9"

static struct sockaddr_in at(const char *address, int port)
{
	struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(port), .sin_addr.s_addr = inet_addr(address) };
	return a;
}

// Joins the group on the port, says so, echoes one datagram to its sender and then sends one to the group.
static int group(int port)
{
	int fd = socket(AF_INET, SOCK_DGRAM, 0), one = 1;
	setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
	struct sockaddr_in any = at("0.0.0.0", port), from, to = at(GROUP, port + 1);
	if (bind(fd, (void *)&any, sizeof any)) { printf("bind %d\n", errno); return 1; }
	struct ip_mreq m = { .imr_multiaddr.s_addr = inet_addr(GROUP) };
	if (setsockopt(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &m, sizeof m)) {
		printf("join %s\n", errno == ENODEV ? "ENODEV" : strerror(errno));
		return 0;
	}
	puts("joined");
	fflush(stdout);
	struct pollfd p = { .fd = fd, .events = POLLIN };
	if (poll(&p, 1, 5000) <= 0) { puts("nothing came"); return 1; }
	char got[64];
	socklen_t length = sizeof from;
	ssize_t n = recvfrom(fd, got, sizeof got - 1, 0, (void *)&from, &length);
	got[n] = 0;
	printf("got %s\n", got);
	unsigned char ttl = 3;
	setsockopt(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, 1);
	printf("sent %zd\n", sendto(fd, "from the program", 16, 0, (void *)&to, sizeof to));
	fflush(stdout);
	usleep(300000);
	printf("echo of its own %s\n", poll(&p, 1, 200) > 0 ? "heard again" : "once");
	return 0;
}

// Connects from a port of its own, then ends the connection with a reset.
static int dial(int port, int from, int linger)
{
	int fd = socket(AF_INET, SOCK_STREAM, 0), one = 1;
	setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
	struct sockaddr_in mine = at("127.0.0.1", from), peer = at("127.0.0.1", port), got;
	if (bind(fd, (void *)&mine, sizeof mine)) { printf("bind %d\n", errno); return 1; }
	if (connect(fd, (void *)&peer, sizeof peer)) { printf("connect %s\n", strerror(errno)); return 1; }
	socklen_t length = sizeof got;
	getsockname(fd, (void *)&got, &length);
	printf("from the port asked %d\n", ntohs(got.sin_port) == from);
	if (linger) {
		struct linger zero = { .l_onoff = 1, .l_linger = 0 };
		setsockopt(fd, SOL_SOCKET, SO_LINGER, &zero, sizeof zero);
	}
	send(fd, "x", 1, 0);
	usleep(200000);
	close(fd);
	usleep(200000);
	return 0;
}

// Listens on one address and answers one connection with the address it came in by.
static int serve(const char *address, int port)
{
	int fd = socket(AF_INET, SOCK_STREAM, 0), one = 1;
	struct sockaddr_in mine = at(address, port), got;
	setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
	if (bind(fd, (void *)&mine, sizeof mine)) { printf("bind %s\n", strerror(errno)); return 1; }
	if (listen(fd, 4)) { printf("listen %s\n", strerror(errno)); return 1; }
	puts("listening");
	fflush(stdout);
	int c = accept(fd, 0, 0);
	socklen_t length = sizeof got;
	getsockname(c, (void *)&got, &length);
	const char *text = inet_ntoa(got.sin_addr);
	send(c, text, strlen(text), 0);
	close(c);
	return 0;
}

int main(int argc, char **argv)
{
	if (!strcmp(argv[1], "group")) return group(atoi(argv[2]));
	if (!strcmp(argv[1], "dial")) return dial(atoi(argv[2]), atoi(argv[3]), atoi(argv[4]));
	return serve(argv[2], atoi(argv[3]));
}
