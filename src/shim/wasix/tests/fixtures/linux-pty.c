// builds: exceptions asyncify
// Terminals: the cases of the C library's pty tests, each a function here. What each prints on Linux is in pty-expected/.
// The session case starts another program on a terminal, so it is in the build with fork() only.

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pty.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>
#include <utmp.h>
#include <pthread.h>
#include <sys/select.h>
#include <time.h>
#include <signal.h>
#include <sys/wait.h>

#define err open_err
#define pts open_pts
#define main case_open
// What a program does to make a pseudo terminal, and what it can ask of one.

static const char *err(int r) { return r < 0 ? strerror(errno) : "ok"; }
static int pts(const char *n) { return n && !strncmp(n, "/dev/pts/", 9); }

int main(void)
{
	int m = posix_openpt(O_RDWR | O_NOCTTY);
	printf("posix_openpt %s isatty %d\n", err(m), isatty(m));
	char name[64];
	int r = ptsname_r(m, name, sizeof name);
	printf("ptsname_r %d pts %d same %d\n", r, pts(name), !strcmp(name, ptsname(m)));
	printf("ptsname_r short %d\n", ptsname_r(m, name, 4) == ERANGE);
	ptsname_r(m, name, sizeof name);
	int locked = open(name, O_RDWR | O_NOCTTY);
	printf("open locked: %s\n", locked < 0 ? (errno == EIO ? "EIO" : "other") : "ok");
	printf("grantpt %s unlockpt %s\n", err(grantpt(m)), err(unlockpt(m)));
	int s = openat(AT_FDCWD, name, O_RDWR | O_NOCTTY);
	printf("open %s isatty %d\n", err(s), isatty(s));
	printf("ttyname ok %d\n", !strcmp(ttyname(s), name));
	char small[3];
	printf("ttyname_r short %d\n", ttyname_r(s, small, sizeof small) == ERANGE);
	struct stat a, b;
	stat(name, &a); fstat(s, &b);
	printf("chr %d %d same node %d\n", S_ISCHR(a.st_mode), S_ISCHR(b.st_mode), a.st_ino == b.st_ino && a.st_rdev == b.st_rdev);
	printf("lseek %s\n", lseek(s, 0, SEEK_CUR) < 0 ? "refused" : "0");

	struct termios t;
	printf("tcgetattr %s\n", err(tcgetattr(s, &t)));
	printf("iflag icrnl %d ixon %d\n", !!(t.c_iflag & ICRNL), !!(t.c_iflag & IXON));
	printf("oflag opost %d onlcr %d\n", !!(t.c_oflag & OPOST), !!(t.c_oflag & ONLCR));
	printf("lflag isig %d icanon %d echo %d echoe %d echok %d echoctl %d echoke %d iexten %d echonl %d\n",
		!!(t.c_lflag & ISIG), !!(t.c_lflag & ICANON), !!(t.c_lflag & ECHO), !!(t.c_lflag & ECHOE), !!(t.c_lflag & ECHOK),
		!!(t.c_lflag & ECHOCTL), !!(t.c_lflag & ECHOKE), !!(t.c_lflag & IEXTEN), !!(t.c_lflag & ECHONL));
	printf("cc %d %d %d %d %d %d %d %d %d %d %d %d %d %d\n", t.c_cc[VINTR], t.c_cc[VQUIT], t.c_cc[VERASE], t.c_cc[VKILL], t.c_cc[VEOF], t.c_cc[VTIME], t.c_cc[VMIN],
		t.c_cc[VSTART], t.c_cc[VSTOP], t.c_cc[VSUSP], t.c_cc[VEOL], t.c_cc[VREPRINT], t.c_cc[VWERASE], t.c_cc[VLNEXT]);
	cfsetspeed(&t, B9600);
	tcsetattr(s, TCSANOW, &t);
	struct termios u; tcgetattr(m, &u);
	printf("master sees speed %d\n", cfgetospeed(&u) == B9600);

	struct winsize w = { 33, 101, 0, 0 };
	printf("swinsz %s\n", err(ioctl(m, TIOCSWINSZ, &w)));
	struct winsize g = { 0 };
	ioctl(s, TIOCGWINSZ, &g);
	printf("winsz %d %d\n", g.ws_row, g.ws_col);
	ioctl(m, TIOCGWINSZ, &g);
	printf("master winsz %d %d\n", g.ws_row, g.ws_col);

	printf("flush %s flow %s drain %s break %s\n", err(tcflush(s, TCIOFLUSH)), err(tcflow(s, TCOON)), err(tcdrain(s)), err(tcsendbreak(s, 0)));
	int n;
	printf("TIOCSTI %s\n", ioctl(s, TIOCSTI, "x") < 0 ? "refused" : "ok");
	printf("TIOCMGET %s\n", ioctl(s, TIOCMGET, &n) < 0 ? (errno == ENOTTY ? "ENOTTY" : "other") : "ok");
	printf("TIOCOUTQ %s\n", err(ioctl(s, TIOCOUTQ, &n)));
	printf("FIONREAD %s %d\n", err(ioctl(s, FIONREAD, &n)), n);

	int p[2]; pipe(p);
	printf("pipe tcgetattr: %s\n", tcgetattr(p[0], &t) < 0 && errno == ENOTTY ? "ENOTTY" : "other");
	printf("pipe winsz: %s\n", ioctl(p[0], TIOCGWINSZ, &g) < 0 && errno == ENOTTY ? "ENOTTY" : "other");
	int f = open("plain", O_CREAT | O_RDWR, 0600);
	printf("file tcsetattr: %s isatty %d %s\n", tcsetattr(f, TCSANOW, &u) < 0 && errno == ENOTTY ? "ENOTTY" : "other", isatty(f), errno == ENOTTY ? "ENOTTY" : "other");
	printf("closed: %s\n", tcgetattr(987, &t) < 0 && errno == EBADF ? "EBADF" : "other");
	printf("ttyname pipe: %d\n", ttyname(p[0]) == NULL && errno == ENOTTY);
	printf("ptsname of a slave: %d\n", ptsname(s) == NULL && errno == ENOTTY);
	printf("ctermid %s\n", ctermid(NULL));
	printf("ttyslot %d\n", ttyslot());

	int om, os;
	printf("openpty %s\n", err(openpty(&om, &os, name, &u, &w)));
	ioctl(os, TIOCGWINSZ, &g);
	printf("openpty name %d winsz %d %d speed %d second %d\n", pts(name), g.ws_row, g.ws_col, cfgetospeed(&u) == B9600, strcmp(name, ptsname(m)) != 0);
	int peer = ioctl(om, TIOCGPTPEER, O_RDWR | O_NOCTTY);
	printf("TIOCGPTPEER %d isatty %d same %d\n", peer >= 0, isatty(peer), !strcmp(ttyname(peer), name));
	struct termio { unsigned short i, o, c, l; unsigned char line, cc[8]; } old;
	int got = ioctl(os, 0x5405, &old);
	printf("TCGETA %s erase %d\n", err(got), old.cc[2]);
	close(peer);
	close(os); close(om);
	printf("gone after master: %d\n", open(name, O_RDWR | O_NOCTTY) < 0 && errno == ENOENT);
	return 0;
}

