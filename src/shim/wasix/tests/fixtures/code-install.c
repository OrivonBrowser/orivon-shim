// builds: exceptions asyncify dynamic shared:more
// link: -Wl,--growable-table
// WebAssembly a program writes while it runs, as a JIT does: one subcommand for each thing a test looks at. A made
// function is held against the same function compiled by the C compiler.
#include <errno.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <dlfcn.h>
#include <wasix/closure.h>
#include <wasix/context.h>
#include "orivon.h"

#if defined(LIB_more)

int triple(int x) { return 3 * x; }
int quadruple(int x) { return 4 * x; }

#else

#define HOST(name) __attribute__((import_module("orivon_32v1"), import_name(#name)))
HOST(code_slots) int code_slots(int count);
HOST(code_fill) int code_fill(int first, int count, void *function);
HOST(code_install) int code_install(const void *bytes, int length, const unsigned *imports, int import_count, const unsigned *slots, int slot_count);

// ---- A module, written as a JIT writes one. ----

enum { I32 = 0x7f, I64 = 0x7e, END = 0x0b, GET = 0x20, CALL = 0x10, CALL_INDIRECT = 0x11, CONST = 0x41, ADD = 0x6a, MUL = 0x6c };

struct bytes { unsigned char *at; int length; };
static void byte(struct bytes *b, int value) { b->at[b->length++] = (unsigned char)value; }
static void leb(struct bytes *b, unsigned value) {
  do { byte(b, (value & 127) | (value > 127 ? 128 : 0)); value >>= 7; } while (value);
}
static void sleb(struct bytes *b, int value) {
  for (;;) {
    int low = value & 127;
    value >>= 7;
    int done = (value == 0 && !(low & 64)) || (value == -1 && (low & 64));
    byte(b, done ? low : low | 128);
    if (done) return;
  }
}
static void put(struct bytes *b, const void *from, int length) { memcpy(b->at + b->length, from, length); b->length += length; }
static void text(struct bytes *b, const char *s) { leb(b, strlen(s)); put(b, s, strlen(s)); }
static void section(struct bytes *b, int id, struct bytes *content) { byte(b, id); leb(b, content->length); put(b, content->at, content->length); }

#define MOST 4
/** What a module is made of: every function, imported or its own, has a type of `types`. */
struct plan {
  int types[4][8], type_count; // {parameters, their kinds..., results, their kinds...}
  int memory, table, imports[MOST], import_count;
  struct { int type; unsigned char code[40000]; int length; } own[MOST];
  int own_count;
  const char *from, *memory_name;
  int start;
};
static _Thread_local struct plan plan;
static _Thread_local unsigned char parts[2][60000];

static void begin(void) { memset(&plan, 0, offsetof(struct plan, own)); plan.own_count = 0; plan.from = "e"; plan.memory_name = "m"; plan.memory = 1; plan.start = -1; }
static int type(const char *shape) { // "ii>i"
  int *t = plan.types[plan.type_count], n = 0, at = 0;
  t[at++] = 0;
  for (const char *c = shape; *c; c++) {
    if (*c == '>') { t[0] = n; n = 0; t[at++] = 0; t[7] = at - 1; }
    else { t[at++] = *c == 'i' ? I32 : I64; n++; }
  }
  t[t[7]] = n;
  return plan.type_count++;
}
#define code(t, ...) ({ const int c_[] = { __VA_ARGS__ }; plan.own[plan.own_count].type = t; plan.own[plan.own_count].length = 0; \
  for (unsigned i_ = 0; i_ < sizeof c_ / sizeof *c_; i_++) plan.own[plan.own_count].code[plan.own[plan.own_count].length++] = (unsigned char)c_[i_]; plan.own_count++; })
/** `i32.const value`, with the next bytes of the function being written. */
static void constant(int value) {
  struct bytes b = { plan.own[plan.own_count - 1].code, plan.own[plan.own_count - 1].length };
  byte(&b, CONST), sleb(&b, value);
  plan.own[plan.own_count - 1].length = b.length;
}
static void more(int value) { plan.own[plan.own_count - 1].code[plan.own[plan.own_count - 1].length++] = (unsigned char)value; }

