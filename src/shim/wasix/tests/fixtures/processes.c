// builds: exceptions
// One program for the processes tests: the first argument names the case, `child` cases are what it starts.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <wasi/api_wasix.h>

extern char **environ;
static const char *self;
static volatile int chld_count;
static void on_child(int s) { (void)s; chld_count++; }

static void say(const char *what, int err) { printf("%s=%d\n", what, err); fflush(stdout); }

static void print_status(const char *what, int lost, int status) {
  if (lost) { printf("%s=wait errno %d\n", what, lost); fflush(stdout); return; }
  if (WIFEXITED(status)) printf("%s=exit %d\n", what, WEXITSTATUS(status));
  else if (WIFSIGNALED(status)) printf("%s=signal %d\n", what, WTERMSIG(status));
  else printf("%s=status %d\n", what, status);
  fflush(stdout);
}

static void status_of(const char *what, pid_t pid) {
  int status = -1;
  int lost = waitpid(pid, &status, 0) < 0 ? errno : 0;
  print_status(what, lost, status);
}

// For a child that prints: what the spawn answered is said once the child has ended, or their lines would race.
static void spawned(const char *what, int err, pid_t pid) {
  int status = -1;
  int lost = waitpid(pid, &status, 0) < 0 ? errno : 0;
  say(what, err);
  print_status("child", lost, status);
}

static int spawn(pid_t *pid, const char *path, posix_spawn_file_actions_t *fa, char *const argv[], char *const envp[]) {
  return posix_spawn(pid, path, fa, NULL, argv, envp);
}

static void write_file(const char *path, const char *text) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0755);
  // A host that cannot write yet may have been given the file already.
  if (fd < 0) return;
  if (write(fd, text, strlen(text)) != (ssize_t)strlen(text)) exit(1);
  close(fd);
}

static int child(int argc, char **argv) {
  const char *what = argc > 2 ? argv[2] : "";
  self = argv[0];
  if (!strcmp(what, "args")) {
    for (int i = 0; i < argc; i++) printf("argv[%d]=%s;\n", i, argv[i]);
    return 0;
  }
  if (!strcmp(what, "env")) {
    printf("A=%s FROM_PARENT=%s\n", getenv("A") ? getenv("A") : "-", getenv("FROM_PARENT") ? getenv("FROM_PARENT") : "-");
    return 0;
  }
  if (!strcmp(what, "cwd")) { char buffer[512]; printf("cwd=%s\n", getcwd(buffer, sizeof buffer)); return 0; }
  if (!strcmp(what, "fds")) {
    for (int fd = 0; fd < 30; fd++) if ((fd < 3 || fd > 5) && fcntl(fd, F_GETFD) >= 0) printf("fd%d ", fd);
    printf("\n");
    return 0;
  }
  if (!strcmp(what, "read10")) { char b[8] = {0}; say("read", (int)read(10, b, 7)); printf("got=%s\n", b); return 0; }
  if (!strcmp(what, "ppid")) { printf("ppid-is-parent=%d\n", getppid() == atoi(argv[3])); return 0; }
  if (!strcmp(what, "sleep")) { usleep(200 * 1000); return 5; }
  if (!strcmp(what, "hang")) { for (;;) sleep(1); }
  if (!strcmp(what, "grandchild")) {
    pid_t pid; char *av[] = {"x", "child", "sleep", NULL};
    spawn(&pid, self, NULL, av, environ);
    status_of("grandchild", pid);
    return 3;
  }
  if (!strcmp(what, "exit")) return atoi(argv[3]);
  return 0;
}

