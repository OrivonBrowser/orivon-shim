// builds: exceptions
// link: -Wl,--growable-table
// Code a program makes that imports what neither the program nor the host gave it: names that a JavaScript object has by
// itself. Each is to be refused; `ran` is what the code got of the host where it was not.
#include <errno.h>
#include <stdio.h>

#define HOST(name) __attribute__((import_module("orivon_32v1"), import_name(#name)))
HOST(code_slots) int code_slots(int count);
HOST(code_install) int code_install(const void *bytes, int length, const unsigned *imports, int import_count, const unsigned *slots, int slot_count);
HOST(code_keep) int code_keep(const void *bytes, int length);

/* wat of_module
(module
  (import "constructor" "constructor" (func $function (result externref)))
  (func (export "0") (result i32) (i32.eqz (ref.is_null (call $function)))))
*/
/* wat of_numbers
(module
  (import "e" "toString" (func $text (result externref)))
  (func (export "0") (result i32) (i32.eqz (ref.is_null (call $text)))))
*/
/* wat of_shared
(module
  (import "env" "toString" (func $text (result externref)))
  (func (export "0") (result i32) (i32.eqz (ref.is_null (call $text)))))
*/
/* wat of_names
(module
  (import "x" "toString" (func $text (result externref)))
  (func (export "0") (result i32) (i32.eqz (ref.is_null (call $text)))))
*/

/** Asks for the memory programs share, which made code imports from a module of its own. */
__attribute__((export_name("__orivon_shared_always"))) void shares(void) {}

static void try(const char *what, const void *bytes, int length) {
  unsigned slot = code_slots(1);
  int answer = code_install(bytes, length, 0, 0, &slot, 1);
  printf("%s: %s", what, answer == -EINVAL ? "-EINVAL" : answer == 0 ? "installed" : "?");
  if (answer == 0) printf(", ran: %d", ((int (*)(void))slot)());
  printf(", kept: %s\n", code_keep(bytes, length) == -EINVAL ? "-EINVAL" : "yes");
}

int main(void) {
  try("a module's name", of_module, sizeof of_module);
  try("a name beside the numbers", of_numbers, sizeof of_numbers);
  try("a name beside the program's", of_names, sizeof of_names);
  try("a name beside the shared memory", of_shared, sizeof of_shared);
  return 0;
}
