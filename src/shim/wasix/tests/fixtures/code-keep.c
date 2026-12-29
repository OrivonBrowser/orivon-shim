// builds: exceptions asyncify dynamic
// link: -Wl,--growable-table -Wl,--export=program_table -Wl,--export=program_count -Wl,--export=program_tag
// Code a program makes that imports by name (`code_keep`, module "x"): what a compiler of C cannot declare is made by a
// kept module, and the modules after it use it. One subcommand for each thing a test looks at. What made code answers is
// held against the same thing done by the C compiler's code.
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "orivon.h"

#define HOST(name) __attribute__((import_module("orivon_32v1"), import_name(#name)))
HOST(code_slots) int code_slots(int count);
HOST(code_fill) int code_fill(int first, int count, void *function);
HOST(code_install) int code_install(const void *bytes, int length, const unsigned *imports, int import_count, const unsigned *slots, int slot_count);
HOST(code_keep) int code_keep(const void *bytes, int length);

// ---- What the program exports, beside its functions: a table, a global and a tag, as an assembler declares them. ----

__asm__(
  ".tabletype __indirect_function_table, funcref\n.globl program_table\n.globl program_count\n.globl program_tag\n.globl count\n.globl call_at\n"
  ".tabletype program_table, funcref, 4\nprogram_table:\n"
  ".section .globals,\"\",@\n.globaltype program_count, i32\nprogram_count:\n"
  ".section .tags,\"\",@\n.tagtype program_tag i32\nprogram_tag:\n"
  ".section .text.count,\"\",@\ncount:\n.functype count () -> (i32)\nglobal.get program_count\nend_function\n"
  ".section .text.call_at,\"\",@\ncall_at:\n.functype call_at (i32, i32) -> (i32)\n"
  "local.get 0\nlocal.get 1\ncall_indirect program_table, (i32) -> (i32)\nend_function\n"
  ".globl slots_there\n.section .text.slots_there,\"\",@\nslots_there:\n.functype slots_there () -> (i32)\ntable.size __indirect_function_table\nend_function\n"
  ".section .text,\"\",@\n");
/** How long the function table is. */
int slots_there(void);
int count(void);
/** What `program_table` holds at `slot`, called with `x`. */
int call_at(int x, int slot);

#define EXPORT(name) __attribute__((export_name(#name)))
static _Thread_local int missed;
/** What a slot of the typed table holds until it is given code. */
EXPORT(missing) int missing(int x) { missed++; return -x; }
EXPORT(twice) int twice(int x) { return 2 * x; }
EXPORT(shadowed) int shadowed(void) { return 1; }

// ---- The modules. ----

/* wat tables
(module
  (type $one (func (param i32) (result i32)))
  (type $pair (func (param i64 f64) (result f64)))
  (import "x" "missing" (func $missing (type $one)))
  (func $none (type $pair) (f64.const -1))
  (table (export "typed") 1 (ref $one) (ref.func $missing))
  (table (export "pairs") 1 (ref $pair) (ref.func $none))
  (global (export "kept") (mut f64) (f64.const 0.5))
  (tag (export "kept_tag") (param i32)))
*/

/* wat grower
(module
  (type $one (func (param i32) (result i32)))
  (type $pair (func (param i64 f64) (result f64)))
  (import "x" "typed" (table $typed 0 (ref $one)))
  (import "x" "pairs" (table $pairs 0 (ref $pair)))
  (import "x" "missing" (func $missing (type $one)))
  (func (export "0") (param $by i32) (result i32) (table.grow $typed (ref.func $missing) (local.get $by)))
  (func (export "1") (param $by i32) (result i32) (table.grow $pairs (table.get $pairs (i32.const 0)) (local.get $by)))
  (func (export "2") (param $slot i32) (table.set $typed (local.get $slot) (ref.func $missing)))
  (func (export "3") (param $x i32) (param $slot i32) (result i32) (call_ref $one (local.get $x) (table.get $typed (local.get $slot)))))
*/

