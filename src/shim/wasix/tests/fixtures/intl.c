// What a program asks of the engine's Intl through `orivon_32v1.intl` (guest/local/intl.ts), told in lines of text.
// Each argument names a part: `services`, `errors`, `texts`, `threads`, `many`.

#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "orivon.h"

__attribute__((import_module("orivon_32v1"), import_name("intl")))
int orivon_intl(int op, int handle, const void *in, uint32_t in_length, void *out, uint32_t out_length);

enum { ANSWER, CLOSE, COMPARE, SUPPORTED, OPEN, CANONICAL = 16, RESOLVED = 17 };
enum { COLLATOR = 1 };

typedef struct { uint16_t units[4096]; uint32_t length; } text;

static text *wide(const char *ascii) {
  static _Thread_local text made[4];
  static _Thread_local int next;
  text *t = &made[next++ % 4];
  t->length = strlen(ascii);
  for (uint32_t i = 0; i < t->length; i++) t->units[i] = (unsigned char)ascii[i];
  return t;
}

/** The answer of an operation that gives a text, or its errno and what the engine said. */
static const char *said(int op, int handle, const char *in) {
  static _Thread_local char line[8192];
  uint16_t out[4096];
  text *given = wide(in);
  int length = orivon_intl(op, handle, given->units, given->length, out, 4096);
  int at = 0;
  if (length < 0) {
    at = snprintf(line, sizeof line, "%s ", length == -EINVAL ? "EINVAL" : length == -EBADF ? "EBADF" : length == -ENOSYS ? "ENOSYS" : "other");
    length = length == -EINVAL ? orivon_intl(ANSWER, 0, NULL, 0, out, 4096) : 0;
  }
  for (int i = 0; i < length; i++) line[at++] = (char)(out[i] < 128 ? out[i] : '?');
  line[at] = 0;
  return line;
}

static int open_collator(const char *request) {
  text *given = wide(request);
  return orivon_intl(OPEN, COLLATOR, given->units, given->length, NULL, 0);
}

static int compare(int handle, const char *a, const char *b) {
  text *left = wide(a), *right = wide(b);
  return orivon_intl(COMPARE, handle, left->units, left->length, right->units, right->length);
}

static void services(void) {
  printf("functions: %lld\n", orivon_syscall(1000000, 0, 0, 0, 0, 0, 0));
  int plain = open_collator("{\"locales\":{\"0\":\"en\"}}");
  int numeric = open_collator("{\"locales\":{\"0\":\"en\"},\"options\":{\"numeric\":true,\"sensitivity\":\"base\"}}");
  printf("handles: %d %d\n", plain, numeric);
  printf("a B: %d, 10 9: %d, a A: %d, A a: %d\n", compare(plain, "a", "B"), compare(plain, "10", "9"), compare(plain, "a", "A"), compare(plain, "A", "a"));
  printf("numeric 10 9: %d, a A: %d, empty: %d\n", compare(numeric, "10", "9"), compare(numeric, "a", "A"), compare(numeric, "", ""));
  printf("resolved: %s\n", said(RESOLVED, numeric, ""));
  printf("supported: %s\n", said(SUPPORTED, COLLATOR, "{\"locales\":{\"0\":\"de-AT\",\"1\":\"xx\"}}"));
  printf("canonical: %s\n", said(CANONICAL, 0, "EN-latn-us"));
  printf("close: %d, again: %d\n", orivon_intl(CLOSE, plain, NULL, 0, NULL, 0), orivon_intl(CLOSE, plain, NULL, 0, NULL, 0) == -EBADF);
  printf("closed: %d, taken again: %d\n", compare(plain, "a", "b") == -EBADF, open_collator("{}") == plain);
}

