// `localhost` as a program asks for it (linux-localhost.test.ts): each family and both, and what the computer's own files
// and cards say of ::1.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <netdb.h>
#include <netinet/in.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static void ask(const char *label, int family, int flags)
{
	struct addrinfo hints = { .ai_family = family, .ai_socktype = SOCK_STREAM, .ai_flags = flags }, *list, *each;
	printf("%s:", label);
	if (getaddrinfo("localhost", "80", &hints, &list)) { printf(" not found\n"); return; }
	for (each = list; each; each = each->ai_next) {
		char text[64];
		const void *address = each->ai_family == AF_INET ? (void *)&((struct sockaddr_in *)each->ai_addr)->sin_addr
			: (void *)&((struct sockaddr_in6 *)each->ai_addr)->sin6_addr;
		printf(" %s", inet_ntop(each->ai_family, address, text, sizeof text));
	}
	printf("\n");
	freeaddrinfo(list);
}

// The address a datagram socket connected to ::1 at `port` says is its own.
static void source(int port)
{
	struct sockaddr_in6 to = { .sin6_family = AF_INET6, .sin6_port = htons(port), .sin6_addr = IN6ADDR_LOOPBACK_INIT }, own;
	socklen_t length = sizeof own;
	int fd = socket(AF_INET6, SOCK_DGRAM, 0);
	char text[64] = "none";
	if (!connect(fd, (void *)&to, sizeof to) && !getsockname(fd, (void *)&own, &length)) inet_ntop(AF_INET6, &own.sin6_addr, text, sizeof text);
	printf("from, to ::1: %s\n", text);
	close(fd);
}

static void reverse(void)
{
	struct sockaddr_in6 at = { .sin6_family = AF_INET6, .sin6_addr = IN6ADDR_LOOPBACK_INIT };
	char name[256];
	if (!getnameinfo((void *)&at, sizeof at, name, sizeof name, 0, 0, 0)) printf("name of ::1: %s\n", name);
}

int main(void)
{
	ask("v4", AF_INET, 0);
	ask("v6", AF_INET6, 0);
	ask("both", AF_UNSPEC, 0);
	ask("v4 configured", AF_INET, AI_ADDRCONFIG);
	ask("v6 configured", AF_INET6, AI_ADDRCONFIG);
	ask("both configured", AF_UNSPEC, AI_ADDRCONFIG);
	source(9);
	reverse();

	struct ifaddrs *cards, *each;
	int six = 0;
	if (!getifaddrs(&cards)) for (each = cards; each; each = each->ifa_next)
		if (each->ifa_addr && each->ifa_addr->sa_family == AF_INET6 && IN6_IS_ADDR_LOOPBACK(&((struct sockaddr_in6 *)each->ifa_addr)->sin6_addr)) six = 1;
	printf("card has ::1: %d\n", six);

	char line[256];
	FILE *file = fopen("/proc/net/if_inet6", "r");
	int listed = 0;
	while (file && fgets(line, sizeof line, file)) if (!strncmp(line, "00000000000000000000000000000001 ", 33)) listed = 1;
	printf("if_inet6 has ::1: %d\n", listed);
	file = fopen("/etc/hosts", "r");
	while (file && fgets(line, sizeof line, file)) if (strstr(line, "localhost")) printf("hosts: %s", line);
	return 0;
}