/* wat first
(module
  (type $one (func (param i32) (result i32)))
  (type $pair (func (param i64 f64) (result f64)))
  (type $down (func (param i32 i32) (result i32)))
  (import "x" "memory" (memory 0 65536 shared))
  (import "x" "__indirect_function_table" (table $functions 0 funcref))
  (import "x" "program_table" (table $program 0 funcref))
  (import "x" "typed" (table $typed 0 (ref $one)))
  (import "x" "pairs" (table $pairs 0 (ref $pair)))
  (import "x" "program_count" (global $count (mut i32)))
  (import "x" "kept" (global $kept (mut f64)))
  (import "x" "__stack_pointer" (global $stack (mut i32)))
  (import "x" "twice" (func $twice (type $one)))
  (start $places)
  (elem declare func $thrice $tail $down $half)
  (func $places
    (table.set $typed (i32.const 1) (ref.func $thrice))
    (table.set $typed (i32.const 2) (ref.func $tail))
    (table.set $pairs (i32.const 1) (ref.func $half))
    (table.set $program (i32.const 3) (ref.func $thrice))
    (global.set $count (i32.add (global.get $count) (i32.const 1))))
  (func $thrice (type $one) (i32.add (call $twice (local.get 0)) (local.get 0)))
  (func $tail (type $one) (return_call_indirect $typed (type $one) (i32.add (local.get 0) (i32.const 1)) (i32.const 1)))
  (func $half (type $pair) (f64.add (f64.mul (local.get 1) (f64.const 0.5)) (f64.convert_i64_s (local.get 0))))
  (func $down (type $down)
    (if (i32.eqz (local.get 0)) (then (return (local.get 1))))
    (return_call_ref $down (i32.sub (local.get 0) (i32.const 1)) (i32.add (local.get 1) (i32.const 3)) (ref.func $down)))
  (func (export "0") (param $x i32) (param $slot i32) (result i32) (call_ref $one (local.get $x) (table.get $typed (local.get $slot))))
  (func (export "1") (type $down) (return_call $down (local.get 0) (local.get 1)))
  (func (export "2") (param $a i32) (param $b i32) (result f64)
    (global.set $kept (f64.add (global.get $kept) (f64.const 1)))
    (f64.add (global.get $kept) (call_indirect $pairs (type $pair) (i64.extend_i32_s (local.get $a)) (f64.convert_i32_s (local.get $b)) (i32.const 1))))
  (func (export "3") (result i32) (global.get $stack))
  (func (export "4") (param $to i32) (param $from i32) (param $length i32)
    (local $all v128)
    (memory.copy (local.get $to) (local.get $from) (local.get $length))
    (memory.fill (i32.add (local.get $to) (local.get $length)) (i32.const 0x5a) (i32.const 16))
    (local.set $all (i32x4.add (v128.load (local.get $to)) (v128.const i32x4 1 2 3 4)))
    (v128.store (local.get $to) (local.get $all))
    (drop (i32.atomic.rmw.add (i32.add (local.get $to) (i32.const 16)) (i32.const 7))))
  (func (export "5") (param $slot i32) (param $x i32) (result i32) (call_indirect $functions (type $one) (local.get $x) (local.get $slot))))
*/

/* wat throws
(module
  (type $of (func (param i32)))
  (import "x" "kept_tag" (tag $kept (param i32)))
  (import "x" "program_tag" (tag $program (param i32)))
  (func (export "0") (param $x i32) (param $which i32) (result i32)
    (if (local.get $which) (then (throw $kept (local.get $x))) (else (throw $program (local.get $x))))
    (i32.const 0)))
*/