#undef main

#define base lines_base
#define drain lines_drain
#define m lines_m
#define readlines lines_readlines
#define s lines_s
#define set lines_set
#define show lines_show
#define type lines_type
#define main case_lines
// The line discipline: what keys typed at the master become for a reader of the other end, and what is echoed.

static int m, s;

static void show(const char *what, const char *b, int n)
{
	printf("%s %d:", what, n);
	for (int i = 0; i < n; i++) {
		unsigned char c = b[i];
		if (c >= 32 && c < 127) printf("%c", c); else printf("\\x%02x", c);
	}
	printf("\n");
}

static void drain(int fd, const char *what)
{
	char b[4096]; int n = 0;
	struct pollfd p = { fd, POLLIN, 0 };
	while (n < (int)sizeof b && poll(&p, 1, 100) > 0 && (p.revents & POLLIN)) {
		int got = read(fd, b + n, sizeof b - n);
		if (got <= 0) break;
		n += got;
	}
	if (n) show(what, b, n);
}

static void readlines(void)
{
	char b[256];
	struct pollfd p = { s, POLLIN, 0 };
	for (int i = 0; i < 5 && poll(&p, 1, 100) > 0; i++) show("read", b, read(s, b, sizeof b));
}

static void type(const char *label, const char *keys)
{
	printf("-- %s\n", label);
	write(m, keys, strlen(keys));
	drain(m, "echo");
	readlines();
}

