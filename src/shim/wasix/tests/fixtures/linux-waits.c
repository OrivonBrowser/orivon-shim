// builds: asyncify
// Waits that ended for no one (linux-waits.test.ts): fork in a context made by makecontext, the child switching to a
// context that was waiting; a thread made after vfork; and one port for the IPv4 and the IPv6-only wildcard.
#define _GNU_SOURCE
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <ucontext.h>
#include <unistd.h>

static ucontext_t home, first, second;
static char stacks[2][1 << 17];
static int steps;

static int ended(pid_t pid) { int status = 0; waitpid(pid, &status, 0); return WIFEXITED(status) ? WEXITSTATUS(status) : -1; }
static void make(ucontext_t *context, int n, void (*body)(void)) {
  getcontext(context);
  context->uc_stack.ss_sp = stacks[n];
  context->uc_stack.ss_size = sizeof stacks[n];
  context->uc_link = &home;
  makecontext(context, body, 0);
}
static void second_body(void) { for (;;) { steps++; swapcontext(&second, &first); } }
static void first_body(void) {
  swapcontext(&first, &second);
  fflush(stdout);
  pid_t pid = fork();
  if (!pid) { swapcontext(&first, &second); printf("child: steps %d\n", steps); fflush(stdout); _exit(5); }
  printf("parent: child %d, steps %d\n", ended(pid), steps);
}
static void *same(void *value) { return value; }

int main(void) {
  make(&first, 0, first_body);
  make(&second, 1, second_body);
  swapcontext(&home, &first);
  pthread_t one, two;
  void *got = 0;
  pthread_create(&one, 0, same, 0);
  pid_t pid = vfork();
  if (!pid) _exit(4);
  printf("vfork: child %d\n", ended(pid));
  pthread_join(one, 0);
  pthread_create(&two, 0, same, (void *)7);
  pthread_join(two, &got);
  printf("a new thread: %d\n", got == (void *)7);
  int only = 1, four = socket(AF_INET, SOCK_STREAM, 0), six = socket(AF_INET6, SOCK_STREAM, 0);
  struct sockaddr_in a = { .sin_family = AF_INET };
  socklen_t length = sizeof a;
  bind(four, (struct sockaddr *)&a, sizeof a);
  listen(four, 1);
  getsockname(four, (struct sockaddr *)&a, &length);
  setsockopt(six, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
  struct sockaddr_in6 b = { .sin6_family = AF_INET6, .sin6_port = a.sin_port };
  printf("v6only: bind %d", bind(six, (struct sockaddr *)&b, sizeof b));
  printf(", listen %d\n", listen(six, 1));
  return 0;
}