/* wat catches
(module
  (type $two (func (param i32 i32) (result i32)))
  (import "x" "kept_tag" (tag $kept (param i32)))
  (import "x" "program_tag" (tag $program (param i32)))
  (import "e" "0" (func $throws (type $two)))
  (func (export "0") (param $x i32) (param $which i32) (result i32)
    (i32.add (i32.const 1000) (block $kept (result i32)
      (return (i32.sub (i32.const 0) (block $program (result i32)
        (try_table (result i32) (catch $kept $kept) (catch $program $program)
          (call $throws (local.get $x) (local.get $which))))))))))
*/

/* wat second
(module
  (func (export "shadowed") (result i32) (i32.const 2))
  (func (export "added") (result i32) (i32.const 20)))
*/
/* wat third
(module
  (import "x" "shadowed" (func $before (result i32)))
  (func (export "shadowed") (result i32) (i32.add (call $before) (i32.const 1))))
*/
/* wat asks
(module
  (import "x" "shadowed" (func $shadowed (result i32)))
  (import "x" "added" (func $added (result i32)))
  (func (export "0") (result i32) (i32.add (call $shadowed) (call $added))))
*/
/* wat unknown
(module (import "x" "nobody" (func $nobody)) (func (export "0") (call $nobody)))
*/
/* wat unknown_reference
(module (import "x" "nobody_either" (global $any externref)) (func (export "0") (result i32) (ref.is_null (global.get $any))))
*/
/* wat inherited
(module (import "x" "toString" (global $any externref)) (func (export "0") (result i32) (ref.is_null (global.get $any))))
*/
/* wat of_another_type
(module (type $other (func (param i64) (result i32))) (import "x" "typed" (table 0 (ref $other))) (func (export "0") (result i32) (table.size 0)))
*/
/* wat kept_then_traps
(module (global (export "half_kept") i32 (i32.const 1)) (start $traps) (func $traps (unreachable)))
*/
/* wat asks_half
(module (import "x" "half_kept" (global $any i32)) (func (export "0") (result i32) (global.get $any)))
*/

/* wat hinted
(module
  (import "x" "memory" (memory 0 65536 shared))
  (func (export "0") (param $at i32) (param $by i32) (result i32)
    (local $left i32) (local $sum i32)
    (local.set $left (i32.const 100))
    (loop $again
      (local.set $sum (i32.add (local.get $sum) (i32.atomic.rmw.add (local.get $at) (local.get $by))))
      (memory.fill (i32.add (local.get $at) (i32.const 4)) (local.get $left) (i32.const 8))
      (@metadata.code.branch_hint "\00")
      (if (i32.eq (local.get $left) (i32.const 50)) (then (i32.atomic.store offset=12 (local.get $at) (local.get $sum))))
      (@metadata.code.branch_hint "\01")
      (br_if $again (local.tee $left (i32.sub (local.get $left) (i32.const 1)))))
    (local.get $sum)))
*/

/* wat replaced
(module
  (type $one (func (param i32) (result i32)))
  (import "x" "typed" (table $typed 0 (ref $one)))
  (start $places)
  (elem declare func $made)
  (func $places (table.set $typed (i32.const 0x0fffffff) (ref.func $made)))
  (func $made (type $one) (i32.add (local.get 0) (i32.const 0x0ffffffe))))
*/

// ---- What the program itself has. ----

typedef int (*one)(int);
typedef int (*two)(int, int);
static void check(const char *what, long long got, long long wanted) {
  if (got == wanted) printf("%s: ok\n", what);
  else printf("%s: %lld, not %lld\n", what, got, wanted);
}
static const char *name(int result) {
  return result == 0 ? "0" : result == -EINVAL ? "-EINVAL" : result == -EFAULT ? "-EFAULT" : result == -ENOTSUP ? "-ENOTSUP" : result == -ENOMEM ? "-ENOMEM" : "another";
}
#define said(what, result) do { int r_ = (result); printf("%s: %s\n", what, name(r_)); } while (0)
#define kept(module) code_keep(module, sizeof module)
/** Installs a module whose exports "0", "1", ... go in `count` slots from `slot` on. */
static int install(const void *module, int length, int slot, int count) {
  unsigned slots[8];
  for (int i = 0; i < count; i++) slots[i] = slot + i;
  return code_install(module, length, 0, 0, slots, count);
}
#define installed(module, slot, count) install(module, sizeof module, slot, count)
#define AT(type, slot) ((type)(uintptr_t)(slot))

