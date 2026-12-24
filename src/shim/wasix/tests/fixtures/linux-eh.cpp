// builds: asyncify
// C++ exceptions in a program that can fork. Built with wasix++; each argument prints what Linux prints for it.
#include <csetjmp>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <stdexcept>
#include <string>
#include <sys/wait.h>
#include <thread>
#include <unistd.h>

struct Base { virtual ~Base() {} virtual const char *what() const { return "base"; } };
struct Other { int tag = 7; };
struct Derived : Other, Base { const char *what() const override { return "derived"; } };
struct Noisy { int depth; ~Noisy() { printf("drop %d\n", depth); } };

static void deep(int depth) {
  Noisy one{depth};
  if (depth == 0) throw std::out_of_range("index 9");
  deep(depth - 1);
}

static int status_of(pid_t child) {
  int status = 0;
  waitpid(child, &status, 0);
  return WIFEXITED(status) ? WEXITSTATUS(status) : 100 + WTERMSIG(status);
}

static pid_t split() {
  fflush(stdout);
  return fork();
}

static int compare(const void *, const void *) { throw std::runtime_error("from qsort"); }

static jmp_buf back;
static void jumps() { longjmp(back, 5); }

static void kinds() {
  try { deep(2); } catch (const std::logic_error &e) { printf("logic %s\n", e.what()); }
  try { static Derived d; throw &d; } catch (Base *b) { printf("pointer %s\n", b->what()); }
  try { throw std::string("text"); } catch (int) { puts("no"); } catch (const std::string &s) { printf("string %s\n", s.c_str()); }
  try { throw 3.5; } catch (int) { puts("no"); } catch (...) { puts("catch all"); }
  try { try { throw 4; } catch (int) { throw; } } catch (int v) { printf("rethrown %d\n", v); }
  int numbers[] = {2, 1};
  try { qsort(numbers, 2, sizeof(int), compare); } catch (const std::exception &e) { printf("%s\n", e.what()); }
  try {
    if (setjmp(back) == 0) { try { jumps(); } catch (...) { puts("no"); } } else throw 6;
  } catch (int v) { printf("jumped, then threw %d\n", v); }
  std::thread other([] { try { throw 8; } catch (int v) { printf("thread caught %d\n", v); } });
  other.join();
}

static void forks() {
  try {
    pid_t child = split();
    if (child == 0) throw 3;
    printf("child of a try %d\n", status_of(child));
  } catch (int v) { fflush(stdout); _exit(v); }
  try { throw 5; } catch (int v) {
    pid_t child = split();
    if (child == 0) {
      try { throw; } catch (int w) { _exit(w + v); }
    }
    printf("child of a catch %d\n", status_of(child));
  }
  try { throw std::runtime_error("still here"); } catch (const std::exception &e) { printf("%s\n", e.what()); }
}

static void nobody() {
  pid_t child = split();
  if (child == 0) throw std::logic_error("nobody");
  printf("child %d\n", status_of(child));
  fflush(stdout);
  throw std::logic_error("nobody");
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  if (strcmp(what, "kinds") == 0) kinds();
  else if (strcmp(what, "forks") == 0) forks();
  else if (strcmp(what, "nobody") == 0) nobody();
  return 0;
}