static struct termios base;
static void set(unsigned iflag_on, unsigned iflag_off, unsigned lflag_on, unsigned lflag_off, unsigned oflag_on, unsigned oflag_off)
{
	struct termios t = base;
	t.c_iflag = (t.c_iflag | iflag_on) & ~iflag_off;
	t.c_lflag = (t.c_lflag | lflag_on) & ~lflag_off;
	t.c_oflag = (t.c_oflag | oflag_on) & ~oflag_off;
	tcsetattr(s, TCSANOW, &t);
}

int main(void)
{
	openpty(&m, &s, 0, 0, 0);
	tcgetattr(s, &base);
	type("plain", "hello\r");
	type("erase", "ab\x7f""c\n");
	type("erase control", "a\x01\x7f\n");
	type("erase empty", "\x7f\x7fz\n");
	type("kill", "abc\x15xy\n");
	type("werase", "one two-three\x17""x\n");
	type("werase spaces", "ab cd  \x17\n");
	type("tab erase", "a\tb\x7f\x7f\x7f!\n");
	type("control echo", "a\x02\tb\n");
	type("eof with text", "abc\x04");
	type("eof empty", "\x04");
	type("lnext", "a\x16\x03""b\n");
	type("lnext eof", "\x16\x04\n");
	type("reprint", "abc\x12\n");
	type("crlf", "a\r\nb\n");
	set(0, ICRNL, 0, 0, 0, 0); type("no icrnl", "a\r\n");
	set(IGNCR, 0, 0, 0, 0, 0); type("igncr", "a\rb\n");
	set(INLCR, 0, 0, 0, 0, 0); type("inlcr", "a\n\x04");
	set(ISTRIP, 0, 0, 0, 0, 0); type("istrip", "\xc1\n");
	set(IUTF8, 0, 0, 0, 0, 0); type("iutf8 erase", "a\xc3\xa9\x7f\n");
	set(0, IUTF8, 0, 0, 0, 0); type("bytes erase", "a\xc3\xa9\x7f\n");
	set(0, 0, 0, ECHO, 0, 0); type("no echo", "secret\x7f\n");
	set(0, 0, ECHONL, ECHO, 0, 0); type("echonl", "quiet\n");
	set(0, 0, 0, ECHOE, 0, 0); type("no echoe", "ab\x7f\n");
	set(0, 0, 0, ECHOKE, 0, 0); type("no echoke", "ab\x15\n");
	set(0, 0, 0, ECHOK | ECHOKE, 0, 0); type("no echok", "ab\x15\n");
	set(0, 0, 0, ECHOCTL, 0, 0); type("no echoctl", "a\x02\x7f\n");
	set(0, 0, 0, IEXTEN, 0, 0); type("no iexten", "ab \x17\x16\n");
	{
		struct termios t = base; t.c_cc[VERASE] = '#'; t.c_cc[VKILL] = '@'; t.c_cc[VEOL] = ';'; t.c_cc[VEOL2] = '|'; t.c_cc[VEOF] = 0;
		tcsetattr(s, TCSANOW, &t);
		type("own chars", "ab#c@de;fg|h\x04\n");
	}
	printf("-- output\n");
	set(0, 0, 0, 0, 0, 0);
	write(s, "a\nb\r\tc\n", 7); drain(m, "out");
	set(0, 0, 0, 0, 0, OPOST); write(s, "a\nb", 3); drain(m, "raw out");
	set(0, 0, 0, 0, OCRNL, ONLCR); write(s, "a\rb\n", 4); drain(m, "ocrnl");
	set(0, 0, 0, 0, XTABS, 0); write(s, "ab\tc\n", 5); drain(m, "xtabs");
	set(0, 0, 0, 0, ONOCR, 0); write(s, "\rab\r", 4); drain(m, "onocr");
	set(0, 0, 0, 0, 0, 0);

	printf("-- stop and start\n");
	write(m, "\x13", 1);
	// Linux acts on what the master wrote a moment later.
	usleep(20000);
	fcntl(s, F_SETFL, O_NONBLOCK);
	int r = write(s, "held\n", 5);
	printf("write while stopped: %s\n", r < 0 && errno == EAGAIN ? "EAGAIN" : "taken");
	write(m, "\x11", 1);
	usleep(20000);
	r = write(s, "gone\n", 5);
	printf("write after start: %d\n", r);
	drain(m, "out");
	char b[8];
	r = read(s, b, sizeof b);
	printf("nothing typed: %s\n", r < 0 && errno == EAGAIN ? "EAGAIN" : "other");
	fcntl(s, F_SETFL, 0);

	printf("-- flush\n");
	write(m, "typed\nmore\n", 11);
	drain(m, "echo");
	tcflush(s, TCIFLUSH);
	struct pollfd p = { s, POLLIN, 0 };
	printf("readable after flush %d\n", poll(&p, 1, 50));
	write(m, "half", 4);
	drain(m, "echo");
	printf("half a line readable %d\n", poll(&p, 1, 50));
	struct termios t = base; t.c_lflag &= ~ICANON; tcsetattr(s, TCSANOW, &t);
	readlines();
	tcsetattr(s, TCSANOW, &base);
	printf("-- long line\n");
	for (int i = 0; i < 500; i++) write(m, "0123456789", 10);
	write(m, "\n", 1);
	static char big[8192];
	int total = 0;
	while (poll(&p, 1, 100) > 0) { total = read(s, big, sizeof big); break; }
	printf("read %d ends newline %d\n", total, total > 0 && big[total - 1] == '\n');
	return 0;
}

