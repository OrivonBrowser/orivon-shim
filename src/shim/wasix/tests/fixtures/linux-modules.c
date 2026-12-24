// builds: exceptions dynamic shared:one
// What a program asks about itself and of memory: under -DLIB_one the library the dynamic build loads. One line a fact, so a
// test names the one that is wrong.

#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <link.h>
#include <malloc.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>

#if defined(LIB_one)

__thread int local_counter = 10;
int shared_value = 5;
int twice(int x) { return 2 * x; }
size_t next_length(const char *text) {
  size_t (*next)(const char *) = (size_t (*)(const char *))dlsym(RTLD_NEXT, "strlen");
  return next ? next(text) : 0;
}

#elif !defined(__PIC__)

static jmp_buf out;
static sigjmp_buf marked;
static ucontext_t back, task;
static void leave(void) { longjmp(out, 3); }
static void say(int n) { printf("context: %d\n", n); }

int main(void) {
  setvbuf(stdout, 0, _IONBF, 0);
  size_t page = sysconf(_SC_PAGESIZE);
  unsigned char *big = mmap(0, 32 * page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
  printf("reserve: %d\n", big != MAP_FAILED);
  printf("commit: %d\n", mprotect(big, 4 * page, PROT_READ | PROT_WRITE));
  big[0] = 7;
  printf("fixed: %d\n", mmap(big + 4 * page, page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0) == big + 4 * page);
  memset(big + 4 * page, 9, page);
  printf("dontneed: %d %d\n", madvise(big + 4 * page, page, MADV_DONTNEED), big[4 * page]);
  unsigned char *moved = mremap(mmap(0, page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0), page, 4 * page, MREMAP_MAYMOVE);
  printf("mremap: %d\n", moved != MAP_FAILED);
  printf("locks: %d %d\n", mlock(big, page), mlockall(MCL_CURRENT));
  char *start = sbrk(0), *got = sbrk(10);
  printf("sbrk: %d %d\n", got == start, (char *)sbrk(0) == start + 10);
  struct mallinfo2 before = mallinfo2();
  void *volatile held = malloc(1 << 20);
  printf("mallinfo: %d\n", mallinfo2().uordblks >= before.uordblks + (1 << 20));
  free(held);

  static char stack[64 * 1024];
  volatile int done = 0;
  getcontext(&task);
  task.uc_stack.ss_sp = stack;
  task.uc_stack.ss_size = sizeof stack;
  task.uc_link = &back;
  makecontext(&task, (void (*)())say, 1, 42);
  getcontext(&back);
  if (!done) { done = 1; swapcontext(&back, &task); }
  puts("context: returned");

  int jumped = setjmp(out);
  if (!jumped) leave();
  printf("longjmp: %d\n", jumped);
  sigset_t set;
  sigemptyset(&set);
  sigaddset(&set, SIGUSR1);
  if (!sigsetjmp(marked, 1)) { sigprocmask(SIG_BLOCK, &set, 0); siglongjmp(marked, 1); }
  sigprocmask(SIG_SETMASK, 0, &set);
  printf("siglongjmp restores: %d\n", !sigismember(&set, SIGUSR1));
  return 0;
}

#else

int in_main(void) { return 3; }
static int count(struct dl_phdr_info *info, size_t size, void *data) { ++*(int *)data; return 0; }

int main(void) {
  setvbuf(stdout, 0, _IONBF, 0);
  void *one = dlopen("./one.so", RTLD_NOW | RTLD_GLOBAL);
  if (!one) { puts(dlerror()); return 1; }
  int (*twice)(int) = (int (*)(int))dlsym(one, "twice");
  Dl_info info;
  printf("dladdr library: %d %s\n", dladdr((void *)twice, &info) != 0, info.dli_sname ? info.dli_sname : "(none)");
  printf("dladdr data: %d %s\n", dladdr(dlsym(one, "shared_value"), &info) != 0, info.dli_sname ? info.dli_sname : "(none)");
  printf("dladdr program: %d %s\n", dladdr((void *)in_main, &info) != 0, info.dli_sname ? info.dli_sname : "(none)");
  printf("dladdr heap: %d\n", dladdr(malloc(8), &info));
  printf("same address: %d\n", dlsym(dlopen(0, RTLD_NOW), "in_main") == (void *)in_main);
  int modules = 0;
  dl_iterate_phdr(count, &modules);
  printf("modules: %d\n", modules);
  struct link_map *map = 0;
  int failed = dlinfo(one, RTLD_DI_LINKMAP, &map);
  printf("link map: %d %s\n", failed, map ? map->l_name : "(none)");
  printf("next: %d\n", (int)((size_t (*)(const char *))dlsym(one, "next_length"))("four"));
  printf("libc by name: %d\n", dlsym(dlopen("libc.so.6", RTLD_NOW), "strlen") != 0);
  /* The headers send open() to a name of its own: asked by name, that is the one. */
  printf("open by name: %d\n", dlsym(RTLD_DEFAULT, "open") == (void *)open);
  return 0;
}

#endif
