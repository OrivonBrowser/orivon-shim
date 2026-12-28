// builds: exceptions asyncify dynamic shared:far
// Callbacks of many types through one pointer type: more than a rewritten module keeps a branch for.
#include <dlfcn.h>
#include <setjmp.h>
#include <stdio.h>

#ifdef LIB_far
// A type only the library names.
static float away(float a, long long b, float c) { return a + (float)b + c + 0.5f; }
void *far_callback(void) { return (void *)away; }
#else
static long long seen;
static jmp_buf back;

static int f0(long long p0, double p1, long long p2, long long p3) { seen = 0LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f1(long long p0, int p1, double p2, int p3) { seen = 1000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f2(double p0, int p1, long long p2, int p3, long long p4) { seen = 2000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f3(int p0, long long p1, int p2, int p3) { seen = 3000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f4(int p0) { seen = 4000LL + (long long)p0; return (double)seen; }
static void f5(long long p0, double p1, double p2, double p3, int p4) { seen = 5000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static int f6(double p0, long long p1, long long p2, double p3, long long p4) { seen = 6000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f7(int p0, long long p1, double p2, long long p3, double p4) { seen = 7000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f8(long long p0, double p1, double p2, long long p3) { seen = 8000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f9(int p0, int p1, int p2, double p3, long long p4) { seen = 9000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f10(long long p0, long long p1, int p2, long long p3, long long p4) { seen = 10000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static long long f11(double p0, double p1, int p2, double p3, double p4) { seen = 11000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static double f12(long long p0, long long p1, long long p2, int p3, int p4) { seen = 12000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static long long f13(int p0, int p1, double p2, int p3, int p4) { seen = 13000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static double f14(long long p0, int p1, double p2, long long p3, int p4) { seen = 14000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f15(long long p0, long long p1, long long p2, double p3) { seen = 15000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static long long f16(long long p0, long long p1, double p2, double p3) { seen = 16000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f17(double p0, long long p1, int p2, long long p3, double p4) { seen = 17000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f18(double p0, long long p1, long long p2, double p3, long long p4) { seen = 18000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static void f19(int p0, int p1, double p2, long long p3, double p4) { seen = 19000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static void f20(double p0, int p1, long long p2, int p3, long long p4) { seen = 20000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f21(long long p0, long long p1, long long p2) { seen = 21000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f22(int p0, long long p1, long long p2, long long p3, double p4) { seen = 22000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f23(int p0, int p1, int p2, long long p3, double p4) { seen = 23000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f24(int p0, double p1) { seen = 24000LL + (long long)p0 + (long long)p1; return (int)seen; }
static void f25(long long p0, long long p1, double p2, long long p3, int p4) { seen = 25000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static void f26(long long p0, int p1, double p2, int p3, long long p4) { seen = 26000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f27(int p0, double p1, int p2, int p3, double p4) { seen = 27000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static double f28(double p0, long long p1, double p2, long long p3) { seen = 28000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f29(int p0, double p1, int p2, int p3, int p4) { seen = 29000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f30(int p0, double p1, long long p2, int p3, double p4) { seen = 30000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f31(long long p0, double p1, long long p2, long long p3) { seen = 31000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f32(double p0, long long p1, int p2, int p3, int p4) { seen = 32000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f33(long long p0, long long p1, int p2, double p3, long long p4) { seen = 33000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f34(int p0, long long p1, long long p2, int p3, long long p4) { seen = 34000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f35(int p0, long long p1, int p2) { seen = 35000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static double f36(double p0, double p1, long long p2, double p3, int p4) { seen = 36000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static double f37(double p0, long long p1, int p2, double p3, int p4) { seen = 37000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f38(double p0, int p1, double p2, int p3, int p4) { seen = 38000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f39(double p0, double p1, int p2, int p3) { seen = 39000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static double f40(int p0, int p1, int p2, double p3, int p4) { seen = 40000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f41(double p0, double p1, double p2, int p3, double p4) { seen = 41000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static long long f42(long long p0, double p1, double p2, int p3, int p4) { seen = 42000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f43(int p0, int p1, long long p2, int p3) { seen = 43000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static long long f44(long long p0, long long p1, long long p2, long long p3) { seen = 44000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static double f45(double p0, long long p1, long long p2, long long p3) { seen = 45000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static long long f46(int p0, double p1, double p2, long long p3, double p4) { seen = 46000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static void f47(long long p0, double p1, int p2, int p3, int p4) { seen = 47000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f48(int p0, long long p1, long long p2, double p3, long long p4) { seen = 48000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static int f49(int p0, long long p1, long long p2, long long p3, int p4) { seen = 49000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f50(long long p0, double p1, double p2, int p3, double p4) { seen = 50000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static double f51(int p0, double p1, int p2, int p3, long long p4) { seen = 51000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static long long f52(double p0, long long p1, double p2, double p3) { seen = 52000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f53(long long p0, long long p1, int p2, int p3, double p4) { seen = 53000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static void f54(int p0, int p1, int p2, double p3, int p4) { seen = 54000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static long long f55(long long p0, int p1, double p2, long long p3, long long p4) { seen = 55000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f56(double p0, int p1, int p2, long long p3, int p4) { seen = 56000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f57(int p0, double p1, long long p2) { seen = 57000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static double f58(int p0, double p1, int p2, double p3, int p4) { seen = 58000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f59(int p0, int p1, double p2, long long p3) { seen = 59000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static long long f60(long long p0, int p1, int p2, int p3, int p4) { seen = 60000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static void f61(double p0, int p1, double p2, double p3) { seen = 61000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static void f62(double p0, int p1, double p2, int p3) { seen = 62000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static double f63(double p0, int p1, long long p2, double p3, int p4) { seen = 63000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static void f64(int p0, long long p1, double p2, double p3) { seen = 64000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static int f65(long long p0, double p1, double p2, long long p3, double p4) { seen = 65000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static void f66(double p0, double p1, int p2, int p3, long long p4) { seen = 66000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static double f67(double p0, int p1, int p2, double p3, double p4) { seen = 67000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f68(long long p0, long long p1, long long p2, double p3, long long p4) { seen = 68000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f69(int p0, long long p1, int p2, int p3) { seen = 69000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static void f70(long long p0, long long p1) { seen = 70000LL + (long long)p0 + (long long)p1; }
static long long f71(double p0, int p1, long long p2, double p3, int p4) { seen = 71000LL + (long long)p0 + (long long)p1 + (long long)p2; return (long long)seen; }
static long long f72(int p0) { seen = 72000LL + (long long)p0; return (long long)seen; }
static int f73(double p0, int p1, int p2, long long p3, long long p4) { seen = 73000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f74(long long p0, long long p1, long long p2, double p3, int p4) { seen = 74000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static double f75(double p0, double p1, double p2, double p3) { seen = 75000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static void f76(double p0, long long p1, long long p2, int p3, double p4) { seen = 76000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static int f77(double p0, double p1, int p2, double p3, double p4) { seen = 77000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f78(long long p0, int p1, long long p2, double p3, int p4) { seen = 78000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f79(double p0, int p1, double p2, long long p3, double p4) { seen = 79000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f80(int p0, double p1, long long p2, int p3, double p4) { seen = 80000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static int f81(long long p0, long long p1, double p2, int p3, double p4) { seen = 81000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f82(double p0, int p1, long long p2, int p3, double p4) { seen = 82000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
static void f83(long long p0, double p1, long long p2, int p3, int p4) { seen = 83000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static void f84(int p0, double p1, long long p2, int p3) { seen = 84000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static int f85(long long p0, int p1, int p2, int p3) { seen = 85000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static int f86(long long p0, double p1) { seen = 86000LL + (long long)p0 + (long long)p1; return (int)seen; }
static void f87(int p0, double p1, int p2, double p3, long long p4) { seen = 87000LL + (long long)p0 + (long long)p1 + (long long)p2; }
static int f88(int p0, double p1, double p2, long long p3, double p4) { seen = 88000LL + (long long)p0 + (long long)p1 + (long long)p2; return (int)seen; }
static double f89(double p0, double p1, int p2, long long p3, long long p4) { seen = 89000LL + (long long)p0 + (long long)p1 + (long long)p2; return (double)seen; }
// Met last of all: many parameters of another kind.
static double jumps(double a, double b, double c, double d, double e, double f, double g) { longjmp(back, (int)(a + b + c)); return d + e + f + g; }
typedef int (*wanted)(int, int, int);
static const struct { void (*f)(void); int gives; } table[] = {
  {(void (*)(void))f0, 1},
  {(void (*)(void))f1, 0},
  {(void (*)(void))f2, 1},
  {(void (*)(void))f3, 1},
  {(void (*)(void))f4, 1},
  {(void (*)(void))f5, 0},
  {(void (*)(void))f6, 1},
  {(void (*)(void))f7, 1},
  {(void (*)(void))f8, 1},
  {(void (*)(void))f9, 1},
  {(void (*)(void))f10, 1},
  {(void (*)(void))f11, 1},
  {(void (*)(void))f12, 1},
  {(void (*)(void))f13, 1},
  {(void (*)(void))f14, 1},
  {(void (*)(void))f15, 1},
  {(void (*)(void))f16, 1},
  {(void (*)(void))f17, 1},
  {(void (*)(void))f18, 0},
  {(void (*)(void))f19, 0},
  {(void (*)(void))f20, 0},
  {(void (*)(void))f21, 1},
  {(void (*)(void))f22, 1},
  {(void (*)(void))f23, 1},
  {(void (*)(void))f24, 1},
  {(void (*)(void))f25, 0},
  {(void (*)(void))f26, 0},
  {(void (*)(void))f27, 1},
  {(void (*)(void))f28, 1},
  {(void (*)(void))f29, 1},
  {(void (*)(void))f30, 1},
  {(void (*)(void))f31, 0},
  {(void (*)(void))f32, 1},
  {(void (*)(void))f33, 1},
  {(void (*)(void))f34, 1},
  {(void (*)(void))f35, 0},
  {(void (*)(void))f36, 1},
  {(void (*)(void))f37, 1},
  {(void (*)(void))f38, 1},
  {(void (*)(void))f39, 0},
  {(void (*)(void))f40, 1},
  {(void (*)(void))f41, 1},
  {(void (*)(void))f42, 1},
  {(void (*)(void))f43, 1},
  {(void (*)(void))f44, 1},
  {(void (*)(void))f45, 1},
  {(void (*)(void))f46, 1},
  {(void (*)(void))f47, 0},
  {(void (*)(void))f48, 1},
  {(void (*)(void))f49, 1},
  {(void (*)(void))f50, 0},
  {(void (*)(void))f51, 1},
  {(void (*)(void))f52, 1},
  {(void (*)(void))f53, 1},
  {(void (*)(void))f54, 0},
  {(void (*)(void))f55, 1},
  {(void (*)(void))f56, 1},
  {(void (*)(void))f57, 1},
  {(void (*)(void))f58, 1},
  {(void (*)(void))f59, 1},
  {(void (*)(void))f60, 1},
  {(void (*)(void))f61, 0},
  {(void (*)(void))f62, 0},
  {(void (*)(void))f63, 1},
  {(void (*)(void))f64, 0},
  {(void (*)(void))f65, 1},
  {(void (*)(void))f66, 0},
  {(void (*)(void))f67, 1},
  {(void (*)(void))f68, 1},
  {(void (*)(void))f69, 1},
  {(void (*)(void))f70, 0},
  {(void (*)(void))f71, 1},
  {(void (*)(void))f72, 1},
  {(void (*)(void))f73, 1},
  {(void (*)(void))f74, 1},
  {(void (*)(void))f75, 1},
  {(void (*)(void))f76, 0},
  {(void (*)(void))f77, 1},
  {(void (*)(void))f78, 1},
  {(void (*)(void))f79, 1},
  {(void (*)(void))f80, 1},
  {(void (*)(void))f81, 1},
  {(void (*)(void))f82, 1},
  {(void (*)(void))f83, 0},
  {(void (*)(void))f84, 0},
  {(void (*)(void))f85, 1},
  {(void (*)(void))f86, 1},
  {(void (*)(void))f87, 0},
  {(void (*)(void))f88, 1},
  {(void (*)(void))f89, 1},
};
static void (*volatile jumper)(void) = (void (*)(void))jumps;

int main(void) {
  // Twice: the second time round what the host made is there already.
  for (int round = 0; round < 2; round++)
    for (int i = 0; i < (int)(sizeof table / sizeof table[0]); i++) {
      wanted volatile f = (wanted)table[i].f;
      int got = f(5, 7, 9);
      if (round == 0) printf("%d %lld %d\n", i, seen, table[i].gives ? got : 0);
      else if (seen / 1000 != i) printf("again %d is wrong\n", i);
    }
  int code = setjmp(back);
  if (code == 0) ((wanted)jumper)(1, 2, 3);
  printf("jumped %d\n", code);
  void *far = dlopen("./far.so", RTLD_NOW);
  if (far) {
    void *(*give)(void) = (void *(*)(void))dlsym(far, "far_callback");
    printf("far %d\n", ((wanted)give())(5, 7, 9));
  }
  return 0;
}
#endif
