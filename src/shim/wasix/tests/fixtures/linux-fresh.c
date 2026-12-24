// builds: asyncify
// What programs tried as they come asked of the host.
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    // A program that watches the one that started it asks with signal 0.
    printf("parent %d\n", kill(getppid(), 0) == 0);
    printf("signalled %d\n", kill(getppid(), SIGUSR1) == -1 && errno == EPERM);
    fflush(stdout);
    if (fork() == 0) {
        printf("child's parent %d\n", kill(getppid(), 0) == 0);
        return 0;
    }
    wait(0);
    return 0;
}
