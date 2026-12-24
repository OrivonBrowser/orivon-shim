// builds: asyncify exceptions
// Memory the programs of a family share: System V segments, shared mappings, files mapped shared, process-shared and
// robust locks, and two views of one file. One argument for each; what each prints is what it prints on Linux.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/mman.h>
#include <sys/shm.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#define SAY(x) printf("%s %d\n", #x, (int)(x))
extern char **environ;

#ifndef __wasm_exception_handling__
// ---- sysv
static int sysv_main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  key_t key = 0x4f52 + 1;
  int id = shmget(key, 100000, IPC_CREAT | IPC_EXCL | 0600);
  SAY(id >= 0);
  SAY(shmget(key, 100000, IPC_CREAT | IPC_EXCL | 0600) == -1 && errno == EEXIST);
  SAY(shmget(key, 1, 0) == id);
  SAY(shmget(key, 200000, 0) == -1 && errno == EINVAL);
  SAY(shmget(key + 9, 100, 0) == -1 && errno == ENOENT);
  SAY(shmget(IPC_PRIVATE, 0, 0600) == -1 && errno == EINVAL);
  char *p = shmat(id, NULL, 0);
  SAY(p != (char *)-1);
  SAY(p[0] == 0 && p[99999] == 0);
  struct shmid_ds ds;
  SAY(shmctl(id, IPC_STAT, &ds));
  SAY(ds.shm_segsz == 100000); SAY(ds.shm_nattch); SAY(ds.shm_cpid == getpid()); SAY(ds.shm_lpid == getpid());
  SAY((ds.shm_perm.mode & 0777) == 0600); SAY(ds.shm_perm.uid == getuid()); SAY(ds.shm_atime > 0); SAY(ds.shm_dtime == 0);
  strcpy(p, "from the parent");
  pid_t child = fork();
  if (child == 0) {
    shmctl(id, IPC_STAT, &ds); SAY(ds.shm_nattch);
    SAY(strcmp(p, "from the parent") == 0);
    strcpy(p, "from the child");
    char *q = shmat(id, NULL, SHM_RDONLY);
    SAY(q != (char *)-1 && strcmp(q, "from the child") == 0);
    SAY(shmdt(q));
    _exit(3);
  }
  int status; waitpid(child, &status, 0);
  SAY(WEXITSTATUS(status));
  printf("parent reads: %s\n", p);
  shmctl(id, IPC_STAT, &ds); SAY(ds.shm_nattch); SAY(ds.shm_lpid == child); SAY(ds.shm_dtime > 0);
  SAY(shmctl(id, IPC_RMID, NULL));
  SAY(shmget(key, 1, 0) == -1 && errno == ENOENT);
  shmctl(id, IPC_STAT, &ds); SAY((ds.shm_perm.mode & 01000) != 0);
  strcpy(p, "still there");
  printf("after RMID: %s\n", p);
  SAY(shmdt(p));
  SAY(shmctl(id, IPC_STAT, &ds) == -1 && errno == EINVAL);
  SAY(shmdt(p) == -1 && errno == EINVAL);
  SAY(shmat(id, NULL, 0) == (void *)-1 && errno == EINVAL);
  int kernel_reads[2]; pipe(kernel_reads);
  int again = shmget(IPC_PRIVATE, 65536, 0600);
  char *r = shmat(again, NULL, 0);
  write(kernel_reads[1], "into shared", 12);
  SAY(read(kernel_reads[0], r, 12) == 12);
  printf("%s\n", r);
  SAY(write(kernel_reads[1], r, 4) == 4);
  shmctl(again, IPC_RMID, NULL);
  SAY(ftok("/nonexistent", 'a') == -1 && errno == ENOENT);
  return 0;
}
#else
static int sysv_main(void) { return 64; }
#endif