/** The typed tables, `length` slots long, and what grows, empties and calls them in the four slots from `slot` on. */
static int tables_of(int slot, int length) {
  if (kept(tables) || installed(grower, slot, 4)) return -1;
  return AT(one, slot)(length - 1) == 1 && AT(one, slot + 1)(length - 1) == 1 ? 0 : -1;
}

static int counts_down(int left, int sum) { while (left--) sum += 3; return sum; }

static void basics(void) {
  printf("there: %d\n", (int)(orivon_call(1000000, 0, 0, 0) >> 4 & 1));
  int slot = code_slots(12), before = slots_there();
  check("tables of one type", tables_of(slot, 4), 0);
  check("the function table is as long", slots_there(), before);
  int made = slot + 4;
  said("a module that fills them as it starts", installed(first, made, 6));
  check("its start function counted", count(), 1);
  check("call_ref of what a typed table holds", AT(two, made)(5, 1), 3 * 5);
  check("return_call_indirect through one", AT(two, made)(5, 2), 3 * 6);
  check("a slot with no code", AT(two, made)(5, 3), missing(5));
  check("an older module calls what a later one put there", AT(two, slot + 3)(7, 1), 3 * 7);
  check("return_call_ref, a million deep", AT(two, made + 1)(1000000, 5), counts_down(1000000, 5));
  double (*mixed)(int, int) = AT(double (*)(int, int), made + 2);
  check("a second typed table, and a global kept", (long long)(100 * mixed(3, 9)), (long long)(100 * (1.5 + 3 + 9 * 0.5)));
  check("which keeps its value", (long long)(100 * mixed(3, 9)), (long long)(100 * (2.5 + 3 + 9 * 0.5)));
  int here;
  int stack = AT(int (*)(void), made + 3)();
  check("the stack pointer", stack <= (int)(uintptr_t)&here && (int)(uintptr_t)&here - stack < 4096, 1);
  check("the program's own table", call_at(8, 3), 3 * 8);
  check("the program's function table", AT(two, made + 5)((int)(uintptr_t)twice, 21), 42);
  int from[8] = { 10, 20, 30, 40, 50, 60, 70, 80 }, to[12], by_c[12];
  memset(to, 0, sizeof to), memset(by_c, 0, sizeof by_c);
  AT(void (*)(int *, int *, int), made + 4)(to, from, 32);
  memcpy(by_c, from, 32), memset(by_c + 8, 0x5a, 16);
  for (int i = 0; i < 4; i++) by_c[i] += i + 1;
  by_c[4] += 7;
  check("memory.copy, memory.fill, v128 and an atomic", memcmp(to, by_c, sizeof to), 0);
  AT(void (*)(int), slot + 2)(1);
  check("a slot emptied again", AT(two, made)(5, 1), -5);
}

static void tags(void) {
  int slot = code_slots(6);
  unsigned from[1] = { slot + 4 }, into[1] = { slot + 5 };
  check("tables of one type", tables_of(slot, 2), 0);
  said("throws", installed(throws, slot + 4, 1));
  said("catches", code_install(catches, sizeof catches, from, 1, into, 1));
  check("a tag kept code made, thrown in one module and caught in another", AT(two, slot + 5)(7, 1), 1007);
  check("the program's own tag", AT(two, slot + 5)(7, 0), -7);
}

