// builds: asyncify
// System V semaphores and messages, POSIX message queues and named semaphores: what a family of programs shares.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <mqueue.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/msg.h>
#include <sys/sem.h>
#include <sys/wait.h>
#include <unistd.h>

static void say(const char *what, long r)
{
	if (r < 0) printf("%s %d\n", what, errno == EAGAIN ? 1 : errno == EIDRM ? 2 : errno == EEXIST ? 3 : errno == ENOENT ? 4 : errno == ENOMSG ? 5 : errno == EBUSY ? 6 : errno == E2BIG ? 7 : -1);
	else printf("%s ok %ld\n", what, r);
}

static int op(int id, int num, int by, int flags)
{
	struct sembuf b = {num, by, flags};
	return semop(id, &b, 1);
}

static void semaphores(void)
{
	int id = semget(1234, 2, IPC_CREAT | IPC_EXCL | 0600);
	say("create", id >= 0);
	say("again", semget(1234, 2, IPC_CREAT | IPC_EXCL | 0600));
	struct sembuf group[2] = {{0, 1, 0}, {1, -1, IPC_NOWAIT}};
	say("group", semop(id, group, 2));
	say("untouched", semctl(id, 0, GETVAL));
	pid_t p = fork();
	if (p == 0) {
		op(id, 0, 1, 0);
		op(id, 1, 1, SEM_UNDO);
		_exit(0);
	}
	say("taken", op(id, 0, -1, 0));
	waitpid(p, 0, 0);
	say("undone", semctl(id, 1, GETVAL));
	p = fork();
	if (p == 0) {
		say("waiter", op(id, 1, -1, 0));
		_exit(0);
	}
	while (semctl(id, 1, GETNCNT) != 1) usleep(5000);
	int removed = semctl(id, 0, IPC_RMID);
	waitpid(p, 0, 0);
	say("removed", removed);
}

struct m { long type; char text[16]; };

static void messages(void)
{
	int id = msgget(IPC_PRIVATE, 0600);
	struct m m = {2, "two"};
	msgsnd(id, &m, 4, 0);
	m.type = 1;
	strcpy(m.text, "one");
	msgsnd(id, &m, 4, 0);
	say("short", msgrcv(id, &m, 1, 0, IPC_NOWAIT));
	say("lowest", msgrcv(id, &m, 16, -2, 0));
	printf("%ld %s\n", m.type, m.text);
	say("rest", msgrcv(id, &m, 16, 0, 0));
	printf("%ld %s\n", m.type, m.text);
	say("empty", msgrcv(id, &m, 16, 0, IPC_NOWAIT));
	pid_t p = fork();
	if (p == 0) {
		m.type = 5;
		msgsnd(id, &m, 4, 0);
		_exit(0);
	}
	say("from child", msgrcv(id, &m, 16, 5, 0));
	waitpid(p, 0, 0);
	msgctl(id, IPC_RMID, 0);
}

static volatile int signalled, called;
static void on_signal(int s) { (void)s; signalled++; }
static void on_thread(union sigval v) { called = v.sival_int; }

static void queues(void)
{
	struct mq_attr attr = {.mq_maxmsg = 2, .mq_msgsize = 16};
	mqd_t q = mq_open("/q", O_RDWR | O_CREAT | O_EXCL | O_NONBLOCK, 0600, &attr);
	say("open", q >= 0);
	signal(SIGUSR1, on_signal);
	struct sigevent ev = {.sigev_notify = SIGEV_SIGNAL, .sigev_signo = SIGUSR1};
	say("notify", mq_notify(q, &ev));
	say("busy", mq_notify(q, &ev));
	mq_send(q, "low", 4, 1);
	mq_send(q, "high", 5, 3);
	say("full", mq_send(q, "x", 1, 0));
	char text[16];
	unsigned priority;
	for (int i = 0; i < 2; i++) {
		long n = mq_receive(q, text, 16, &priority);
		printf("%ld %u %s\n", n, priority, text);
	}
	usleep(20000);
	printf("signalled %d\n", signalled);
	struct sigevent th = {.sigev_notify = SIGEV_THREAD};
	th.sigev_notify_function = on_thread;
	th.sigev_value.sival_int = 9;
	say("thread", mq_notify(q, &th));
	mq_send(q, "t", 2, 0);
	for (int i = 0; i < 200 && !called; i++) usleep(5000);
	printf("called %d\n", called);
	say("unlink", mq_unlink("/q"));
	say("gone", mq_open("/q", O_RDONLY));
}

static void named(void)
{
	sem_t *s = sem_open("/n", O_CREAT | O_EXCL, 0600, 0);
	say("open", s != SEM_FAILED);
	say("same", sem_open("/n", 0) == s);
	say("empty", sem_trywait(s));
	pid_t p = fork();
	if (p == 0) {
		sem_post(s);
		_exit(0);
	}
	say("wait", sem_wait(s));
	waitpid(p, 0, 0);
	say("unlink", sem_unlink("/n"));
	say("absent", sem_open("/n", 0) == SEM_FAILED ? -1 : 0);
	sem_post(s);
	int value;
	sem_getvalue(s, &value);
	say("value", value);
}

int main(int argc, char **argv)
{
	setvbuf(stdout, 0, _IONBF, 0);
	if (!strcmp(argv[1], "semaphores")) semaphores();
	else if (!strcmp(argv[1], "messages")) messages();
	else if (!strcmp(argv[1], "queues")) queues();
	else named();
	return 0;
}