#undef base
#undef drain
#undef m
#undef readlines
#undef s
#undef set
#undef show
#undef type
#undef main

#define later raw_later
#define m raw_m
#define mode raw_mode
#define ms raw_ms
#define readone raw_readone
#define s raw_s
#define main case_raw
// Reading out of line mode: VMIN and VTIME, cfmakeraw, poll, and the master's side of each.

static int m, s;

static long ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000 + t.tv_nsec / 1000000; }

static void mode(int min, int time)
{
	struct termios t;
	tcgetattr(s, &t);
	cfmakeraw(&t);
	t.c_cc[VMIN] = min; t.c_cc[VTIME] = time;
	tcsetattr(s, TCSAFLUSH, &t);
}

static void *later(void *keys)
{
	for (const char *k = keys; *k; k++) { usleep(40000); write(m, k, 1); }
	return 0;
}

// What a read waited for sets the least it may take. A loaded computer only makes it later, so nothing but a read that
// never ends on its own is held to a most.
static void readone(const char *label, int want, const char *typed, long least, const char *said)
{
	char b[64] = "";
	pthread_t th;
	if (typed) pthread_create(&th, 0, later, (void *)typed);
	long start = ms();
	int n = read(s, b, want);
	long took = ms() - start;
	if (typed) pthread_join(th, 0);
	printf("%s: %d [%.*s] %s\n", label, n, n > 0 ? n : 0, b, took < least ? "too soon" : took < 5000 ? said : "too late");
}