static void names(void) {
  int slot = code_slots(2), (*asked)(void) = AT(int (*)(void), slot);
  code_fill(slot, 1, (void *)shadowed);
  said("before its names are kept", installed(asks, slot, 1));
  check("the slot is as it was", asked(), 1);
  said("kept", kept(second));
  said("then", installed(asks, slot, 1));
  check("the kept one goes before the program's", asked(), 22);
  said("kept again", kept(third));
  check("what is installed keeps what it was given", asked(), 22);
  said("then", installed(asks, slot, 1));
  check("the latest kept goes first", asked(), 23);
  said("a function nobody exports", installed(unknown, slot, 1));
  said("a reference nobody exports", installed(unknown_reference, slot, 1));
  said("a name every object of JavaScript has", installed(inherited, slot, 1));
  said("kept, a name nobody exports", kept(unknown));
  said("kept, a start function that traps", kept(kept_then_traps));
  said("which kept nothing", installed(asks_half, slot, 1));
  check("tables of one type", (kept(tables)), 0);
  said("a table of another type", installed(of_another_type, slot, 1));
  said("no module", code_keep("not a module", 12));
  said("no bytes", code_keep(tables, 0));
  said("a length below zero", code_keep(tables, -1));
  said("bytes outside the memory", code_keep((void *)0xfffffff0u, 64));
  check("the slot is as it was", asked(), 23);
}

// ---- Many installs, in two threads that each have tables of their own. ----

/** Writes the last bytes of `replaced`'s two numbers, which stand in it with five bytes each. */
static void number_at(unsigned char *module, int length, unsigned marked, unsigned value) {
  unsigned char find[5], put[5];
  for (int i = 0; i < 5; i++) find[i] = (marked >> 7 * i & 127) | (i < 4 ? 128 : 0), put[i] = (value >> 7 * i & 127) | (i < 4 ? 128 : 0);
  // The number is signed: 0x0fffffff takes five bytes, the last of them 0.
  for (int at = 0; at + 5 <= length; at++) if (!memcmp(module + at, find, 5)) { memcpy(module + at, put, 5); return; }
  puts("the module has no such number");
  exit(1);
}
#define INSTALLS 5000
#define SPOTS 1250
static int shared_slot;
static void *installs(void *which) {
  int me = (int)(intptr_t)which, wrong = 0, slot = shared_slot + 4 * me;
  if (installed(grower, slot, 4) != -EINVAL) wrong++; // another thread's tables are not this one's
  if (tables_of(slot, SPOTS)) return (void *)-1;
  two at = AT(two, slot + 3);
  unsigned char module[sizeof replaced];
  for (int i = 0; i < INSTALLS; i++) {
    // Each spot is given code four times: what it held goes.
    int spot = i % SPOTS;
    if (i < SPOTS && at(9, spot) != -9) wrong++;
    memcpy(module, replaced, sizeof replaced);
    number_at(module, sizeof module, 0x0fffffff, spot), number_at(module, sizeof module, 0x0ffffffe, i * 3 + me);
    if (code_install(module, sizeof module, 0, 0, 0, 0)) wrong++;
    if (at(9, spot) != 9 + i * 3 + me) wrong++;
  }
  for (int spot = 0; spot < SPOTS; spot++) if (at(1, spot) != 1 + (INSTALLS - SPOTS + spot) * 3 + me) wrong++;
  if (missed != SPOTS) wrong++;
  return (void *)(intptr_t)wrong;
}
static void threads(void) {
  pthread_t running[2];
  void *wrong;
  shared_slot = code_slots(12);
  for (int i = 0; i < 2; i++) pthread_create(&running[i], 0, installs, (void *)(intptr_t)(i + 1));
  for (int i = 0; i < 2; i++) pthread_join(running[i], &wrong), check("a thread's 5,000", (intptr_t)wrong, 0);
  check("the first thread's, after", (intptr_t)installs(0), 0);
}

// ---- A batch: 64 functions of one module, which the module puts in the typed table with a segment. ----

