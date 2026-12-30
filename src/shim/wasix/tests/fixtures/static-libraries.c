// builds: exceptions shared:one shared:lacks shared:data shared:same
// link: -Wl,--growable-table -Wl,--export-if-defined=__orivon_symbols -Wl,--export-if-defined=__c_longjmp -Wl,--export-if-defined=__wasm_longjmp -Wl,--export-if-defined=__wasm_setjmp -Wl,--export-if-defined=__wasm_setjmp_test
// A program linked statically that opens libraries: what it gives them is the list `__orivon_symbols`, sorted by name,
// and what it exports.
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef int (*unary)(int);

#if defined(LIB_one)
int host_add(int, int);
extern int host_value;
static _Thread_local int calls = 10;
static int constructed;
__attribute__((constructor)) static void construct(void) { constructed = host_add(host_value, 1); }
static int thrice(int x) { return 3 * x; }
int one_constructed(void) { return constructed; }
int one_calls(int by) { return calls += by; }
unary one_thrice(void) { return thrice; }
unary one_host(void) { extern int host_twice(int); return host_twice; }
int one_errno(void) { errno = 7; host_value++; return errno; }
int one_value = 33;
/* The variable by its own name, as Rust's standard library has it. */
extern _Thread_local int errno_itself __asm__("errno");
int one_errno_itself(void) { return errno_itself; }
static void *run(void *at) { *(int *)at = one_calls(1); return 0; }
static jmp_buf back;
int one_jumps(int by) {
	int with = setjmp(back);
	if (with == 0) longjmp(back, by);
	return with;
}
int one_thread(void) {
	pthread_t thread; int got = 0;
	if (pthread_create(&thread, 0, run, &got)) return -1;
	pthread_join(thread, 0);
	return got;
}
#elif defined(LIB_same)
__attribute__((import_module("of_the_program"), import_name("host_add"))) int host_adds(int, int);
int same_adds(int by) { return host_adds(by, 100); }
/* Names that `one` has too, asked through the import a weak definition leaves. */
__attribute__((weak)) int one_calls(int by) { return -by; }
__attribute__((weak)) int one_value = 34;
int same_calls(int by) { return one_calls(by); }
int *same_value(void) { return &one_value; }
#elif defined(LIB_lacks)
int nowhere(int);
int lacks_ask(int x) { return nowhere(x); }
#elif defined(LIB_data)
extern int no_such_datum;
int data_ask(void) { return no_such_datum; }
#else
#define WASIX(name) __attribute__((import_module("wasix_32v1"), import_name(#name)))
WASIX(dlopen) int load(const char *, int, int, char *, int, const char *, int, int *);
WASIX(dlsym) int find(int, const char *, int, char *, int, void *);
__attribute__((import_module("orivon_32v1"), import_name("syscall"))) long long ask(int, long long, long long, long long, long long, long long, long long);
__attribute__((import_module("orivon_32v1"), import_name("code_slots"))) int code_slots(int);
__attribute__((import_module("orivon_32v1"), import_name("code_fill"))) int code_fill(int, int, void *);

int host_value = 41;
int host_add(int a, int b) { return a + b; }
int host_twice(int x) { return 2 * x; }

/** Sorted as strcmp has it, the functions and then the data. */
const struct { unsigned functions, data; struct { const char *name; const void *at; } entries[]; } __orivon_symbols = { 7, 2, {
	{ "__errno_location", __errno_location }, { "aligned_alloc", aligned_alloc }, { "host_add", host_add }, { "host_twice", host_twice }, { "malloc", malloc },
	{ "pthread_create", pthread_create }, { "pthread_join", pthread_join },
	{ "host_value", &host_value }, { "stdout", &stdout } } };

static int open_(const char *path) {
	char why[300]; int handle;
	if (load(path, strlen(path), 0, why, sizeof why, "", 0, &handle) == 0) return handle;
	printf("%s\n", why);
	return 0;
}
static void *sym(int handle, const char *name) {
	char why[300]; void *at;
	if (find(handle, name, strlen(name), why, sizeof why, &at) == 0) return at;
	printf("%s\n", why);
	return 0;
}

static atomic_int opened, seen;
static _Atomic(unary) given;
static int (*itself)(void);
/** Computes and asks the host nothing until the library is there; then calls it through a pointer another thread was given. */
static void *waits(void *arg) {
	(void)arg;
	while (!opened) sched_yield();
	printf("a thread from before: %d %d\n", given(1), given(1));
	return 0;
}
static void *after(void *arg) { (void)arg; printf("a thread from after: %d\n", given(1)); errno = 6; printf("its errno: %d\n", itself()); return 0; }

int main(int argc, char **argv) {
	(void)argc; setvbuf(stdout, 0, _IOLBF, 0);
	if (!strcmp(argv[1], "wrong")) {
		open_("/nothing.so"); open_("/text.so"); open_("/data.so");
		int one = open_("/one.so");
		sym(one, "nothing"); printf("the program's: %d %d\n", sym(1, "host_twice") == (void *)host_twice, sym(1, "host_value") == (void *)&host_value);
		return 0;
	}
	if (!strcmp(argv[1], "lacks")) {
		unary ask = (unary)sym(open_("/lacks.so"), "lacks_ask");
		printf("opened\n");
		return ask(1);
	}
	pthread_t before, later;
	int first = code_slots(5000);
	pthread_create(&before, 0, waits, 0);
	int one = open_("/one.so");
	int second = code_slots(10);
	printf("slots: %d %d\n", code_fill(first, 5000, (void *)host_twice), code_fill(second, 10, (void *)host_twice));
	printf("filled: %d %d\n", ((unary)first)(4), ((unary)(second + 9))(5));
	printf("constructed: %d\n", ((int (*)(void))sym(one, "one_constructed"))());
	unary thrice = ((unary (*)(void))sym(one, "one_thrice"))();
	printf("its pointer: %d, the program's own: %d\n", thrice(5), ((unary (*)(void))sym(one, "one_host"))() == host_twice);
	printf("errno: %d %d, value %d, datum %d\n", ((int (*)(void))sym(one, "one_errno"))(), errno, host_value, *(int *)sym(one, "one_value"));
	itself = (int (*)(void))sym(one, "one_errno_itself");
	errno = 5; printf("errno by its name: %d\n", itself());
	given = (unary)sym(one, "one_calls");
	printf("its own storage: %d\n", given(5));
	opened = 1;
	pthread_join(before, 0);
	pthread_create(&later, 0, after, 0);
	pthread_join(later, 0);
	printf("a thread of its own: %d\n", ((int (*)(void))sym(one, "one_thread"))());
	int same = open_("/same.so");
	printf("another's names: %d %d\n", ((unary)sym(same, "same_calls"))(6), *((int *(*)(void))sym(same, "same_value"))());
	printf("a module of its own: %d\n", ((unary)sym(same, "same_adds"))(1));
	jmp_buf here;
	int with = setjmp(here);
	if (with == 0) longjmp(here, 4);
	printf("jumps: %d %d\n", with, ((unary)sym(one, "one_jumps"))(5));
	printf("opened again: %d\n", open_("/one.so") == one);
	int last = -1, closed[3];
	for (int i = 0; i < 3; i++) closed[i] = ask(10040, one, 0, 0, 0, 0, 0);
	last = open_("/one.so");
	printf("closed: %d %d %d, another: %d, with its first values: %d\n", closed[0], closed[1], closed[2], last != one, ((unary)sym(last, "one_calls"))(1));
	return 0;
}
#endif
