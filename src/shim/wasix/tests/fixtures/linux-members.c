// What a program sees of the members a newer browser offers: IPv6 sockets, a datagram's TTL, what a listing says each
// name is, rmdir, the limits of a family. One subcommand a case.

#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <netinet/in.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/mman.h>
#include <sys/shm.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *name_of(int code) {
  switch (code) {
    case 0: return "0";
    case EADDRINUSE: return "EADDRINUSE";
    case EADDRNOTAVAIL: return "EADDRNOTAVAIL";
    case EAFNOSUPPORT: return "EAFNOSUPPORT";
    case ENETUNREACH: return "ENETUNREACH";
    case ENOTEMPTY: return "ENOTEMPTY";
    case ENOTDIR: return "ENOTDIR";
    case ENOENT: return "ENOENT";
    case ENOMEM: return "ENOMEM";
    case EAGAIN: return "EAGAIN";
    case EMFILE: return "EMFILE";
    default: return strerror(code);
  }
}

static void result(const char *what, long got) { printf("%s: %s\n", what, got < 0 ? name_of(errno) : "0"); }

static struct sockaddr_in6 six(const char *text, int port) {
  struct sockaddr_in6 at = { .sin6_family = AF_INET6, .sin6_port = htons(port) };
  inet_pton(AF_INET6, text, &at.sin6_addr);
  return at;
}

static const char *shown(const struct sockaddr_storage *at, char *out) {
  char text[INET6_ADDRSTRLEN] = "?";
  int port = 0;
  if (at->ss_family == AF_INET6) {
    const struct sockaddr_in6 *in = (const void *)at;
    inet_ntop(AF_INET6, &in->sin6_addr, text, sizeof text);
    port = ntohs(in->sin6_port);
    sprintf(out, "[%s]:%d", text, port);
  } else {
    const struct sockaddr_in *in = (const void *)at;
    inet_ntop(AF_INET, &in->sin_addr, text, sizeof text);
    sprintf(out, "%s:%d", text, ntohs(in->sin_port));
  }
  return out;
}

static int server(int family, const char *address, int port, int only) {
  int fd = socket(family, SOCK_STREAM, 0);
  struct sockaddr_storage at = { 0 };
  socklen_t length;
  if (family == AF_INET6) {
    if (only >= 0) setsockopt(fd, IPPROTO_IPV6, IPV6_V6ONLY, &only, sizeof only);
    *(struct sockaddr_in6 *)&at = six(address, port);
    length = sizeof(struct sockaddr_in6);
  } else {
    struct sockaddr_in *in = (void *)&at;
    in->sin_family = AF_INET;
    in->sin_port = htons(port);
    inet_pton(AF_INET, address, &in->sin_addr);
    length = sizeof *in;
  }
  if (bind(fd, (struct sockaddr *)&at, length) < 0 || listen(fd, 4) < 0) {
    int failed = errno;
    close(fd);
    errno = failed;
    return -1;
  }
  return fd;
}

static void sockets(void) {
  char text[80];
  int dual = server(AF_INET6, "::", 8000, -1);
  result("server on [::]:8000", dual);
  for (int i = 0; i < 2 && dual >= 0; i++) {
    struct sockaddr_storage peer, local;
    socklen_t length = sizeof peer;
    int fd = accept(dual, (struct sockaddr *)&peer, &length);
    result("accept", fd);
    length = sizeof local;
    getsockname(fd, (struct sockaddr *)&local, &length);
    printf("peer %s", shown(&peer, text));
    printf(" on %s\n", shown(&local, text));
    close(fd);
  }
  result("then 0.0.0.0:8000", server(AF_INET, "0.0.0.0", 8000, -1));
  result("[::] V6ONLY on 8001", server(AF_INET6, "::", 8001, 1));
  result("then 0.0.0.0:8001", server(AF_INET, "0.0.0.0", 8001, -1));
  result("[::1]:8002", server(AF_INET6, "::1", 8002, -1));
  result("then 127.0.0.1:8002", server(AF_INET, "127.0.0.1", 8002, -1));
}

