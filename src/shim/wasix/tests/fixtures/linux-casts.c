// builds: exceptions asyncify
// The program's own calls through a pointer of another type.
#include <stdio.h>

static int seen;
static int one(int a) { return a + 1; }
static void quiet(int a) { seen = a; }
static int none(void) { return 9; }
static long long wide(long long a) { return a * 2; }
static int two(int a, int b) { return a * 10 + b; }
static int text(const char *s) { return s[0]; }

typedef int (*f0)(void);
typedef int (*f1)(int);
typedef int (*f3)(int, int, int);
typedef long long (*w1)(int);

int main(void) {
  void (*volatile functions[])(void) = {(void (*)(void))one, (void (*)(void))quiet, (void (*)(void))none,
                                        (void (*)(void))wide, (void (*)(void))two, (void (*)(void))text};
  printf("exact %d\n", ((f1)functions[0])(1));
  printf("extra arguments %d\n", ((f3)functions[0])(4, 5, 6));
  ((f1)functions[1])(3);
  printf("no result wanted %d\n", seen);
  printf("no parameter %d\n", ((f1)functions[2])(1));
  printf("int to long long %d\n", ((f1)functions[3])(-21));
  printf("long long result %lld\n", ((w1)functions[4])(2) & 0xfffffffff0LL ? 1LL : 0LL);
  ((void (*)(int, int))functions[4])(1, 2);
  printf("a pointer for an int %d\n", ((int (*)(long))functions[5])((long)"A"));
  return 0;
}
