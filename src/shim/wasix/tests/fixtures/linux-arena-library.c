// builds: dynamic shared:bump
// A program that shares memory and loads a library: what the library is handed in shared memory, it reaches from every
// thread, the ones started after it was loaded too.

#ifdef LIB_bump

void bump(int *at) { __atomic_add_fetch(at, 1, __ATOMIC_SEQ_CST); }

#else

#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/ipc.h>
#include <sys/shm.h>

static void (*bump)(int *);
static int *shared;

static void *in_a_thread(void *unused) {
  bump(shared);
  printf("new thread: %d\n", *shared);
  return 0;
}

int main(void) {
  int id = shmget(IPC_PRIVATE, 4096, IPC_CREAT | 0600);
  shared = shmat(id, 0, 0);
  if (shared == (void *)-1) return 2;
  void *library = dlopen("./bump.so", RTLD_NOW);
  if (library == 0) {
    printf("%s\n", dlerror());
    return 3;
  }
  bump = (void (*)(int *))dlsym(library, "bump");
  bump(shared);
  printf("first thread: %d\n", *shared);
  fflush(stdout);
  pthread_t thread;
  if (pthread_create(&thread, 0, in_a_thread, 0) != 0) return 4;
  pthread_join(thread, 0);
  return 0;
}

#endif