static void datagrams(void) {
  char text[80], data[16];
  int fd = socket(AF_INET6, SOCK_DGRAM, 0), hops = 7;
  struct sockaddr_in6 to = six("2001:db8::1", 9);
  result("send over IPv6", sendto(fd, "a", 1, 0, (struct sockaddr *)&to, sizeof to));
  setsockopt(fd, IPPROTO_IPV6, IPV6_UNICAST_HOPS, &hops, sizeof hops);
  result("send with 7 hops", sendto(fd, "b", 1, 0, (struct sockaddr *)&to, sizeof to));
  struct sockaddr_in6 mapped = six("::ffff:192.0.2.1", 9);
  result("send to a mapped address", sendto(fd, "c", 1, 0, (struct sockaddr *)&mapped, sizeof mapped));
  struct sockaddr_in6 group = six("ff02::fb", 5353);
  result("send to a group", sendto(fd, "g", 1, 0, (struct sockaddr *)&group, sizeof group));
  for (int i = 0; i < 2; i++) {
    struct sockaddr_storage from;
    socklen_t length = sizeof from;
    long got = recvfrom(fd, data, sizeof data, 0, (struct sockaddr *)&from, &length);
    printf("from %s: %.*s\n", shown(&from, text), (int)got, data);
  }
}

static int order(const void *a, const void *b) { return strcmp(a, b); }

static void list(const char *path) {
  DIR *folder = opendir(path);
  if (folder == NULL) { result(path, -1); return; }
  char names[64][64];
  int count = 0;
  struct dirent *entry;
  while ((entry = readdir(folder)) != NULL && count < 64) {
    if (entry->d_name[0] == '.') continue;
    snprintf(names[count++], 64, "%s=%s", entry->d_name,
      entry->d_type == DT_DIR ? "dir" : entry->d_type == DT_REG ? "file" : entry->d_type == DT_LNK ? "link" : "other");
  }
  closedir(folder);
  qsort(names, count, 64, order);
  printf("%s:", path);
  for (int i = 0; i < count; i++)
    if (strncmp(names[i], "dev=", 4) && strncmp(names[i], "proc=", 5) && strncmp(names[i], "sys=", 4) && strncmp(names[i], "usr=", 4) &&
        strncmp(names[i], "var=", 4) && strncmp(names[i], "run=", 4) && strncmp(names[i], "etc=", 4) && strncmp(names[i], "orivon=", 7) && strncmp(names[i], "bin=", 4) && strncmp(names[i], "tmp=", 4))
      printf(" %s", names[i]);
  printf("\n");
}

static void folders(void) {
  mkdir("d", 0755);
  mkdir("d/sub", 0755);
  close(open("d/file", O_CREAT | O_WRONLY, 0644));
  result("symlink", symlink("file", "d/link"));
  list("d");
  result("rmdir with things in it", rmdir("d"));
  result("rmdir of a file", rmdir("d/file"));
  result("rmdir of nothing", rmdir("d/none"));
  result("rmdir empty", rmdir("d/sub"));
  list("d");
  list("/");
}

static void descriptors(void) {
  struct rlimit limit;
  getrlimit(RLIMIT_NOFILE, &limit);
  printf("nofile %llu %llu\n", (unsigned long long)limit.rlim_cur, (unsigned long long)limit.rlim_max);
  limit.rlim_cur = 4096;
  result("raise to 4096", setrlimit(RLIMIT_NOFILE, &limit));
  int fds[200], opened = 0;
  char path[32];
  for (int i = 0; i < 200; i++) {
    snprintf(path, sizeof path, "open%d", i);
    fds[i] = open(path, O_CREAT | O_RDWR, 0644);
    if (fds[i] >= 0 && write(fds[i], "x", 1) == 1) opened++;
  }
  printf("open at once: %d\n", opened);
  for (int i = 0; i < 200; i++) close(fds[i]);
  for (int i = 0; i < 2000; i++) if (dup2(0, 1100 + i) < 0) { result("dup past 1024", -1); return; }
  printf("dup to 3099: 0\n");
}

static pthread_barrier_t held;
static void *wait_there(void *unused) { pthread_barrier_wait(&held); return unused; }