static int written(unsigned char *into) {
  static const unsigned char header[] = { 0, 'a', 's', 'm', 1, 0, 0, 0 };
  struct bytes out = { into, 0 }, part = { parts[0], 0 }, body;
  char number[12];
  put(&out, header, 8);
  leb(&part, plan.type_count);
  for (int i = 0; i < plan.type_count; i++) {
    int *t = plan.types[i];
    byte(&part, 0x60), leb(&part, t[0]);
    for (int k = 0; k < t[0]; k++) byte(&part, t[1 + k]);
    leb(&part, t[t[7]]);
    for (int k = 0; k < t[t[7]]; k++) byte(&part, t[t[7] + 1 + k]);
  }
  section(&out, 1, &part), part.length = 0;
  leb(&part, plan.memory + plan.table + plan.import_count);
  if (plan.memory) text(&part, plan.from), text(&part, plan.memory_name), byte(&part, 2), byte(&part, 3), leb(&part, 0), leb(&part, 65536);
  if (plan.table) text(&part, "e"), text(&part, "t"), byte(&part, 1), byte(&part, 0x70), byte(&part, 0), leb(&part, 0);
  for (int i = 0; i < plan.import_count; i++) snprintf(number, sizeof number, "%d", i), text(&part, "e"), text(&part, number), byte(&part, 0), leb(&part, plan.imports[i]);
  section(&out, 2, &part), part.length = 0;
  leb(&part, plan.own_count);
  for (int i = 0; i < plan.own_count; i++) leb(&part, plan.own[i].type);
  section(&out, 3, &part), part.length = 0;
  leb(&part, plan.own_count);
  for (int i = 0; i < plan.own_count; i++) snprintf(number, sizeof number, "%d", i), text(&part, number), byte(&part, 0), leb(&part, plan.import_count + i);
  section(&out, 7, &part), part.length = 0;
  if (plan.start >= 0) leb(&part, plan.import_count + plan.start), section(&out, 8, &part), part.length = 0;
  leb(&part, plan.own_count);
  for (int i = 0; i < plan.own_count; i++) {
    body = (struct bytes){ parts[1], 0 };
    byte(&body, 0), put(&body, plan.own[i].code, plan.own[i].length), byte(&body, END);
    leb(&part, body.length), put(&part, body.at, body.length);
  }
  section(&out, 10, &part);
  return out.length;
}

static _Thread_local unsigned char module[60000];
static _Thread_local unsigned imports[MOST];
/** Installs what was planned, its functions in the slots from `slot` on. */
static int install(unsigned slot) {
  unsigned slots[MOST];
  for (int i = 0; i < plan.own_count; i++) slots[i] = slot + i;
  return code_install(module, written(module), imports, plan.import_count, slots, plan.own_count);
}
static unsigned slot_of(void *function) { return (unsigned)(uintptr_t)function; }

// ---- What the program itself has. ----

typedef int (*one)(int);
typedef int (*two)(int, int);
typedef void (*nothing)(void);
static void check(const char *what, long long got, long long wanted) {
  if (got == wanted) printf("%s: ok\n", what);
  else printf("%s: %lld, not %lld\n", what, got, wanted);
}
static const char *name(int result) {
  return result == 0 ? "0" : result == -EINVAL ? "-EINVAL" : result == -EFAULT ? "-EFAULT" : result == -ENOTSUP ? "-ENOTSUP" : result == -ENOMEM ? "-ENOMEM" : "another";
}
static int twice(int x) { return 2 * x; }
static _Thread_local int missed;
/** What every slot holds in a thread that has not installed: a JIT compiles or installs here, and calls again. */
static int missing(int x) { missed++; return -x; }
/** `x + amount` as made code. */
static void plan_add(int amount) { begin(); code(type("i>i"), GET, 0); constant(amount); more(ADD); }