#ifndef __wasm_exception_handling__
// ---- anonymous
struct all_anonymous { atomic_int counter; int plain; sem_t go, done; pthread_mutex_t lock; pthread_cond_t ready; pthread_rwlock_t rw; pthread_barrier_t barrier; int flag; char text[64]; };
static int anonymous_main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  static int ordinary = 1;
  struct all_anonymous *s = mmap(NULL, sizeof *s, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  SAY(s != MAP_FAILED);
  int *private = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  SAY(private != MAP_FAILED);
  pthread_mutexattr_t ma; pthread_mutexattr_init(&ma);
  SAY(pthread_mutexattr_setpshared(&ma, PTHREAD_PROCESS_SHARED));
  SAY(pthread_mutex_init(&s->lock, &ma));
  pthread_condattr_t ca; pthread_condattr_init(&ca);
  SAY(pthread_condattr_setpshared(&ca, PTHREAD_PROCESS_SHARED));
  pthread_cond_init(&s->ready, &ca);
  pthread_rwlockattr_t ra; pthread_rwlockattr_init(&ra);
  SAY(pthread_rwlockattr_setpshared(&ra, PTHREAD_PROCESS_SHARED));
  pthread_rwlock_init(&s->rw, &ra);
  pthread_barrierattr_t ba; pthread_barrierattr_init(&ba);
  SAY(pthread_barrierattr_setpshared(&ba, PTHREAD_PROCESS_SHARED));
  SAY(pthread_barrier_init(&s->barrier, &ba, 4));
  SAY(sem_init(&s->go, 1, 0)); SAY(sem_init(&s->done, 1, 0));
  for (int i = 0; i < 3; i++) {
    if (fork() == 0) {
      ordinary = 2; private[0] = 2;
      sem_wait(&s->go);
      pthread_barrier_wait(&s->barrier);
      for (int k = 0; k < 20000; k++) {
        atomic_fetch_add(&s->counter, 1);
        pthread_mutex_lock(&s->lock); s->plain++; pthread_mutex_unlock(&s->lock);
      }
      pthread_mutex_lock(&s->lock);
      while (!s->flag) pthread_cond_wait(&s->ready, &s->lock);
      pthread_mutex_unlock(&s->lock);
      pthread_rwlock_rdlock(&s->rw); pthread_rwlock_unlock(&s->rw);
      sem_post(&s->done);
      _exit(0);
    }
  }
  pthread_rwlock_wrlock(&s->rw);
  for (int i = 0; i < 3; i++) sem_post(&s->go);
  pthread_barrier_wait(&s->barrier);
  usleep(50000);
  pthread_mutex_lock(&s->lock); s->flag = 1; pthread_cond_broadcast(&s->ready); pthread_mutex_unlock(&s->lock);
  pthread_rwlock_unlock(&s->rw);
  for (int i = 0; i < 3; i++) sem_wait(&s->done);
  while (wait(NULL) > 0) {}
  SAY(atomic_load(&s->counter)); SAY(s->plain); SAY(ordinary); SAY(private[0]);
  if (fork() == 0) { strcpy(s->text, "written by a child"); fork() == 0 ? (strcat(s->text, " and its child"), _exit(0)) : (void)wait(NULL); _exit(0); }
  wait(NULL);
  printf("%s\n", s->text);
  SAY(madvise(s, sizeof *s, MADV_NORMAL));
  unsigned char in[1]; SAY(mincore(s, 4096, in)); SAY(in[0] & 1);
  SAY(mprotect(s, 4096, PROT_READ | PROT_WRITE));
  SAY(msync(s, 4096, MS_SYNC));
  SAY(munmap(s, sizeof *s));
  char *big = mmap(NULL, 3 << 20, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  big[(3 << 20) - 1] = 7;
  char *bigger = mremap(big, 3 << 20, 5 << 20, MREMAP_MAYMOVE);
  SAY(bigger != MAP_FAILED); SAY(bigger[(3 << 20) - 1]);
  SAY(munmap(bigger, 5 << 20));
  return 0;
}
#endif

#ifndef __wasm_exception_handling__
// ---- files
static void files_seen(int fd, const char *what) { char b[32] = {0}; pread(fd, b, 16, 0); printf("%s: %.16s\n", what, b); }
static void files_shared(const char *name, int fd) {
  printf("--- %s\n", name);
  ftruncate(fd, 8192);
  pwrite(fd, "in the file", 12, 0);
  char *a = mmap(NULL, 8192, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  SAY(a != MAP_FAILED);
  printf("mapped: %s\n", a);
  char *b = mmap(NULL, 8192, PROT_READ, MAP_SHARED, fd, 0);
  strcpy(a, "through memory");
  printf("second view: %s\n", b);
  files_seen(fd, "read before msync");
  pwrite(fd, "through a write", 16, 0);
  printf("memory after write: %s\n", a);
  if (fork() == 0) { strcpy(a, "from the child"); _exit(0); }
  wait(NULL);
  printf("parent: %s\n", a);
  SAY(ftruncate(fd, 100000));
  SAY(msync(a, 8192, MS_SYNC));
  files_seen(fd, "after msync");
  SAY(ftruncate(fd, 4));
  SAY(a[0] == 'f' && a[4] == 0);
  struct stat st; fstat(fd, &st); SAY(st.st_size);
  SAY(munmap(a, 8192)); SAY(munmap(b, 8192));
}
static int files_main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  files_shared("file", open("f", O_RDWR | O_CREAT | O_TRUNC, 0644));
  int shm = shm_open("/orivon-test", O_RDWR | O_CREAT | O_EXCL, 0600);
  SAY(shm >= 0);
  files_shared("shm_open", shm);
  SAY(shm_unlink("/orivon-test"));
  files_shared("memfd", memfd_create("m", 0));
  int fd = open("f", O_RDWR);
  ftruncate(fd, 65536);
  char *c = mmap(NULL, 65536, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  strcpy(c, "left to exit");
  if (fork() == 0) { strcpy(c, "written by a gone child"); _exit(0); }
  wait(NULL);
  close(fd);
  printf("after close: %s\n", c);
  munmap(c, 65536);
  usleep(100000);
  fd = open("f", O_RDONLY); files_seen(fd, "file after munmap");
  SAY(mmap(NULL, 4096, PROT_WRITE, MAP_SHARED, fd, 0) == MAP_FAILED && errno == EACCES);
  return 0;
}
#endif

#ifndef __wasm_exception_handling__
// ---- robust
struct all_robust { pthread_mutex_t lock; volatile int held; };
static void robust_one(const char *how, struct all_robust *s, int kill_it) {
  printf("--- %s\n", how);
  s->held = 0;
  pid_t child = fork();
  if (child == 0) { pthread_mutex_lock(&s->lock); s->held = 1; if (kill_it) for (;;) pause(); _exit(0); }
  while (!s->held) usleep(1000);
  if (kill_it) kill(child, SIGKILL);
  struct timespec until; clock_gettime(CLOCK_REALTIME, &until); until.tv_sec += 5;
  int got = pthread_mutex_timedlock(&s->lock, &until);
  SAY(got == EOWNERDEAD);
  if (got == EOWNERDEAD) { SAY(pthread_mutex_consistent(&s->lock)); SAY(pthread_mutex_unlock(&s->lock)); }
  wait(NULL);
  SAY(pthread_mutex_lock(&s->lock)); SAY(pthread_mutex_unlock(&s->lock));
}
static int robust_main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  struct all_robust *s = mmap(NULL, sizeof *s, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  pthread_mutexattr_t ma; pthread_mutexattr_init(&ma);
  SAY(pthread_mutexattr_setpshared(&ma, PTHREAD_PROCESS_SHARED));
  SAY(pthread_mutexattr_setrobust(&ma, PTHREAD_MUTEX_ROBUST));
  SAY(pthread_mutex_init(&s->lock, &ma));
  robust_one("the owner exits", s, 0);
  robust_one("the owner is killed", s, 1);
  return 0;
}
#endif

// ---- views
static int views_main(void) {
  setvbuf(stdout, NULL, _IONBF, 0);
  int fd = open("v", O_RDWR | O_CREAT | O_TRUNC, 0644);
  ftruncate(fd, 200000);
  char *a = mmap(NULL, 200000, PROT_READ, MAP_SHARED, fd, 0);
  char *b = mmap(NULL, 200000, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  char *c = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 65536);
  strcpy(b + 65536, "one file");
  SAY(strcmp(a + 65536, "one file") == 0); SAY(strcmp(c, "one file") == 0);
  SAY(munmap(b, 200000)); SAY(munmap(c, 4096));
  printf("%s\n", a + 65536);
  SAY(munmap(a, 200000));
  char back[16] = {0}; pread(fd, back, 8, 65536); printf("%s\n", back);
  int *m = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  m[0] = 5; SAY(m[0]); SAY(munmap(m, 4096));
  return 0;
}

// ---- spawned
struct all_spawned { pthread_mutex_t lock; pthread_cond_t cond; sem_t ready; atomic_int hits; int plain, grown; };
static struct all_spawned *S;
static void *spawned_work(void *arg) {
  for (int i = 0; i < 5000; i++) { atomic_fetch_add(&S->hits, 1); pthread_mutex_lock(&S->lock); S->plain++; pthread_mutex_unlock(&S->lock); }
  return arg;
}
static void *spawned_map(const char *name, size_t size, int flags) {
  int fd = shm_open(name, O_RDWR | flags, 0600);
  if (fd < 0) return MAP_FAILED;
  if (flags & O_CREAT) ftruncate(fd, size);
  void *p = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  return p;
}
static void spawned_threads(void) { pthread_t t[2]; for (int i = 0; i < 2; i++) pthread_create(&t[i], NULL, spawned_work, NULL); for (int i = 0; i < 2; i++) pthread_join(t[i], NULL); }
static int spawned_main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  if (argc > 1) {
    S = spawned_map("/orivon-spawned", sizeof *S, 0);
    atomic_int *big = spawned_map("/orivon-big", 8 << 20, O_CREAT);
    atomic_store(&big[(8 << 20) / 4 - 1], 41);
    S->grown = 1;
    sem_post(&S->ready);
    spawned_threads();
    pthread_mutex_lock(&S->lock); while (S->grown != 2) pthread_cond_wait(&S->cond, &S->lock); pthread_mutex_unlock(&S->lock);
    SAY(atomic_load(&big[(8 << 20) / 4 - 1]));
    return 0;
  }
  shm_unlink("/orivon-spawned"); shm_unlink("/orivon-big");
  S = spawned_map("/orivon-spawned", sizeof *S, O_CREAT | O_EXCL);
  SAY(S != MAP_FAILED);
  pthread_mutexattr_t ma; pthread_mutexattr_init(&ma); pthread_mutexattr_setpshared(&ma, 1); pthread_mutex_init(&S->lock, &ma);
  pthread_condattr_t ca; pthread_condattr_init(&ca); pthread_condattr_setpshared(&ca, 1); pthread_cond_init(&S->cond, &ca);
  sem_init(&S->ready, 1, 0);
  pid_t child; char *args[] = { argv[0], "spawned-child", NULL };
  SAY(posix_spawn(&child, "/proc/self/exe", NULL, NULL, args, environ));
  sem_wait(&S->ready);
  atomic_int *big = spawned_map("/orivon-big", 8 << 20, 0);
  SAY(big != MAP_FAILED);
  SAY(atomic_fetch_add(&big[(8 << 20) / 4 - 1], 1));
  spawned_threads();
  pthread_mutex_lock(&S->lock); S->grown = 2; pthread_cond_broadcast(&S->cond); pthread_mutex_unlock(&S->lock);
  int status; waitpid(child, &status, 0);
  SAY(status); SAY(atomic_load(&S->hits)); SAY(S->plain);
  shm_unlink("/orivon-spawned"); shm_unlink("/orivon-big");
  return 0;
}
int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  const char *what = argc > 1 ? argv[1] : "";
  if (!strcmp(what, "segments")) return sysv_main();
  if (!strcmp(what, "views")) return views_main();
#ifndef __wasm_exception_handling__
  if (!strcmp(what, "mapped")) return anonymous_main();
  if (!strcmp(what, "files")) return files_main();
  if (!strcmp(what, "robust")) return robust_main();
#endif
  if (!strcmp(what, "spawned")) return spawned_main(1, argv);
  if (!strcmp(what, "spawned-child")) return spawned_main(2, argv);
  return 64;
}
