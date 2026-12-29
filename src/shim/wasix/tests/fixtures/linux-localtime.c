// The machine's time zone has a name to a program that asks as ICU does: /etc/localtime is a link into /usr/share/zoneinfo.
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static size_t slurp(const char *path, char *to, size_t most) {
	FILE *f = fopen(path, "rb");
	if (!f) return 0;
	size_t n = fread(to, 1, most, f);
	fclose(f);
	return n;
}

int main(void) {
	struct stat st;
	char path[PATH_MAX], target[PATH_MAX];
	static char a[1 << 16], b[1 << 16];
	int got = lstat("/etc/localtime", &st);
	printf("lstat: %d link %d\n", got, S_ISLNK(st.st_mode));
	got = stat("/etc/localtime", &st);
	printf("stat: %d file %d\n", got, S_ISREG(st.st_mode));
	ssize_t n = readlink("/etc/localtime", target, sizeof target - 1);
	target[n < 0 ? 0 : n] = 0;
	printf("readlink: %d\n", strstr(target, "/usr/share/zoneinfo/") != 0);
	char *real = realpath("/etc/localtime", path);
	printf("realpath: %d\n", real && !strncmp(real, "/usr/share/zoneinfo/", 20));
	size_t one = slurp("/etc/localtime", a, sizeof a), two = real ? slurp(real, b, sizeof b) : 0;
	printf("the same file: %d\n", one > 0 && one == two && !memcmp(a, b, one));
	return 0;
}
