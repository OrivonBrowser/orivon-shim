// builds: exceptions
// link: -Wl,--growable-table
// Code a program makes while it runs, in a program that shares memory with others: it reaches a shared segment too, and
// may be read from one.
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>

#define HOST(name) __attribute__((import_module("orivon_32v1"), import_name(#name)))
HOST(code_slots) int code_slots(int count);
HOST(code_keep) int code_keep(const void *bytes, int length);
HOST(code_install) int code_install(const void *bytes, int length, const unsigned *imports, int import_count, const unsigned *slots, int slot_count);

/** "0" is `i32.atomic.rmw.add(at, more)`, "1" is `i32.load(at)`, over the program's memory. */
static const unsigned char adds[] = {
  0, 'a', 's', 'm', 1, 0, 0, 0,
  1, 12, 2, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f,
  2, 11, 1, 1, 'e', 1, 'm', 2, 3, 0, 0x80, 0x80, 4,
  3, 3, 2, 0, 1,
  7, 9, 2, 1, '0', 0, 0, 1, '1', 0, 1,
  10, 20, 2, 10, 0, 0x20, 0, 0x20, 1, 0xfe, 0x1e, 2, 0, 0x0b, 7, 0, 0x20, 0, 0x28, 2, 0, 0x0b,
};

/** "0" is `x + 1`, with no memory at all. */
static const unsigned char next[] = {
  0, 'a', 's', 'm', 1, 0, 0, 0, 1, 6, 1, 0x60, 1, 0x7f, 1, 0x7f, 3, 2, 1, 0, 7, 5, 1, 1, '0', 0, 0, 10, 9, 1, 7, 0, 0x20, 0, 0x41, 1, 0x6a, 0x0b,
};

/* wat table
(module
  (type $add (func (param i32 i32) (result i32)))
  (import "x" "memory" (memory 0 65536 shared))
  (func $plain (export "plain") (type $add) (i32.atomic.rmw.add (local.get 0) (local.get 1)))
  (table (export "typed") 2 (ref $add) (ref.func $plain)))
*/
/* wat named
(module
  (type $add (func (param i32 i32) (result i32)))
  (import "x" "memory" (memory 0 65536 shared))
  (import "x" "typed" (table $typed 0 (ref $add)))
  (import "x" "plain" (func $plain (type $add)))
  (start $places)
  (elem declare func $two)
  (func $places (table.set $typed (i32.const 1) (ref.func $two)))
  (func $two (type $add)
    (drop (call $plain (local.get 0) (local.get 1)))
    (@metadata.code.branch_hint "\00")
    (if (i32.eqz (i32.load (local.get 0))) (then (return (i32.const -1))))
    (memory.fill (i32.add (local.get 0) (i32.const 4)) (i32.const 1) (i32.const 4))
    (i32.atomic.load (local.get 0)))
  (func (export "0") (param i32 i32 i32) (result i32) (call_ref $add (local.get 0) (local.get 1) (table.get $typed (local.get 2)))))
*/

int main(void) {
  int id = shmget(IPC_PRIVATE, 65536, IPC_CREAT | 0600);
  int *segment = shmat(id, 0, 0), own = 30;
  int first = code_slots(4);
  unsigned slots[2] = { first, first + 1 };
  printf("installed %d\n", code_install(adds, sizeof adds, 0, 0, slots, 2));
  int (*add)(int *, int) = (int (*)(int *, int))(uintptr_t)first;
  int (*load)(int *) = (int (*)(int *))(uintptr_t)(first + 1);
  segment[5] = 10;
  int had = add(&segment[5], 4);
  printf("in the segment %d %d\n", had == 10 && segment[5] == 14, load(&segment[5]) == segment[5]);
  had = add(&own, 4);
  printf("in its own memory %d %d\n", had == 30 && own == 34, load(&own) == own);
  memcpy(segment + 100, adds, sizeof adds);
  slots[0] = first + 2, slots[1] = first + 3;
  printf("from the segment %d\n", code_install(segment + 100, sizeof adds, 0, 0, slots, 2));
  add = (int (*)(int *, int))(uintptr_t)(first + 2);
  printf("called %d\n", add(&segment[5], 1) == 14 && segment[5] == 15);
  printf("without memory %d\n", code_install(next, sizeof next, 0, 0, slots, 1));
  printf("called %d\n", ((int (*)(int))(uintptr_t)slots[0])(41));
  printf("kept %d\n", code_keep(table, sizeof table));
  slots[0] = code_slots(1);
  printf("installed %d\n", code_install(named, sizeof named, 0, 0, slots, 1));
  int (*at)(int *, int, int) = (int (*)(int *, int, int))(uintptr_t)slots[0];
  segment[8] = 1, segment[9] = 0;
  int kept_one = at(&segment[8], 2, 0), new_one = at(&segment[8], 3, 1);
  printf("by name, in the segment %d %d %d\n", kept_one == 1, new_one == 6 && segment[8] == 6, segment[9] == 0x01010101);
  int mine[2] = { 1, 0 };
  kept_one = at(mine, 2, 0), new_one = at(mine, 3, 1);
  printf("by name, in its own memory %d %d %d\n", kept_one == 1, new_one == 6 && mine[0] == 6, mine[1] == 0x01010101);
  return 0;
}