static void basics(void) {
  printf("there: %d\n", (int)(orivon_call(1000000, 0, 0, 0) >> 3 & 1));
  int first = code_slots(3), next = code_slots(2);
  check("slots follow one another", next, first + 3);
  begin();
  int ii = type("i>i"), iii = type("ii>i");
  plan.table = 1;
  plan.imports[plan.import_count] = ii, imports[plan.import_count++] = slot_of((void *)twice);
  code(iii, GET, 0, GET, 1, MUL);                         // 0: x * y
  code(ii, GET, 0, CALL, 0, CONST, 1, ADD);               // 1: twice(x) + 1, the program's own function
  code(iii, GET, 0, GET, 1, CALL_INDIRECT, ii, 0);        // 2: ((one)y)(x), through the table
  printf("installed: %s\n", name(install(first)));
  memset(module, 0, sizeof module), memset(imports, 0, sizeof imports);
  check("multiplies", ((two)(uintptr_t)first)(6, 7), 42);
  check("calls the program", ((one)(uintptr_t)(first + 1))(20), twice(20) + 1);
  check("calls through the table", ((two)(uintptr_t)(first + 2))(21, slot_of((void *)twice)), twice(21));
  check("calls made code through the table", ((two)(uintptr_t)(first + 2))(3, first + 1), twice(3) + 1);
  printf("filled: %s\n", name(code_fill(next, 2, (void *)missing)));
  check("a filled slot", ((one)(uintptr_t)(next + 1))(5), -5);
  plan_add(100);
  printf("in its place: %s\n", name(install(next + 1)));
  check("made code there", ((one)(uintptr_t)(next + 1))(5), 105);
  check("the slot beside it", ((one)(uintptr_t)next)(5), -5);
  code_fill(next + 1, 1, (void *)missing);
  check("given back", ((one)(uintptr_t)(next + 1))(5), -5);
}

// ---- Threads. ----

#define FUNCTIONS 1000
#define THREADS 4
#define ROUNDS 400
static int base, before[THREADS], after[THREADS];
static pthread_barrier_t reserved;
/** Installs what it is given to, finds the rest missing, installs those when it meets them, and sums them all. */
static void *installs(void *which) {
  int me = (int)(intptr_t)which, wrong = 0;
  if (me >= 0) pthread_barrier_wait(&reserved);
  for (int i = 0; i < FUNCTIONS; i++) if (code_fill(base + i, 1, (void *)missing)) wrong++;
  for (int i = 0; i < FUNCTIONS; i++) if (i % THREADS == (me & 3)) { plan_add(i * 7); if (install(base + i)) wrong++; }
  for (int i = 0; i < FUNCTIONS; i++) {
    one made = (one)(uintptr_t)(base + i);
    int had = missed, got = made(1000);
    if (missed != had) {
      if (got != -1000 || i % THREADS == (me & 3)) wrong++;
      plan_add(i * 7);
      if (install(base + i)) wrong++;
      got = made(1000);
    } else if (i % THREADS != (me & 3)) wrong++;
    if (got != 1000 + i * 7) wrong++;
  }
  if (missed != FUNCTIONS - FUNCTIONS / THREADS) wrong++;
  return (void *)(intptr_t)wrong;
}
static void threads(void) {
  pthread_t running[THREADS], late[THREADS];
  pthread_barrier_init(&reserved, 0, THREADS + 1);
  for (int i = 0; i < THREADS; i++) pthread_create(&running[i], 0, installs, (void *)(intptr_t)i);
  base = code_slots(FUNCTIONS);
  pthread_barrier_wait(&reserved);
  void *wrong;
  int sum = 0;
  for (int i = 0; i < THREADS; i++) pthread_join(running[i], &wrong), sum += (int)(intptr_t)wrong;
  check("threads running before", sum, 0);
  sum = 0;
  for (int i = 0; i < THREADS; i++) pthread_create(&late[i], 0, installs, (void *)(intptr_t)(i - THREADS));
  for (int i = 0; i < THREADS; i++) pthread_join(late[i], &wrong), sum += (int)(intptr_t)wrong;
  check("threads started after", sum, 0);
  check("the first thread, last", (intptr_t)installs((void *)(intptr_t)-1), 0);
}

