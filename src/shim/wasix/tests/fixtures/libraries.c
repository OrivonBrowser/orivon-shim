// builds: dynamic shared:one shared:two shared:needs
// The program and, under -DLIB_<name>, each library it loads: one subcommand for each thing a test looks at.

#include <dlfcn.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <wasix/closure.h>

#if defined(LIB_one)

__thread int local_counter = 10;
int shared_value = 5;
int bump(void) { return ++local_counter; }
int twice(int x) { return 2 * x; }
__attribute__((weak)) extern int not_there(void);
int weak_is_missing(void) { return &not_there == 0; }
extern int main_function(int);
int call_main(int x) { return main_function(x); }
extern int nowhere(void);
int call_nowhere(void) { return nowhere(); }
__attribute__((constructor)) static void hello(void) { puts("one: constructed"); }

#elif defined(LIB_two)

int twice(int x) { return 3 * x; }
int two_value = 2;

#elif defined(LIB_needs)

extern int twice(int);
int through(int x) { return twice(x) + 1; }

#else

int main_function(int x) { return x + 100; }

static void *fail(const char *what) {
  const char *error = dlerror();
  printf("%s: %s\n", what, error ? error : "no error");
  return NULL;
}

static atomic_int turn;
static int (*_Atomic published)(int);
static void *volatile handle_for_thread;

static void *computing(void *unused) {
  atomic_store(&turn, 1);
  /* calls the kernel while the other thread opens a library, which is when it catches up */
  while (atomic_load(&published) == NULL) {
    sched_yield();
  }
  printf("computing thread calls: %d\n", atomic_load(&published)(4));
  return NULL;
}

static void *late(void *unused) {
  void *h = handle_for_thread;
  int (*bump)(void) = dlsym(h, "bump");
  int a = bump();
  printf("thread bump: %d %d\n", a, bump());
  int *value = dlsym(h, "shared_value");
  printf("thread sees: %d\n", *value);
  *value = 9;
  return NULL;
}

static void adds(uint8_t *arguments, uint8_t *results, void *amount) {
  *(int *)results = *(int *)arguments + *(int *)amount;
}

static int (*make(int *amount))(int) {
  static const wasix_value_type_t i32[] = {WASIX_VALUE_TYPE_I32};
  wasix_function_pointer_t slot;
  wasix_closure_allocate(&slot);
  wasix_closure_prepare((wasix_function_pointer_t)adds, slot, i32, 1, i32, 1, amount);
  return (int (*)(int))(uintptr_t)slot;
}

static int ten = 10, hundred = 100, thousand = 1000;
static int (*_Atomic later)(int);
static int (*from_thread)(int);

static void *calls_closures(void *early) {
  printf("thread calls the one made before it: %d\n", ((int (*)(int))early)(1));
  atomic_store(&turn, 1);
  while (atomic_load(&later) == NULL) {
    sched_yield();
  }
  printf("thread calls the one made while it ran: %d\n", atomic_load(&later)(2));
  from_thread = make(&thousand);
  return NULL;
}

static atomic_int caught;

static void catch_signal(int number) { atomic_store(&caught, number); }

static void *waits_for_signal(void *unused) {
  while (atomic_load(&caught) == 0) {
    sched_yield();
  }
  return NULL;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "basic";
  setvbuf(stdout, NULL, _IONBF, 0);

  if (strcmp(what, "basic") == 0) {
    void *h = dlopen("./one.so", RTLD_NOW | RTLD_GLOBAL);
    if (!h) return fail("open"), 1;
    int (*twice)(int) = dlsym(h, "twice");
    printf("twice: %d\n", twice(21));
    printf("same pointer: %d\n", (void *)twice == dlsym(h, "twice"));
    printf("default finds it: %d\n", dlsym(RTLD_DEFAULT, "twice") != NULL);
    printf("main itself: %d\n", ((int (*)(int))dlsym(dlopen(NULL, RTLD_NOW), "main_function"))(1));
    printf("calls back into main: %d\n", ((int (*)(int))dlsym(h, "call_main"))(2));
    printf("weak missing: %d\n", ((int (*)(void))dlsym(h, "weak_is_missing"))());
    printf("opened again is the same: %d\n", dlopen("./one.so", RTLD_NOW) == h);
    int (*bump)(void) = dlsym(h, "bump");
    int a = bump();
    printf("bump: %d %d\n", a, bump());
    printf("close: %d\n", dlclose(h));
  } else if (strcmp(what, "errors") == 0) {
    if (!dlopen("./nothing.so", RTLD_NOW)) fail("missing");
    void *h = dlopen("./one.so", RTLD_NOW);
    if (!dlsym(h, "nothing")) fail("symbol");
    printf("close bad: %d\n", dlclose((void *)999));
    fail("dlerror after");
    printf("close main: %d\n", dlclose(dlopen(NULL, RTLD_NOW)));
    fail("main");
  } else if (strcmp(what, "needed") == 0) {
    setenv("LD_LIBRARY_PATH", argc > 2 ? argv[2] : "/", 1);
    void *two = dlopen("two.so", RTLD_NOW | RTLD_GLOBAL);
    if (!two) return fail("two"), 1;
    void *h = dlopen("needs.so", RTLD_NOW);
    if (!h) return fail("needs"), 1;
    printf("through: %d\n", ((int (*)(int))dlsym(h, "through"))(5));
    printf("two has its own: %d\n", ((int (*)(int))dlsym(two, "twice"))(5));
  } else if (strcmp(what, "threads") == 0) {
    pthread_t thread;
    pthread_create(&thread, NULL, computing, NULL);
    while (atomic_load(&turn) == 0) {
    }
    void *h = dlopen("./one.so", RTLD_NOW);
    atomic_store(&published, (int (*)(int))dlsym(h, "twice"));
    pthread_join(thread, NULL);
    int (*bump)(void) = dlsym(h, "bump");
    printf("main bump: %d\n", bump());
    handle_for_thread = h;
    pthread_create(&thread, NULL, late, NULL);
    pthread_join(thread, NULL);
    printf("main bump: %d, value %d\n", bump(), *(int *)dlsym(h, "shared_value"));
  } else if (strcmp(what, "closures") == 0) {
    int (*first)(int) = make(&ten);
    printf("main: %d\n", first(5));
    pthread_t thread;
    pthread_create(&thread, NULL, calls_closures, (void *)first);
    while (atomic_load(&turn) == 0) {
      sched_yield();
    }
    atomic_store(&later, make(&hundred));
    pthread_join(thread, NULL);
    printf("main calls the one the thread made: %d\n", from_thread(3));
    printf("free: %d\n", wasix_closure_free((wasix_function_pointer_t)(uintptr_t)first));
  } else if (strcmp(what, "signal") == 0) {
    signal(SIGUSR1, catch_signal);
    pthread_t thread;
    pthread_create(&thread, NULL, waits_for_signal, NULL);
    pthread_kill(thread, SIGUSR1);
    pthread_join(thread, NULL);
    printf("caught while starting: %d\n", atomic_load(&caught) == SIGUSR1);
  } else if (strcmp(what, "unresolved") == 0) {
    void *h = dlopen("./one.so", RTLD_NOW);
    puts("opened");
    printf("%d\n", ((int (*)(void))dlsym(h, "call_nowhere"))());
  }
  return 0;
}
#endif