int main(int argc, char **argv) {
  self = argv[0];
  if (argc > 1 && !strcmp(argv[1], "child")) return child(argc, argv);
  // The path this program was started by, made absolute so that a case may change folder.
  static char absolute[600];
  if (argv[0][0] != '/') {
    char folder[512] = "";
    if (!getcwd(folder, sizeof folder) || !strcmp(folder, "/")) folder[0] = 0;
    snprintf(absolute, sizeof absolute, "%s/%s", folder, strncmp(argv[0], "./", 2) ? argv[0] : argv[0] + 2);
    self = absolute;
  }
  const char *mode = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IOLBF, 0);

  if (!strcmp(mode, "env")) {
    char *av[] = {"x", "child", "env", NULL};
    char *one[] = {"A=1", NULL};
    char *none[] = {NULL};
    pid_t pid;
    say("spawn", spawn(&pid, self, NULL, av, one)); status_of("child", pid);
    say("spawn-empty", spawn(&pid, self, NULL, av, none)); status_of("child", pid);
    say("spawn-null", spawn(&pid, self, NULL, av, NULL)); status_of("child", pid);
    if (argc > 2) { execve(self, av, one); say("execve", errno); }
    return 0;
  }
  if (!strcmp(mode, "args")) {
    char *av[] = {"x", "child", "args", "with\nnewline", "", "sp ace", NULL};
    pid_t pid;
    int err = spawn(&pid, self, NULL, av, environ);
    spawned("spawn", err, pid);
    execv(self, av);
    say("execv", errno);
    return 1;
  }
  if (!strcmp(mode, "exec3")) {
    // The legacy, newline separated form, and an empty argv.
    __wasi_errno_t e = __wasi_proc_exec3(self, "x\nchild\nargs\ny\n", "A=2\n", __WASI_BOOL_FALSE, "");
    say("exec3", e);
    return 1;
  }
  if (!strcmp(mode, "empty-argv")) {
    char *none[] = {NULL};
    execv(self, none);
    say("execv", errno);
    return 1;
  }
  if (!strcmp(mode, "exec-errors")) {
    write_file("noexec.tmp", "just text\n");
    write_file("empty.tmp", "");
    write_file("plain.tmp", "x");
    mkdir("adir.tmp", 0755);
    char long_name[300]; memset(long_name, 'a', sizeof long_name - 1); long_name[299] = 0;
    char *av[] = {"x", NULL};
    const char *names[] = {"./missing", "plain.tmp/child", "noexec.tmp", "empty.tmp", "adir.tmp", long_name, ""};
    for (int i = 0; i < 7; i++) { execv(names[i], av); say("execv", errno); }
    pid_t pid;
    for (int i = 0; i < 7; i++) { int e = spawn(&pid, names[i], NULL, av, environ); say("spawn", e); if (!e) status_of("child", pid); }
    say("execvp-missing", (execvp("definitely-not-here", av), errno));
    say("spawnp-missing", posix_spawnp(&pid, "definitely-not-here", NULL, NULL, av, environ));
    return 0;
  }
  if (!strcmp(mode, "script")) {
    char line[600];
    snprintf(line, sizeof line, "#!%s child args\n", self);
    write_file("script.tmp", line);
    char *av[] = {"given", "tail", NULL};
    pid_t pid;
    int err = spawn(&pid, "./script.tmp", NULL, av, environ);
    spawned("spawn", err, pid);
    write_file("loop.tmp", "#!./loop.tmp\n");
    say("loop", spawn(&pid, "./loop.tmp", NULL, av, environ));
    return 0;
  }
  if (!strcmp(mode, "search")) {
    mkdir("bin.tmp", 0755);
    char line[600];
    snprintf(line, sizeof line, "#!%s child args\n", self);
    // "served" leaves the folder empty, so that only the site's own serving has the name.
    if (argc < 3) write_file("bin.tmp/tool.tmp", line);
    char cwd[256] = "", paths[600];
    if (!getcwd(cwd, sizeof cwd) || !strcmp(cwd, "/")) cwd[0] = 0;
    snprintf(paths, sizeof paths, "/nowhere:%s/bin.tmp", cwd);
    setenv("PATH", paths, 1);
    char *av[] = {"tool", NULL};
    pid_t pid;
    int err = posix_spawnp(&pid, "tool.tmp", NULL, NULL, av, environ);
    spawned("spawnp", err, pid);
    say("spawn-no-search", posix_spawn(&pid, "tool.tmp", NULL, NULL, av, environ));
    execvp("tool.tmp", av);
    say("execvp", errno);
    return 1;
  }
  if (!strcmp(mode, "handles")) {
    // The older call: piped descriptors come back as the caller's lowest numbers, and a descriptor whose seek right was
    // dropped is refused.
    char args[] = "x\nchild\nexit\n0";
    __wasi_process_handles_t handles;
    say("spawn", __wasi_proc_spawn(self, 0, args, "", __WASI_STDIO_MODE_PIPED, __WASI_STDIO_MODE_PIPED, __WASI_STDIO_MODE_PIPED, ".", &handles));
    unsigned char *raw = (unsigned char *)&handles;
    int lowest = dup(0);
    close(lowest);
    printf("ends=%d %d %d lowest=%d\n", *(int *)(raw + 8), *(int *)(raw + 16), *(int *)(raw + 24), lowest);
    write_file("rights.tmp", "abc");
    int fd = open("rights.tmp", O_RDONLY);
    __wasi_fdstat_t stat;
    say("stat", __wasi_fd_fdstat_get(fd, &stat));
    say("drop", __wasi_fd_fdstat_set_rights(fd, stat.fs_rights_base & ~(__WASI_RIGHTS_FD_SEEK | __WASI_RIGHTS_FD_TELL), 0));
    say("seek", lseek(fd, 0, SEEK_SET) < 0 ? errno : 0);
    say("regrow", __wasi_fd_fdstat_set_rights(fd, stat.fs_rights_base, 0));
    return 0;
  }
  if (!strcmp(mode, "wait")) {
    char *av[] = {"x", "child", "sleep", NULL};
    char *av3[] = {(char *)self, "child", "grandchild", NULL};
    pid_t pid, other;
    int status;
    say("nochild", waitpid(-1, &status, 0) < 0 ? errno : 0);
    say("nochild-nohang", waitpid(-1, &status, WNOHANG) < 0 ? errno : 0);
    spawn(&pid, self, NULL, av, environ);
    say("nohang-pid", (int)waitpid(pid, &status, WNOHANG));
    status_of("child", pid);
    say("again", waitpid(pid, &status, 0) < 0 ? errno : 0);
    spawn(&pid, self, NULL, av, environ);
    // Nothing has ended yet: asked not to wait, it answers 0, as POSIX says.
    say("nohang-any", (int)waitpid(-1, &status, WNOHANG));
    say("any-is-child", waitpid(-1, &status, 0) == pid);
    spawn(&pid, self, NULL, av, environ);
    say("zero-is-child", waitpid(0, &status, 0) == pid);
    say("not-mine", waitpid(9999, &status, 0) < 0 ? errno : 0);
    spawn(&pid, self, NULL, av3, environ);
    status_of("parent-of-grandchild", pid);
    // A child that ended long before it is collected.
    char *av4[] = {"x", "child", "exit", "7", NULL};
    spawn(&other, self, NULL, av4, environ);
    usleep(300 * 1000);
    status_of("late", other);
    return 0;
  }
  if (!strcmp(mode, "kill")) {
    char *av[] = {"x", "child", "hang", NULL};
    pid_t pid;
    spawn(&pid, self, NULL, av, environ);
    usleep(100 * 1000);
    say("kill", kill(pid, SIGKILL));
    status_of("killed", pid);
    spawn(&pid, self, NULL, av, environ);
    usleep(100 * 1000);
    say("kill", kill(pid, SIGTERM));
    status_of("termed", pid);
    return 0;
  }
  if (!strcmp(mode, "sigchld")) {
    signal(SIGCHLD, on_child);
    char *av[] = {"x", "child", "sleep", NULL};
    pid_t pid;
    spawn(&pid, self, NULL, av, environ);
    status_of("child", pid);
    printf("sigchld=%d\n", chld_count > 0);
    return 0;
  }
  if (!strcmp(mode, "ppid")) {
    char me[16]; snprintf(me, sizeof me, "%d", getpid());
    printf("main-ppid-positive=%d\n", getppid() > 0);
    char *av[] = {"x", "child", "ppid", me, NULL};
    pid_t pid;
    spawn(&pid, self, NULL, av, environ);
    status_of("child", pid);
    __wasi_pid_t parent = 77;
    say("parent-of-unknown", __wasi_proc_parent(9999, &parent));
    say("parent-of-child", __wasi_proc_parent(pid, &parent));
    return 0;
  }
  if (!strcmp(mode, "actions")) {
    write_file("in.tmp", "hello");
    mkdir("dir.tmp", 0755);
    write_file("dir.tmp/in.tmp", "inner");
    posix_spawn_file_actions_t fa;
    pid_t pid;
    char *rd[] = {"x", "child", "read10", NULL};
    char *fds[] = {"x", "child", "fds", NULL};
    char *cwd[] = {"x", "child", "cwd", NULL};
    int keep = open("in.tmp", O_RDONLY);
    dup2(keep, 20); fcntl(20, F_SETFD, FD_CLOEXEC);

    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addopen(&fa, 10, "in.tmp", O_RDONLY, 0);
    say("open", spawn(&pid, self, &fa, rd, environ)); status_of("child", pid);
    posix_spawn_file_actions_adddup2(&fa, 10, 15);
    posix_spawn_file_actions_addclose(&fa, keep);
    posix_spawn_file_actions_addclose(&fa, 29);
    say("dup-close", spawn(&pid, self, &fa, fds, environ)); status_of("child", pid);
    posix_spawn_file_actions_destroy(&fa);

    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_adddup2(&fa, 20, 20);
    say("dup-same", spawn(&pid, self, &fa, fds, environ)); status_of("child", pid);
    posix_spawn_file_actions_destroy(&fa);

    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addchdir_np(&fa, "dir.tmp");
    say("chdir", spawn(&pid, self, &fa, cwd, environ)); status_of("child", pid);
    say("chdir-relative", spawn(&pid, "../processes.wasm", &fa, cwd, environ));
    posix_spawn_file_actions_addopen(&fa, 10, "in.tmp", O_RDONLY, 0);
    say("chdir-open", spawn(&pid, self, &fa, rd, environ)); status_of("child", pid);
    posix_spawn_file_actions_destroy(&fa);

    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_adddup2(&fa, 77, 5);
    say("dup-bad", spawn(&pid, self, &fa, fds, environ));
    posix_spawn_file_actions_destroy(&fa);
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addopen(&fa, 5, "missing.tmp", O_RDONLY, 0);
    say("open-missing", spawn(&pid, self, &fa, fds, environ));
    posix_spawn_file_actions_destroy(&fa);
    posix_spawn_file_actions_init(&fa);
    posix_spawn_file_actions_addchdir_np(&fa, "in.tmp");
    say("chdir-file", spawn(&pid, self, &fa, fds, environ));
    posix_spawn_file_actions_destroy(&fa);
    char buffer[512];
    printf("parent-cwd=%s\n", getcwd(buffer, sizeof buffer));
    return 0;
  }
  if (!strcmp(mode, "cloexec")) {
    write_file("in.tmp", "hello");
    int a = open("in.tmp", O_RDONLY), b = open("in.tmp", O_RDONLY | O_CLOEXEC);
    dup2(a, 10); dup2(b, 11); fcntl(11, F_SETFD, FD_CLOEXEC);
    char *fds[] = {"x", "child", "fds", NULL};
    execv(self, fds);
    say("execv", errno);
    return 1;
  }
  if (!strcmp(mode, "many")) {
    // Children that nobody has collected count against the family's most.
    char *av[] = {"x", "child", "exit", "0", NULL};
    pid_t pids[200];
    int started = 0, error = 0;
    for (; started < 200; started++) if ((error = spawn(&pids[started], self, NULL, av, environ))) break;
    printf("limited=%d error=%d\n", started < 200, error);
    for (int i = 0; i < started; i++) if (waitpid(pids[i], NULL, 0) != pids[i]) return 1;
    pid_t pid;
    say("after", spawn(&pid, self, NULL, av, environ)); status_of("child", pid);
    for (int i = 0; i < 200; i++) if (spawn(&pid, self, NULL, av, environ) || waitpid(pid, NULL, 0) != pid) return 1;
    printf("reaped=200\n");
    return 0;
  }
  if (!strcmp(mode, "shell")) {
    say("system", system("echo hi"));
    FILE *f = popen("echo hi", "r");
    say("popen", f ? 0 : errno);
    if (f) say("pclose", pclose(f));
    return 0;
  }
  if (!strcmp(mode, "bench")) {
    int rounds = argc > 2 ? atoi(argv[2]) : 100;
    char *av[] = {"x", "child", "exit", "0", NULL};
    struct timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int i = 0; i < rounds; i++) {
      pid_t pid;
      if (spawn(&pid, self, NULL, av, environ) || waitpid(pid, NULL, 0) != pid) return 1;
    }
    clock_gettime(CLOCK_MONOTONIC, &b);
    printf("spawn+wait ms=%.2f\n", ((b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6) / rounds);
    return 0;
  }
  printf("unknown case %s\n", mode);
  return 2;
}