// ---- What is refused. ----

static void rules(void) {
  int slot = code_slots(2);
  code_fill(slot, 1, (void *)missing);
  unsigned one_slot = slot, far = 0x7ffffff0u, none = slot + 1;
#define REFUSED(what, result) do { int r_ = (result); printf("%s: %s\n", what, name(r_)); } while (0)
  REFUSED("not a module", code_install("not a module", 12, 0, 0, &one_slot, 1));
  REFUSED("no bytes", code_install(module, 0, 0, 0, &one_slot, 1));
  plan_add(1), plan.from = "env";
  REFUSED("another module's import", install(slot));
  plan_add(1), plan.memory_name = "memory";
  REFUSED("another name", install(slot));
  plan_add(1), more(MUL);
  REFUSED("code that is not valid", install(slot));
  begin(), plan.imports[0] = type("ii>i"), plan.import_count = 1, imports[0] = slot_of((void *)twice), code(type("i>i"), GET, 0);
  REFUSED("an import of another type", install(slot));
  begin(), plan.imports[0] = type("i>i"), plan.import_count = 1, imports[0] = none, code(0, GET, 0);
  REFUSED("an import of an empty slot", install(slot));
  imports[0] = far;
  REFUSED("an import past the table", install(slot));
  begin(), plan.imports[0] = type("i>i"), plan.import_count = 1, code(0, GET, 0);
  REFUSED("an import that is not given", code_install(module, written(module), 0, 0, &one_slot, 1));
  plan_add(1);
  REFUSED("a slot past the table", install(far));
  unsigned pair[2] = { slot, slot + 1 };
  REFUSED("more slots than exports", code_install(module, written(module), 0, 0, pair, 2));
  begin(), code(type(">"), 0x00), plan.start = 0;
  REFUSED("a start function that traps", install(slot));
  REFUSED("a count below zero", code_install(module, 8, 0, -1, &one_slot, 1));
  int length = (plan_add(1), written(module));
  REFUSED("bytes outside the memory", code_install((void *)0xfffffff0u, length, 0, 0, &one_slot, 1));
  REFUSED("imports outside the memory", code_install(module, length, (void *)0xfffffff0u, 64, &one_slot, 1));
  REFUSED("slots outside the memory", code_install(module, length, 0, 0, (void *)0xfffffff0u, 64));
  REFUSED("a length below zero", code_install(module, -1, 0, 0, &one_slot, 1));
  REFUSED("a fill past the table", code_fill(far, 1, (void *)missing));
  REFUSED("a fill with nothing", code_fill(slot, 1, (void *)(uintptr_t)none));
  REFUSED("no slots", code_slots(0));
  REFUSED("slots below zero", code_slots(-5));
  REFUSED("more slots than an engine has", code_slots(0x7fffffff));
  check("the slot is as it was", ((one)(uintptr_t)slot)(9), -9);
  check("and takes a good one", (install(slot), ((one)(uintptr_t)slot)(9)), 10);
  check("reserving still works", code_slots(1), slot + 2);
}

// ---- Memory: above 2 GB, and grown by another thread. ----

static void high(void) {
  // Reserved pages cost nothing until they are touched.
  unsigned long pages = __builtin_wasm_memory_grow(0, 0x8800);
  if (pages == (unsigned long)-1) { puts("no memory above 2 GB"); return; }
  unsigned char *top = (unsigned char *)((uintptr_t)(pages + 0x8800 - 4) * 65536);
  check("above 2 GB", (uintptr_t)top > 0x80000000u, 1);
  int slot = code_slots(1);
  begin(), plan.imports[0] = type("i>i"), plan.import_count = 1;
  code(0, GET, 0, CALL, 0, 0x28, 2, 0); // *(int *)twice(x)
  int length = written(top + 1);
  unsigned *numbers = (unsigned *)(top + 65536);
  numbers[0] = slot_of((void *)twice), numbers[1] = slot;
  printf("installed: %s\n", name(code_install(top + 1, length, numbers, 1, numbers + 1, 1)));
  numbers[2] = 77;
  check("reads there", ((one)(uintptr_t)slot)((int)((uintptr_t)&numbers[2] / 2)), 77);
}