int main(void)
{
	openpty(&m, &s, 0, 0, 0);
	mode(0, 0);
	readone("min0 time0 empty", 8, 0, 0, "at once");
	write(m, "ab", 2); usleep(20000);
	readone("min0 time0 has", 8, 0, 0, "at once");
	mode(0, 2);
	readone("min0 time2 nothing", 8, 0, 180, "waited long");
	mode(0, 50);
	readone("min0 time2 one comes", 8, "x", 25, "waited");
	mode(3, 0);
	readone("min3 time0", 8, "abc", 100, "waited");
	write(m, "wxyz", 4); usleep(20000);
	readone("min3 asks 2", 2, 0, 0, "at once");
	readone("min3 rest short", 2, 0, 0, "at once");
	mode(5, 1);
	write(m, "q", 1); usleep(20000);
	readone("min5 time1 one byte", 8, 0, 75, "waited");
	mode(1, 0);
	write(m, "\x03\x04\r\x7f", 4); usleep(20000);
	char b[16];
	int n = read(s, b, sizeof b);
	printf("raw bytes %d: %d %d %d %d\n", n, b[0], b[1], b[2], b[3]);
	struct pollfd p = { m, POLLIN, 0 };
	printf("echo in raw %d\n", poll(&p, 1, 50));

	mode(1, 0);
	struct pollfd ps = { s, POLLIN | POLLOUT, 0 };
	poll(&ps, 1, 0);
	printf("slave idle in %d out %d\n", !!(ps.revents & POLLIN), !!(ps.revents & POLLOUT));
	write(m, "k", 1); usleep(20000);
	poll(&ps, 1, 0);
	int got;
	ioctl(s, FIONREAD, &got);
	printf("slave has in %d count %d\n", !!(ps.revents & POLLIN), got);
	read(s, b, 1);
	write(s, "out", 3);
	fd_set set; FD_ZERO(&set); FD_SET(m, &set);
	struct timeval tv = { 1, 0 };
	printf("select master %d\n", select(m + 1, &set, 0, 0, &tv));
	ioctl(m, FIONREAD, &got);
	printf("master has %d\n", got);
	read(m, b, sizeof b);

	printf("-- packet mode\n");
	int on = 1;
	ioctl(m, TIOCPKT, &on);
	write(s, "pk", 2);
	n = read(m, b, sizeof b);
	printf("data %d type %d [%.2s]\n", n, b[0], b + 1);
	tcflush(s, TCIOFLUSH);
	p.events = POLLIN | POLLPRI;
	if (poll(&p, 1, 100) > 0) { n = read(m, b, sizeof b); printf("after flush %d\n", n); } else printf("after flush nothing\n");
	on = 0;
	ioctl(m, TIOCPKT, &on);

	printf("-- the other end closes\n");
	write(s, "last", 4);
	close(s);
	n = read(m, b, sizeof b);
	printf("drain %d\n", n);
	n = read(m, b, sizeof b);
	printf("then %s\n", n < 0 && errno == EIO ? "EIO" : n == 0 ? "0" : "other");
	p.events = POLLIN;
	poll(&p, 1, 100);
	printf("master hup %d\n", !!(p.revents & POLLHUP));
	char *name = ptsname(m);
	s = open(name, O_RDWR | O_NOCTTY);
	printf("reopened %d\n", s >= 0);
	write(s, "again", 5);
	printf("read %d\n", (int)read(m, b, sizeof b));
	close(m);
	mode(1, 0);
	n = read(s, b, sizeof b);
	printf("slave after master closed: read %d\n", n);
	n = write(s, "x", 1);
	printf("write %s\n", n < 0 && errno == EIO ? "EIO" : "other");
	struct pollfd q = { s, POLLIN, 0 };
	poll(&q, 1, 100);
	printf("slave hup %d in %d\n", !!(q.revents & POLLHUP), !!(q.revents & POLLIN));
	return 0;
}

#undef later
#undef m
#undef mode
#undef ms
#undef readone
#undef s
#undef main

#ifndef __wasm_exception_handling__
#define child session_child
#define expect session_expect
#define interrupted session_interrupted
#define len session_len
#define on_int session_on_int
#define on_winch session_on_winch
#define onhup session_onhup
#define resized session_resized
#define seen session_seen
#define until session_until
#define main case_session
// A program on the other end of forkpty: what a shell or a test driver does with it.

static char seen[8192]; static int len;

static int until(int m, const char *want)
{
	struct pollfd p = { m, POLLIN, 0 };
	while (!strstr(seen, want)) {
		if (poll(&p, 1, 30000) <= 0) return 0;
		int n = read(m, seen + len, sizeof seen - 1 - len);
		if (n <= 0) return 0;
		len += n; seen[len] = 0;
	}
	return 1;
}

static void expect(int m, const char *send, const char *want)
{
	len = 0; seen[0] = 0;
	if (send) write(m, send, strlen(send));
	if (until(m, want)) printf("seen\n"); else printf("MISSING %s: [%s] %d\n", want, seen, errno);
}

static volatile sig_atomic_t interrupted, resized;
static void on_int(int s) { interrupted = 1; }
static void on_winch(int s) { resized = 1; }

static void child(void)
{
	struct sigaction a = { 0 };
	a.sa_handler = on_int; sigaction(SIGINT, &a, 0);
	a.sa_handler = on_winch; sigaction(SIGWINCH, &a, 0);
	struct winsize w;
	ioctl(0, TIOCGWINSZ, &w);
	printf("tty %d%d%d size %dx%d name %d\n", isatty(0), isatty(1), isatty(2), w.ws_col, w.ws_row, !strncmp(ttyname(0), "/dev/pts/", 9));
	int t = open("/dev/tty", O_RDWR);
	write(t, "via dev tty\n", 12);
	close(t);
	fflush(stdout);
	// Both are taken only inside the wait, so one that comes between two waits is not missed.
	sigset_t held, waiting;
	sigemptyset(&held);
	sigaddset(&held, SIGINT);
	sigaddset(&held, SIGWINCH);
	sigprocmask(SIG_BLOCK, &held, &waiting);
	char line[128];
	for (;;) {
		struct pollfd in = { 0, POLLIN, 0 };
		int n = ppoll(&in, 1, 0, &waiting) < 0 ? -1 : read(0, line, sizeof line - 1);
		if (n < 0 && errno == EINTR) {
			if (interrupted) { printf("got INT\n"); interrupted = 0; }
			if (resized) { ioctl(0, TIOCGWINSZ, &w); printf("got WINCH %dx%d\n", w.ws_col, w.ws_row); resized = 0; }
			fflush(stdout);
			continue;
		}
		if (n <= 0) break;
		line[n] = 0;
		if (!strcmp(line, "pass\n")) {
			char *p = getpass("password: ");
			printf("heard %s\n", p);
		} else if (!strcmp(line, "quit\n")) {
			exit(7);
		} else printf("line %d\n", n);
		fflush(stdout);
	}
	printf("end of input\n");
	exit(3);
}

