// builds: exceptions
// What a program is told its input is, and whether it can seek there: the two must agree, as they do on Linux.
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

int main(void) {
	struct stat st;
	int told = fstat(0, &st) == 0 && S_ISREG(st.st_mode);
	int seeks = lseek(0, 0, SEEK_CUR) >= 0;
	printf("%s\n", told && !seeks ? "a file that cannot seek" : "consistent");
	return 0;
}