static _Atomic(int *) shared;
static atomic_int ready;
/**
 * Waits for a pointer to come to the address in local 0, and leaves it in local 2. An engine tells a thread that the
 * memory grew where a function or a loop begins, so the looks stand in a row with neither between them.
 */
static void awaits(void) {
  more(0x02), more(0x40), more(0x03), more(0x40);
  for (int i = 0; i < 2000; i++) {
    static const unsigned char look[] = { GET, 0, 0x28, 2, 0, 0x22, 2, 0x0d, 1 };
    for (unsigned k = 0; k < sizeof look; k++) more(look[k]);
  }
  more(0x0c), more(0), more(END), more(END);
}
static void also(const unsigned char *what, int length) { for (int i = 0; i < length; i++) more(what[i]); }
static void *follows(void *first) {
  static const unsigned char adds[] = { GET, 2, GET, 1, 0xfe, 0x1e, 2, 0 };                                          // i32.atomic.rmw.add
  static const unsigned char fills[] = { GET, 2, GET, 1, CONST, 0xc0, 0, 0xfc, 11, 0,                               // memory.fill
    GET, 2, CONST, 0xc0, 0, ADD, GET, 2, CONST, 4, 0xfc, 10, 0, 0, GET, 2 };                                        // memory.copy
  int slot = (int)(intptr_t)first;
  begin();
  int iii = type("iii>i");
  code(iii, 0x01), awaits(), also(adds, sizeof adds);
  code(iii, 0x01), awaits(), also(fills, sizeof fills);
  printf("installed: %s\n", name(install(slot)));
  int wrong = 0;
  for (int round = 1; round <= ROUNDS; round++) {
    int (*made)(void *, int, int) = (int (*)(void *, int, int))(uintptr_t)(slot + (round & 1));
    atomic_store(&shared, 0), atomic_store(&ready, round);
    int got = made(&shared, 3, 0), *at = atomic_load(&shared);
    if (round & 1 ? got != (int)slot_of(at) || at[15] != 0x03030303 || at[16] != 0x03030303 : got != round || *at != round + 3) wrong++;
  }
  return (void *)(intptr_t)wrong;
}
static void growth(void) {
  pthread_t thread;
  void *wrong;
  // Reserved here: that waits for the other threads, and one that only spins would never answer.
  pthread_create(&thread, 0, follows, (void *)(intptr_t)code_slots(3));
  for (int round = 1; round <= ROUNDS; round++) {
    while (atomic_load(&ready) != round) continue;
    int *at = (int *)(__builtin_wasm_memory_grow(0, 1) * 65536);
    *at = round;
    atomic_store(&shared, at);
  }
  pthread_join(thread, &wrong);
  check("made code in memory another thread grew", (intptr_t)wrong, 0);
}

// ---- Beside closures and libraries. ----