static void errors(void) {
  static uint16_t units[8];
  int collator = open_collator("{}");
  printf("tag: %s\n", said(CANONICAL, 0, "a_b"));
  printf("option: %d %s\n", open_collator("{\"options\":{\"usage\":\"x\"}}") == -EINVAL, said(ANSWER, 0, ""));
  printf("not JSON: %d\n", open_collator("{") == -EINVAL);
  printf("kinds: %d %d %d\n", orivon_intl(OPEN, 0, units, 0, NULL, 0) == -ENOSYS, orivon_intl(OPEN, 99, units, 0, NULL, 0) == -ENOSYS, orivon_intl(SUPPORTED, -1, units, 0, NULL, 0) == -ENOSYS);
  printf("operations: %s%s%s\n", said(5, 0, ""), said(-1, 0, ""), said(9999, 0, ""));
  printf("handles: %s%s%s\n", said(RESOLVED, 0, ""), said(RESOLVED, 99, ""), said(RESOLVED, -1, ""));
  printf("odd address: %d\n", orivon_intl(COMPARE, collator, (char *)units + 1, 1, units, 1) == -EFAULT);
  printf("outside: %d %d\n", orivon_intl(COMPARE, collator, (void *)0xfffffff0, 64, units, 1) == -EFAULT, orivon_intl(COMPARE, collator, units, 0xffffffff, units, 1) == -EFAULT);
  printf("answer outside: %d\n", orivon_intl(RESOLVED, collator, units, 0, (void *)0xfffffff0, 4096) == -EFAULT);
}

static void texts(void) {
  // Half of a surrogate pair is a character of its own; it comes back as it went, in the words of an error.
  uint16_t half[] = {0xd83d}, other[] = {0xd83e}, out[256];
  int collator = open_collator("{}");
  printf("halves: %d %d\n", orivon_intl(COMPARE, collator, half, 1, half, 1), orivon_intl(COMPARE, collator, half, 1, other, 1));
  // An answer that does not fit tells its length and waits.
  text *given = wide("de-latn-at");
  uint16_t *small = out;
  int length = orivon_intl(CANONICAL, 0, given->units, given->length, small, 3);
  int taken = orivon_intl(ANSWER, 0, NULL, 0, out, 256);
  printf("too long: %d %d %c%c\n", length, taken, out[0], out[taken - 1]);
  // Longer than one piece of what String.fromCharCode takes.
  uint32_t long_length = 100000;
  uint16_t *a = malloc(long_length * 2), *b = malloc(long_length * 2);
  for (uint32_t i = 0; i < long_length; i++) a[i] = b[i] = (uint16_t)('a' + i % 26);
  int same = orivon_intl(COMPARE, collator, a, long_length, b, long_length);
  b[long_length - 1] = 'z' + 1;
  printf("long: %d %d\n", same, orivon_intl(COMPARE, collator, a, long_length, b, long_length));
  // Memory taken after the first call.
  uint16_t *far = malloc(64 << 20);
  uint16_t *end = far + (32 << 20) - 2;
  end[0] = 'a', end[1] = 'b';
  printf("grown: %d\n", orivon_intl(COMPARE, collator, end, 1, end + 1, 1));
}

static void *in_thread(void *given) {
  // A thread has handles of its own: the main thread's number opens nothing here until this thread has one.
  printf("thread, before: %d\n", compare(1, "a", "b") == -EBADF);
  int own = open_collator("{\"options\":{\"numeric\":true}}");
  printf("thread: %d, %d\n", own, compare(own, "10", "9"));
  return NULL;
}

static void threads(void) {
  int plain = open_collator("{}");
  printf("main: %d, %d\n", plain, compare(plain, "10", "9"));
  fflush(stdout);
  pthread_t thread;
  pthread_create(&thread, NULL, in_thread, NULL);
  pthread_join(thread, NULL);
  printf("main, after: %d\n", compare(plain, "10", "9"));
}

static void many(void) {
  int highest = 0;
  for (int i = 0; i < 2000; i++) {
    int handle = open_collator("{}");
    if (handle > highest) highest = handle;
    orivon_intl(CLOSE, handle, NULL, 0, NULL, 0);
  }
  printf("highest: %d\n", highest);
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IOFBF, 1 << 16);
  if (strcmp(argv[1], "services") == 0) services();
  if (strcmp(argv[1], "errors") == 0) errors();
  if (strcmp(argv[1], "texts") == 0) texts();
  if (strcmp(argv[1], "threads") == 0) threads();
  if (strcmp(argv[1], "many") == 0) many();
  fflush(stdout);
  return 0;
}