static void onhup(int s) { _exit(9); }

int main(void)
{
	int m, status;
	char name[64] = "";
	struct winsize w = { 30, 90, 0, 0 };
	fflush(stdout);
	pid_t pid = forkpty(&m, name, 0, &w);
	if (pid == 0) child();
	printf("forkpty %d name %d\n", pid > 0, !strncmp(name, "/dev/pts/", 9));
	len = 0;
	printf("%s\n", until(m, "tty 111 size 90x30 name 1") ? "seen" : "MISSING");
	printf("%s\n", until(m, "via dev tty") ? "seen" : "MISSING");
	expect(m, "abc\r", "line 4");
	expect(m, "\x03", "got INT");
	w.ws_col = 120; w.ws_row = 40;
	len = 0; seen[0] = 0;
	ioctl(m, TIOCSWINSZ, &w);
	printf("%s\n", until(m, "got WINCH 120x40") ? "seen" : "MISSING");
	expect(m, "pass\r", "password: ");
	expect(m, "s3cret\r", "heard s3cret");
	printf("secret echoed %d\n", !!strstr(seen, "s3cret\r\nheard"));
	expect(m, "\x04", "end of input");
	waitpid(pid, &status, 0);
	printf("status %d %d\n", WIFEXITED(status), WEXITSTATUS(status));
	struct pollfd p = { m, POLLIN, 0 };
	poll(&p, 1, 1000);
	int n;
	while ((n = read(m, seen, sizeof seen)) > 0) ;
	printf("after exit %s\n", n < 0 && errno == EIO ? "EIO" : "other");
	close(m);

	printf("-- ctrl-c ends a child that does not catch it\n");
	fflush(stdout);
	pid = forkpty(&m, 0, 0, 0);
	if (pid == 0) { printf("ready\n"); fflush(stdout); for (;;) sleep(1); }
	len = 0; seen[0] = 0;
	until(m, "ready");
	write(m, "\x03", 1);
	waitpid(pid, &status, 0);
	printf("signalled %d %d\n", WIFSIGNALED(status), WTERMSIG(status) == SIGINT);
	close(m);

	printf("-- closing the master hangs up\n");
	fflush(stdout);
	pid = forkpty(&m, 0, 0, 0);
	if (pid == 0) { signal(SIGHUP, onhup); printf("ready\n"); fflush(stdout); for (;;) sleep(1); }
	len = 0; seen[0] = 0;
	until(m, "ready");
	close(m);
	waitpid(pid, &status, 0);
	printf("hung up %d %d\n", WIFEXITED(status), WEXITSTATUS(status));

	printf("-- login_tty and exec\n");
	fflush(stdout);
	int s;
	openpty(&m, &s, 0, 0, 0);
	pid = fork();
	if (pid == 0) {
		close(m);
		login_tty(s);
		printf("child tty %d\n", isatty(1));
		fflush(stdout);
		_exit(0);
	}
	close(s);
	len = 0; seen[0] = 0;
	printf("%s\n", until(m, "child tty 1") ? "seen" : "MISSING");
	waitpid(pid, &status, 0);
	close(m);
	return 0;
}

#undef child
#undef expect
#undef interrupted
#undef len
#undef on_int
#undef on_winch
#undef onhup
#undef resized
#undef seen
#undef until
#undef main
#endif

int main(int argc, char **argv)
{
	const char *name = argc > 1 ? argv[1] : "";
	if (!strcmp(name, "open")) return case_open();
	if (!strcmp(name, "lines")) return case_lines();
	if (!strcmp(name, "raw")) return case_raw();
#ifndef __wasm_exception_handling__
	if (!strcmp(name, "session")) return case_session();
#endif
	return 64;
}
