// builds: exceptions asyncify
// Edge cases of contexts and of calling through the function table: `contexts <case>`.
#include <errno.h>
#include <setjmp.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/wait.h>
#include <wasi/api_wasix.h>
#include <wasix/call_dynamic.h>
#include <wasix/context.h>
#include <wasix/reflection.h>

static wasix_context_id_t a, b;
static char order[4096];
static void say(const char *text) { strcat(order, text); }

static void a_fn(void) { say("a1 "); wasix_context_switch(b); say("a2 "); wasix_context_switch(wasix_context_main); }
static void b_fn(void) { say("b1 "); wasix_context_switch(a); }

// Frames that another context's deep calls must not reach.
__attribute__((noinline)) static void deep(void) {
  volatile char big[8000];
  for (int i = 0; i < 8000; i++) big[i] = 'X';
}
__attribute__((noinline)) static void leave_from_a_frame(void) {
  volatile char t[64];
  t[0] = 1;
  wasix_context_switch(b);
}
static void keeps_fn(void) { leave_from_a_frame(); deep(); wasix_context_switch(b); }
static void checks_fn(void) {
  volatile char buf[2000];
  memset((void *)buf, 'B', sizeof buf);
  wasix_context_switch(a);
  int bad = 0;
  for (int i = 0; i < 2000; i++) if (buf[i] != 'B') bad++;
  say(bad ? "corrupted " : "intact ");
  wasix_context_switch(wasix_context_main);
}

static void returns_fn(void) { say("returning "); printf("in the context\n"); fflush(stdout); }
static void traps_fn(void) { __builtin_trap(); }
static void exits_fn(void) { printf("bye from the context\n"); exit(7); }
static void many_fn(void) { for (;;) wasix_context_switch(wasix_context_main); }

static void forks_fn(void) {
#ifndef __wasm_exception_handling__
  pid_t pid = fork();
  if (pid == 0) _exit(7);
  int status = 0;
  waitpid(pid, &status, 0);
  printf("fork in a context: %d\n", WEXITSTATUS(status));
#endif
  wasix_context_switch(wasix_context_main);
}

static jmp_buf jump;
static void jumps_fn(void) {
  if (setjmp(jump) == 0) { say("set "); wasix_context_switch(wasix_context_main); longjmp(jump, 1); }
  say("jumped ");
  wasix_context_switch(wasix_context_main);
}

__attribute__((noinline)) static int recurse(int depth) {
  volatile char frame[256];
  frame[0] = (char)depth;
  return depth == 0 ? 0 : recurse(depth - 1) + (frame[0] == (char)depth);
}
static void recurses_fn(void) { printf("depth %d\n", recurse(2000)); wasix_context_switch(wasix_context_main); }

static int64_t mix(int32_t x, int64_t y, float f, double d) {
  wasix_context_switch(wasix_context_main);
  return x + y + (int64_t)f + (int64_t)d;
}
static void calls_fn(void) {
  struct __attribute__((packed)) { int32_t x; int64_t y; float f; double d; } in = {1, 2, 3, 4};
  int64_t out = 0;
  int rc = wasix_call_dynamic((uintptr_t)mix, &in, sizeof in, &out, sizeof out, true);
  printf("call_dynamic in a context: %d %lld\n", rc, (long long)out);
  wasix_context_switch(wasix_context_main);
}

static void create(wasix_context_id_t *id, void (*fn)(void)) {
  if (wasix_context_create(id, fn) != 0) { perror("create"); exit(2); }
}

int main(int argc, char **argv) {
  const char *which = argc > 1 ? argv[1] : "";
  if (!strcmp(which, "order")) {
    create(&a, a_fn); create(&b, b_fn);
    wasix_context_switch(a);
    say("main");
  } else if (!strcmp(which, "stacks")) {
    create(&a, keeps_fn); create(&b, checks_fn);
    wasix_context_switch(a);
  } else if (!strcmp(which, "returns")) {
    create(&a, returns_fn);
    wasix_context_switch(a);
    say("not reached");
  } else if (!strcmp(which, "traps")) {
    create(&a, traps_fn);
    wasix_context_switch(a);
  } else if (!strcmp(which, "exits")) {
    create(&a, exits_fn);
    wasix_context_switch(a);
  } else if (!strcmp(which, "many")) {
    static wasix_context_id_t ids[2000];
    for (int i = 0; i < 2000; i++) { create(&ids[i], many_fn); wasix_context_switch(ids[i]); }
    for (int i = 0; i < 2000; i++) wasix_context_switch(ids[i]);
    for (int i = 0; i < 2000; i++) wasix_context_destroy(ids[i]);
    char *memory = malloc(1 << 20);
    memset(memory, 1, 1 << 20);
    say("switched 4000 times");
  } else if (!strcmp(which, "forks")) {
    create(&a, forks_fn);
    wasix_context_switch(a);
  } else if (!strcmp(which, "longjmp")) {
    create(&a, jumps_fn);
    wasix_context_switch(a);
    wasix_context_switch(a);
  } else if (!strcmp(which, "recurses")) {
    create(&a, recurses_fn);
    wasix_context_switch(a);
  } else if (!strcmp(which, "calls")) {
    create(&a, calls_fn);
    wasix_context_switch(a);
    say("switched out from a call, ");
    wasix_context_switch(a);
    say("back");
  } else if (!strcmp(which, "errors")) {
    create(&a, a_fn);
    printf("switch to itself %d\n", wasix_context_switch(wasix_context_main));
    printf("switch to none %d %d\n", wasix_context_switch(77), errno);
    printf("destroy main %d %d\n", wasix_context_destroy(wasix_context_main), errno);
    printf("destroy none %d\n", wasix_context_destroy(77));
    printf("destroy %d, again %d\n", wasix_context_destroy(a), wasix_context_destroy(a));
    printf("switch to destroyed %d %d\n", wasix_context_switch(a), errno);
    printf("create of an empty slot %d\n", __wasi_context_create(&a, 0));
    printf("create of a wrong type %d\n", __wasi_context_create(&a, (uintptr_t)mix));
    printf("create at a bad pointer %d\n", __wasi_context_create((void *)0xfffffff0u, (uintptr_t)a_fn));
  }
  printf("%s\n", order);
  return 0;
}