static void limits(void) {
  printf("threads-max %ld\n", sysconf(_SC_THREAD_THREADS_MAX) > 0 ? sysconf(_SC_THREAD_THREADS_MAX) : -1L);
  struct rlimit limit;
  getrlimit(RLIMIT_NPROC, &limit);
  printf("nproc %llu\n", (unsigned long long)limit.rlim_cur);
  FILE *file = fopen("/proc/sys/kernel/threads-max", "r");
  long value = 0;
  if (file && fscanf(file, "%ld", &value) == 1) printf("proc threads-max %ld\n", value);
  file = fopen("/proc/sys/kernel/shmall", "r");
  if (file && fscanf(file, "%ld", &value) == 1) printf("proc shmall %ld\n", value);
  pthread_barrier_init(&held, NULL, 9);
  pthread_t thread[16];
  int made = 0, failed = 0;
  while (made < 16 && (failed = pthread_create(&thread[made], NULL, wait_there, NULL)) == 0) made++;
  printf("threads made %d then %s\n", made, name_of(failed));
  fflush(stdout);
  _exit(0);
}

// As many as are given of 100, each with little stack.
static void many(void) {
  pthread_attr_t small;
  pthread_attr_init(&small);
  pthread_attr_setstacksize(&small, 1 << 16);
  pthread_barrier_init(&held, NULL, 101);
  pthread_t thread[100];
  int made = 0, failed = 0;
  while (made < 100 && (failed = pthread_create(&thread[made], &small, wait_there, NULL)) == 0) made++;
  printf("threads made %d then %s\n", made, name_of(failed));
  fflush(stdout);
  _exit(0);
}

static void segment(const char *what, size_t bytes) {
  int id = shmget(IPC_PRIVATE, bytes, 0600);
  void *at = id < 0 ? (void *)-1 : shmat(id, NULL, 0);
  result(what, at == (void *)-1 ? -1 : 0);
}

static void shared(void) {
  segment("32 MiB shared", 32 << 20);
  segment("64 MiB more", 64 << 20);
}

// A map of 1 GiB over a file of 10 MiB, as LMDB makes one: what the file holds counts, not what the map reserves.
static void mapped(void) {
  static char block[1 << 20];
  int fd = open("db", O_CREAT | O_RDWR | O_TRUNC, 0644);
  memset(block, 'a', sizeof block);
  for (int i = 0; i < 10; i++)
    if (write(fd, block, sizeof block) != sizeof block) result("write", -1);
  char *map = mmap(NULL, 1 << 30, PROT_READ, MAP_SHARED, fd, 0);
  result("1 GiB over 10 MiB", map == MAP_FAILED ? -1 : 0);
  if (map == MAP_FAILED) return;
  printf("holds %c %c\n", map[0], map[(10 << 20) - 1]);
  memset(block, 'b', sizeof block);
  result("write at 40 MiB", pwrite(fd, block, sizeof block, 40 << 20) == sizeof block ? 0 : -1);
  printf("seen %c\n", map[40 << 20]);
  segment("8 MiB shared", 8 << 20);
  segment("32 MiB more", 32 << 20);
  result("unmap", munmap(map, 1 << 30));
  close(fd);
  segment("32 MiB again", 32 << 20);
}

// Every way a program asks for the computer's own addresses.
static void addresses(void) {
  struct ifaddrs *all, *each;
  char text[INET6_ADDRSTRLEN], line[128];
  if (getifaddrs(&all)) return;
  for (each = all; each; each = each->ifa_next) {
    int family = each->ifa_addr->sa_family;
    const void *at = family == AF_INET ? (const void *)&((struct sockaddr_in *)each->ifa_addr)->sin_addr
                                       : (const void *)&((struct sockaddr_in6 *)each->ifa_addr)->sin6_addr;
    printf("%s %s\n", each->ifa_name, inet_ntop(family, at, text, sizeof text));
  }
  freeifaddrs(all);
  FILE *file = fopen("/proc/net/fib_trie", "r");
  int main_table = 1;
  while (file && fgets(line, sizeof line, file)) {
    if (!strncmp(line, "Local:", 6)) main_table = 0;
    if (main_table && strstr(line, "|--")) printf("trie %s", strstr(line, "|--") + 4);
  }
}

int main(int argc, char **argv) {
  setvbuf(stdout, NULL, _IONBF, 0);
  const char *which = argc > 1 ? argv[1] : "";
  if (!strcmp(which, "sockets")) sockets();
  if (!strcmp(which, "datagrams")) datagrams();
  if (!strcmp(which, "folders")) folders();
  if (!strcmp(which, "descriptors")) descriptors();
  if (!strcmp(which, "limits")) limits();
  if (!strcmp(which, "shared")) shared();
  if (!strcmp(which, "addresses")) addresses();
  if (!strcmp(which, "mapped")) mapped();
  if (!strcmp(which, "many")) many();
  return 0;
}