struct bytes { unsigned char *at; int length; };
static void byte(struct bytes *b, int value) { b->at[b->length++] = (unsigned char)value; }
static void leb(struct bytes *b, unsigned value) { do { byte(b, (value & 127) | (value > 127 ? 128 : 0)); value >>= 7; } while (value); }
static void put(struct bytes *b, const void *from, int length) { memcpy(b->at + b->length, from, length); b->length += length; }
static void section(struct bytes *b, int id, struct bytes *content) { byte(b, id); leb(b, content->length); put(b, content->at, content->length); content->length = 0; }
static void batch(void) {
  static unsigned char whole[4096], part_[4096];
  struct bytes out = { whole, 0 }, part = { part_, 0 };
  int slot = code_slots(4), wrong = 0;
  check("tables of one type", tables_of(slot, 100), 0);
  put(&out, "\0asm\1\0\0\0", 8);
  put(&part, "\1\x60\1\x7f\1\x7f", 6), section(&out, 1, &part);
  put(&part, "\1\1x\5typed\1\x64\0\0\0", 14), section(&out, 2, &part);
  leb(&part, 64);
  for (int i = 0; i < 64; i++) leb(&part, 0);
  section(&out, 3, &part);
  put(&part, "\1\6\0\x41\x1e\x0b\x64\0", 8), leb(&part, 64); // from slot 30 on
  for (int i = 0; i < 64; i++) put(&part, "\xd2", 1), leb(&part, i), byte(&part, 0x0b);
  section(&out, 9, &part);
  leb(&part, 64);
  for (int i = 0; i < 64; i++) put(&part, "\x07\0\x20\0\x41", 5), byte(&part, i), put(&part, "\x6c\x0b", 2); // x * i, i < 64
  section(&out, 10, &part);
  said("64 functions", code_install(whole, out.length, 0, 0, 0, 0));
  for (int i = 0; i < 64; i++) if (AT(two, slot + 3)(11, 30 + i) != 11 * i) wrong++;
  if (AT(two, slot + 3)(11, 29) != -11 || AT(two, slot + 3)(11, 94) != -11) wrong++;
  check("each in its place", wrong, 0);
}

static void hints(void) {
  int slot = code_slots(1), all[4] = { 0 }, sum = 0, at_half = 0;
  said("with hints and atomics", installed(hinted, slot, 1));
  int got = AT(int (*)(int *, int), slot)(all, 3);
  for (int left = 100, value = 0; left; left--) { sum += value; value += 3; if (left == 50) at_half = sum; }
  check("its sum", got, sum);
  check("its branches", all[3], at_half);
  check("its memory", all[0] == 300 && all[1] == 0x01010101 && all[2] == 0x01010101, 1);
}

static void high(void) {
  // Reserved pages cost nothing until they are touched.
  unsigned long pages = __builtin_wasm_memory_grow(0, 0x8800);
  if (pages == (unsigned long)-1) { puts("no memory above 2 GB"); return; }
  unsigned char *top = (unsigned char *)((uintptr_t)(pages + 0x8800 - 4) * 65536);
  int slot = code_slots(1);
  check("above 2 GB", (uintptr_t)top > 0x80000000u, 1);
  memcpy(top + 1, second, sizeof second), memcpy(top + 5000, asks, sizeof asks);
  said("kept", code_keep(top + 1, sizeof second));
  said("installed", install(top + 5000, sizeof asks, slot, 1));
  check("called", AT(int (*)(void), slot)(), 22);
}

int main(int argc, char **argv) {
  const char *part = argc > 1 ? argv[1] : "";
  if (!strcmp(part, "basics")) basics();
  if (!strcmp(part, "tags")) tags();
  if (!strcmp(part, "names")) names();
  if (!strcmp(part, "threads")) threads();
  if (!strcmp(part, "batch")) batch();
  if (!strcmp(part, "hints")) hints();
  if (!strcmp(part, "high")) high();
  return 0;
}
