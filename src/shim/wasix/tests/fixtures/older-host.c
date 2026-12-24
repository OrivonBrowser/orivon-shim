// builds: exceptions asyncify dynamic
// Programs that use nothing the host gained after the first of the extra call (../older-host.test.ts): `hello`, `threads`
// and `fork`; `modules` asks about loaded modules, which such a host answers nothing of.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <link.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#ifdef __PIC__
static int counted(struct dl_phdr_info *info, size_t size, void *seen) { return ++*(int *)seen, 0; }
#endif

static void *twice(void *given) { return (void *)(2 * (long)given); }

int main(int count, char **args) {
  const char *mode = count > 1 ? args[1] : "hello";
  if (!strcmp(mode, "threads")) {
    pthread_t threads[4];
    long sum = 0;
    for (long i = 0; i < 4; i++) pthread_create(&threads[i], NULL, twice, (void *)i);
    for (int i = 0; i < 4; i++) {
      void *got;
      pthread_join(threads[i], &got);
      sum += (long)got;
    }
    printf("threads said %ld\n", sum);
  } else if (!strcmp(mode, "fork")) {
#ifndef __wasm_exception_handling__
    int status = 0;
    pid_t child = fork();
    if (child == 0) _exit(7);
    waitpid(child, &status, 0);
    printf("the child ended with %d\n", WEXITSTATUS(status));
#endif
  } else if (!strcmp(mode, "modules")) {
#ifdef __PIC__
    int seen = 0;
    Dl_info about;
    dl_iterate_phdr(counted, &seen);
    printf("modules %d, main known %d, next found %d\n", seen, dladdr((void *)main, &about), dlsym(RTLD_NEXT, "puts") != NULL);
#endif
  } else puts("ok");
  return 0;
}
