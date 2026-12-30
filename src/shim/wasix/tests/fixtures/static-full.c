// builds: exceptions
// link: -Wl,--export-if-defined=__stack_pointer -Wl,--export-if-defined=__tls_base
// A program linked statically whose table may not grow, which opens a library: it is told so, and goes on.
#include <stdio.h>

__attribute__((import_module("wasix_32v1"), import_name("dlopen"))) int host_dlopen(const char *path, int path_length, int flags, char *error, int error_length, const char *library_path, int library_path_length, unsigned *handle);

int main(void) {
  char error[200] = "";
  unsigned handle = 0;
  int failed = host_dlopen("/one.so", 7, 2, error, sizeof error, "", 0, &handle) != 0;
  printf("%s: %s\n", failed ? "failed" : "opened", error);
  return 0;
}
