// builds: dynamic shared:plugin
// A program and a library it opens that declare each other's functions otherwise than they are, called by name and through a pointer.
#include <stdio.h>

#ifdef LIB_plugin

extern void two(int, int, int);
extern long long nothing(int);
extern int wide(int);
extern int low(double);
extern double result(int);

void plugin(int from) {
  two(from, 2, 3);
  printf("%lld\n", nothing(1));
  printf("%d %d %g\n", wide(from), low(0.1), result(from));
  fflush(stdout);
}

#else
#include <dlfcn.h>
#include <pthread.h>
#include <string.h>

int two(int a, int b) { printf("two %d %d\n", a, b); return a; }
void nothing(void) { printf("nothing\n"); }
int wide(long long a) { return (int)a + 1; }
/* The low half of the double that is given: 0.1 is 0x3fb999999999999a. */
int low(float a) { unsigned bits; memcpy(&bits, &a, 4); return bits == 0x9999999a; }
float result(int a) { return a + 0.5f; }

static void *thread(void *plugin) { ((void (*)(int))plugin)(5); return 0; }

int main(void) {
  void *library = dlopen("./plugin.so", RTLD_NOW), *plugin;
  pthread_t id;
  if (!library) { printf("%s\n", dlerror()); return 1; }
  plugin = dlsym(library, "plugin");
  ((void (*)(int))plugin)(4);
  pthread_create(&id, 0, thread, plugin);
  pthread_join(id, 0);
  int (*volatile pointer)(double) = (int (*)(double))low;
  double (*volatile other)(int) = (double (*)(int))result;
  printf("%d %g\n", pointer(0.1), other(1));
  return 0;
}

#endif