static void backing(uint8_t *values, uint8_t *results, void *environment) {
  int x;
  memcpy(&x, values, 4), x += (int)(intptr_t)environment, memcpy(results, &x, 4);
}
static one closure(int amount) {
  wasix_function_pointer_t slot;
  wasix_value_type_t i32[] = { WASIX_VALUE_TYPE_I32 };
  if (wasix_closure_allocate(&slot) || wasix_closure_prepare((uintptr_t)backing, slot, i32, 1, i32, 1, (void *)(intptr_t)amount)) return 0;
  return (one)(uintptr_t)slot;
}
static int spots[3];
static one closures[3], loaded[2];
static void *looks(void *arg) {
  int wrong = 0;
  if (arg) pthread_barrier_wait(&reserved);
  for (int i = 0; i < 3; i++) {
    code_fill(spots[i], 1, (void *)missing);
    if (((one)(uintptr_t)spots[i])(1) != -1) wrong++;
    plan_add(1000 * i);
    if (install(spots[i]) || ((one)(uintptr_t)spots[i])(1) != 1 + 1000 * i) wrong++;
    if (closures[i](1) != 11 + i) wrong++;
  }
  if (loaded[0] && (loaded[0](2) != 6 || loaded[1](2) != 8)) wrong++;
  // Made code that calls what a library or a closure put in the table.
  begin(), plan.imports[0] = type("i>i"), plan.import_count = 1, imports[0] = slot_of((void *)(loaded[1] ? loaded[1] : closures[2])), code(0, GET, 0, CALL, 0);
  if (install(spots[2]) || ((one)(uintptr_t)spots[2])(5) != (loaded[1] ? 20 : 17)) wrong++;
  return (void *)(intptr_t)wrong;
}
static void beside(const char *library) {
  pthread_t running, late;
  void *a, *b;
  pthread_barrier_init(&reserved, 0, 2);
  pthread_create(&running, 0, looks, (void *)1);
  closures[0] = closure(10);
  spots[0] = code_slots(1);
  closures[1] = closure(11);
#ifdef __PIC__
  if (library) {
    void *handle = dlopen(library, RTLD_NOW);
    if (!handle) { puts(dlerror()); exit(1); }
    loaded[0] = (one)dlsym(handle, "triple");
    spots[1] = code_slots(500) + 499;
    loaded[1] = (one)dlsym(handle, "quadruple");
  }
#endif
  if (!library) spots[1] = code_slots(500) + 499;
  for (int i = 0; i < 150; i++) closures[2] = closure(12);
  spots[2] = code_slots(1);
  pthread_barrier_wait(&reserved);
  pthread_join(running, &a);
  pthread_create(&late, 0, looks, 0);
  pthread_join(late, &b);
  check("a thread running before", (intptr_t)a, 0);
  check("a thread started after", (intptr_t)b, 0);
  check("the thread that made them", (intptr_t)looks(0), 0);
}

// ---- Contexts, signals and jumps. ----

static wasix_context_id_t other;
static char order[200];
static void say(const char *what) { strcat(order, what); }
static void switches(void) { say(" away"); int r = wasix_context_switch(other); say(r ? " refused" : " back"); }
static void of_context(void) { say(" there"); wasix_context_switch(wasix_context_main); say(" again"); wasix_context_switch(wasix_context_main); }
static jmp_buf jump;
static void jumps(void) { longjmp(jump, 7); }
static volatile int handled;
static int spare;
static void handler(int signal) {
  plan_add(signal);
  handled = install(spare) == 0 ? ((one)(uintptr_t)spare)(1) : -1;
}
/** Installs `void f(void) { function(); }`. */
static nothing calling(int slot, nothing function) {
  begin(), plan.imports[0] = type(">"), plan.import_count = 1, imports[0] = slot_of((void *)function), code(0, CALL, 0);
  if (install(slot)) puts("not installed");
  return (nothing)(uintptr_t)slot;
}
static void frames(void) {
  int slot = code_slots(8);
  spare = slot + 7;
  printf("a context that is made code: %d\n", wasix_context_create(&other, calling(slot, of_context)));
  calling(slot + 1, switches)();
  printf("suspended below made code:%s\n", order), order[0] = 0;
  calling(slot + 1, switches)();
  printf("and again:%s\n", order), order[0] = 0;
  // A handler that is made code, one that installs, and one that comes while made code runs.
  begin(), plan.imports[0] = type("i>"), plan.import_count = 1, imports[0] = slot_of((void *)handler), code(0, GET, 0, CALL, 0);
  install(slot + 2);
  signal(SIGUSR1, (void (*)(int))(uintptr_t)(slot + 2));
  raise(SIGUSR1);
  check("a handler that is made code and makes some", handled, 1 + SIGUSR1);
  begin(), plan.imports[0] = type("i>i"), plan.import_count = 1, imports[0] = slot_of((void *)raise), code(0, GET, 0, CALL, 0);
  install(slot + 3), handled = 0;
  check("a signal below made code", ((one)(uintptr_t)(slot + 3))(SIGUSR1), 0);
  check("its handler ran", handled, 1 + SIGUSR1);
  // A start function runs below the host's own frame, where no stack can be switched.
  begin(), plan.imports[0] = type(">"), plan.import_count = 1, imports[0] = slot_of((void *)switches), code(0, CALL, 0), plan.start = 0;
  printf("a start function that switches: %s", name(install(slot + 4)));
  printf("%s\n", order), order[0] = 0;
#ifdef __wasm_exception_handling__
  int came = setjmp(jump);
  if (!came) calling(slot + 5, jumps)();
  check("a jump through made code", came, 7);
#endif
}

