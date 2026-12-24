// builds: exceptions
// What the host makes up: /proc, /sys, /etc and the zones, and what the C library asks of the computer.
#include <errno.h>
#include <fcntl.h>
#include <pwd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/sysinfo.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>

static char buf[1 << 17];

static const char *slurp(const char *path)
{
	int fd = open(path, O_RDONLY), n = 0, got;
	if (fd < 0) return "(absent)\n";
	while (n < sizeof buf - 1 && (got = read(fd, buf + n, sizeof buf - 1 - n)) > 0) n += got;
	close(fd);
	buf[n] = 0;
	return buf;
}

static int count(const char *path, const char *start)
{
	const char *line = slurp(path);
	int n = 0;
	while (line && *line) {
		if (!strncmp(line, start, strlen(start))) n++;
		line = strchr(line, '\n');
		if (line) line++;
	}
	return n;
}

int main(void)
{
	struct utsname u;
	uname(&u);
	printf("uname: %s %s %s\n", u.sysname, u.nodename, u.machine);
	struct sysinfo si;
	sysinfo(&si);
	printf("memory: %llu MiB, %ld pages\n", (unsigned long long)si.totalram * si.mem_unit >> 20, sysconf(_SC_PHYS_PAGES));
	printf("processors: %ld, in cpuinfo %d, in stat %d\n", sysconf(_SC_NPROCESSORS_ONLN), count("/proc/cpuinfo", "processor"), count("/proc/stat", "cpu") - 1);
	printf("sys: %s", slurp("/sys/devices/system/cpu/online"));
	printf("meminfo: %d\n", strstr(slurp("/proc/meminfo"), "MemTotal:        2097152 kB") != 0);
	printf("zone: %s", slurp("/etc/timezone"));
	time_t jul = 1752580800;
	char out[64];
	strftime(out, sizeof out, "%F %T %Z %z", localtime(&jul));
	printf("local: %s\n", out);
	setenv("TZ", "America/New_York", 1);
	strftime(out, sizeof out, "%F %T %Z %z", localtime(&jul));
	printf("named: %s\n", out);
	struct passwd *me = getpwuid(getuid());
	printf("user: %s %d\n", me->pw_name, me->pw_dir[0] == '/');
	printf("os: %d\n", strstr(slurp("/etc/os-release"), "ID=orivon\n") != 0);
	printf("status: %d\n", strstr(slurp("/proc/self/status"), "State:\tR (running)\n") != 0);
	char link[64] = {0};
	readlink("/proc/self", link, sizeof link - 1);
	printf("self: %d\n", atoi(link) == getpid());
	printf("certificates: %d\n", strstr(slurp("/etc/ssl/certs/ca-certificates.crt"), "BEGIN CERTIFICATE") != 0);
	printf("terminfo: %d\n", access("/usr/share/terminfo/x/xterm-256color", R_OK));
	printf("shadow: %d\n", open("/etc/shadow", O_RDONLY) < 0 && errno == EACCES);
	printf("hosts: %s", slurp("/etc/hosts"));
	printf("cpumap: %s", slurp("/sys/devices/system/node/node0/cpumap"));
	printf("memory block: %s", slurp("/sys/devices/system/memory/block_size_bytes"));
	printf("memory15: %s", slurp("/sys/devices/system/memory/memory15/state"));
	printf("memory16: %s", slurp("/sys/devices/system/memory/memory16/state"));
	printf("vmstat: %d\n", strstr(slurp("/proc/vmstat"), "nr_free_pages ") != 0);
	printf("slabinfo: %d\n", open("/proc/slabinfo", O_RDONLY) < 0 && errno == EACCES);
	printf("smaps: %d\n", strstr(slurp("/proc/self/smaps"), "Private_Dirty:") != 0);
	int held = open("/tmp/held", O_CREAT | O_RDWR, 0600);
	struct flock range = { .l_type = F_WRLCK, .l_len = 10 };
	fcntl(held, F_SETLK, &range);
	printf("locks: %d\n", strstr(slurp("/proc/locks"), ": POSIX  ADVISORY  WRITE ") != 0);
	return 0;
}
