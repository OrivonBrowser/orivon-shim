// Endless recursion through an import. A program of its own: one that imports context_switch gets another call_dynamic.

#include <stdint.h>
#include <stdio.h>
#include <wasix/call_dynamic.h>

static volatile int deepest, refused;

static int32_t down(int32_t x) {
  if (x > deepest) deepest = x;
  int32_t in = x + 1, out = -1;
  if (wasix_call_dynamic((uintptr_t)down, &in, 4, &out, 4, true) != 0) refused++;
  return x;
}

int main(void) {
  down(1);
  printf("returned, refused %d\n", refused > 0);
  return 0;
}
