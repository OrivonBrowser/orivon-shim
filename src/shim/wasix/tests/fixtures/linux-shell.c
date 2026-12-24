// system, popen, wordexp, a script and the font, where the site ships no shell (fixtures of linux-shell.test.ts).
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <wordexp.h>

int main(int argc, char **argv)
{
	char line[256];
	// Asked with "system", only the first part runs: what a site without the files answers.
	int status = system("echo from the shell; ls /bin | grep -x -e sh -e ls");
	printf("system %d\n", WEXITSTATUS(status));
	if (argc > 1 && !strcmp(argv[1], "system")) return 0;

	FILE *p = popen("printf 'b\\na\\n' | sort", "r");
	while (fgets(line, sizeof line, p)) printf("popen %s", line);
	pclose(p);

	wordexp_t we = { 0 };
	setenv("WHO", "one two", 1);
	int r = wordexp("$WHO $((2+3))", &we, 0);
	printf("wordexp %d", r);
	for (size_t i = 0; !r && i < we.we_wordc; i++) printf(" [%s]", we.we_wordv[i]);
	printf("\n");

	FILE *f = fopen("/tmp/script", "w");
	fputs("#!/usr/bin/env sh\necho script $1\n", f);
	fclose(f);
	chmod("/tmp/script", 0755);
	fflush(stdout);
	system("/tmp/script ran");

	// toybox's own exit handler is called with a signal number it does not declare.
	fflush(stdout);
	system("cd /tmp && dd if=/dev/zero of=big seek=10k count=1 2>/dev/null && echo dd $(wc -c < big)");

	struct stat st;
	printf("font %d\n", !stat("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", &st) && st.st_size > 100000);
	printf("fonts.conf %d\n", !access("/etc/fonts/fonts.conf", R_OK));
	printf("env %d\n", !access("/usr/bin/env", X_OK));
	return 0;
}
