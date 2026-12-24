// The host call beside WASIX's, and its answer as a C library gives one: minus an errno becomes -1 and `errno`.

#include <errno.h>

__attribute__((import_module("orivon_32v1"), import_name("syscall")))
long long orivon_syscall(int number, long long a, long long b, long long c, long long d, long long e, long long f);

static inline long long orivon_call(int number, long long a, long long b, long long c) {
  long long result = orivon_syscall(number, a, b, c, 0, 0, 0);
  if (result >= 0) return result;
  errno = (int)-result;
  return -1;
}