// ---- Calls through a pointer of another type, and slots that change type. ----

static void casts(void) {
  int slot = code_slots(1), exact = 0;
  long long (*wide)(long long) = (long long (*)(long long))(uintptr_t)slot;
  one narrow = (one)(uintptr_t)slot;
  for (int round = 0; round < 3; round++) {
    plan_add(5), install(slot);
    exact += narrow(1) + narrow(1);
    begin(), code(type("l>l"), GET, 0, 0x42, 1, 0x7c), install(slot);
    exact += wide(1) + wide(1);
  }
  check("exact types, the slot's type changing", exact, 3 * (12 + 4));
  plan_add(5), install(slot);
  check("called with another type", wide(1), 6);
  check("called with too many", ((two)(uintptr_t)slot)(1, 9), 6);
  code_fill(slot, 1, (void *)missing);
  check("filled, and called with another type", (int)wide(1), -1);
}

/** Made code of a type that nothing in the program has, called by made code alone. */
static void ended(void) {
  int slot = code_slots(1);
  begin(), plan.imports[0] = type("i>"), plan.import_count = 1, imports[0] = slot_of((void *)exit), code(type(">"), CONST, 3, CALL, 0), plan.start = 0;
  puts("exits from a start function");
  fflush(stdout);
  install(slot);
  puts("still here");
}

#ifndef __wasm_exception_handling__
#include <sys/wait.h>
static void forks(void) {
  int slot = code_slots(2), status;
  code_fill(slot, 1, (void *)missing), plan_add(1), install(slot + 1);
  fflush(stdout);
  if (!fork()) {
    // The numbers are the parent's; what they hold is this thread's to put there.
    code_fill(slot, 2, (void *)missing);
    check("child, filled", ((one)(uintptr_t)(slot + 1))(4), -4);
    plan_add(2), install(slot + 1);
    check("child, installed", ((one)(uintptr_t)(slot + 1))(4), 6);
    check("child, the next slot", code_slots(1), slot + 2);
    fflush(stdout);
    _exit(0);
  }
  wait(&status);
  check("parent", ((one)(uintptr_t)(slot + 1))(4), 5);
}
#endif

int main(int argc, char **argv) {
  const char *part = argc > 1 ? argv[1] : "";
  if (!strcmp(part, "basics")) basics();
  if (!strcmp(part, "threads")) threads();
  if (!strcmp(part, "rules")) rules();
  if (!strcmp(part, "high")) high();
  if (!strcmp(part, "growth")) growth();
  if (!strcmp(part, "beside")) beside(argc > 2 ? argv[2] : 0);
  if (!strcmp(part, "frames")) frames();
  if (!strcmp(part, "casts")) casts();
  if (!strcmp(part, "ended")) ended();
#ifndef __wasm_exception_handling__
  if (!strcmp(part, "forks")) forks();
#endif
  return 0;
}
#endif
