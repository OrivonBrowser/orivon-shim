// builds: exceptions asyncify
// An input device the page serves (../page-devices.test.ts): listed, watched, asked what it is, read as an event device
// and as a joystick, rumbled, and taken away and given back.
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/joystick.h>
#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <unistd.h>

static int bit (const unsigned char *bits, int code) { return (bits[code / 8] >> (code % 8)) & 1; }

static void list (void)
{
  struct dirent **names;
  int n = scandir ("/dev/input", &names, 0, alphasort);
  printf ("/dev/input:");
  for (int i = 0; i < n; i++)
    if (names[i]->d_name[0] != '.') printf (" %s", names[i]->d_name);
  printf ("\n");
}

static void events (int fd)
{
  struct input_event ev[16];
  struct pollfd poller = { .fd = fd, .events = POLLIN };
  poll (&poller, 1, 2000);
  ssize_t n = read (fd, ev, sizeof ev);
  for (ssize_t i = 0; i < n / (ssize_t) sizeof *ev; i++) printf ("event %d %d %d\n", ev[i].type, ev[i].code, ev[i].value);
}

static void joystick (int fd, int count)
{
  struct js_event ev;
  struct pollfd poller = { .fd = fd, .events = POLLIN };
  for (int i = 0; i < count && poll (&poller, 1, 2000) == 1 && read (fd, &ev, sizeof ev) == sizeof ev; i++)
    printf ("js %d %d %d\n", ev.type, ev.number, ev.value);
}

static void play (int fd, int effect, int count)
{
  struct input_event ev = { .type = EV_FF, .code = effect, .value = count };
  if (write (fd, &ev, sizeof ev) != sizeof ev) printf ("write: %s\n", strerror (errno));
}

static void watched (int notify, int count)
{
  char buffer[512];
  struct pollfd poller = { .fd = notify, .events = POLLIN };
  while (count > 0 && poll (&poller, 1, 2000) == 1) {
    ssize_t n = read (notify, buffer, sizeof buffer);
    for (char *at = buffer; at < buffer + n; at += sizeof (struct inotify_event) + ((struct inotify_event *) at)->len, count--) {
      struct inotify_event *event = (struct inotify_event *) at;
      printf ("%s %s\n", event->mask & IN_CREATE ? "created" : event->mask & IN_DELETE ? "deleted" : "other", event->name);
    }
  }
}

int main (void)
{
  setvbuf (stdout, 0, _IOLBF, 0);
  struct stat about;
  if (stat ("/dev/input/event0", &about) < 0) return 1;
  printf ("event0: char %d, %u:%u\n", S_ISCHR (about.st_mode), major (about.st_rdev), minor (about.st_rdev));
  list ();
  int notify = inotify_init1 (IN_NONBLOCK);
  inotify_add_watch (notify, "/dev/input", IN_CREATE | IN_DELETE);

  int fd = open ("/dev/input/event0", O_RDWR | O_NONBLOCK);
  int version = 0;
  struct input_id id;
  char name[64] = "";
  unsigned char types[4] = { 0 }, keys[96] = { 0 }, ff[16] = { 0 };
  struct input_absinfo axis;
  ioctl (fd, EVIOCGVERSION, &version);
  ioctl (fd, EVIOCGID, &id);
  printf ("name %d: %s\n", ioctl (fd, EVIOCGNAME (sizeof name), name), name);
  printf ("version %x, id %d %04x %04x %04x\n", version, id.bustype, id.vendor, id.product, id.version);
  ioctl (fd, EVIOCGBIT (0, sizeof types), types);
  ioctl (fd, EVIOCGBIT (EV_KEY, sizeof keys), keys);
  ioctl (fd, EVIOCGBIT (EV_FF, sizeof ff), ff);
  printf ("types key %d abs %d ff %d, south %d east %d, rumble %d\n", bit (types, EV_KEY), bit (types, EV_ABS), bit (types, EV_FF),
          bit (keys, BTN_SOUTH), bit (keys, BTN_EAST), bit (ff, FF_RUMBLE));
  ioctl (fd, EVIOCGABS (ABS_X), &axis);
  printf ("x %d %d %d flat %d\n", axis.value, axis.minimum, axis.maximum, axis.flat);
  errno = 0;
  printf ("no axis: %d %d\n", ioctl (fd, EVIOCGABS (ABS_RZ), &axis), errno == EINVAL);
  errno = 0;
  struct input_event early;
  printf ("nothing: %zd %d\n", read (fd, &early, sizeof early), errno == EAGAIN);

  int js = open ("/dev/input/js0", O_RDONLY | O_NONBLOCK);
  unsigned char axes = 0, buttons = 0;
  unsigned short map[KEY_MAX - BTN_MISC + 1];
  ioctl (js, JSIOCGAXES, &axes);
  ioctl (js, JSIOCGBUTTONS, &buttons);
  ioctl (js, JSIOCGBTNMAP, map);
  printf ("js axes %d buttons %d first %x\n", axes, buttons, map[0]);
  joystick (js, axes + buttons);

  struct ff_effect effect = { .type = FF_RUMBLE, .id = -1, .replay = { .length = 500, .delay = 0 }, .u.rumble = { 0xc000, 0x4000 } };
  printf ("upload %d id %d\n", ioctl (fd, EVIOCSFF, &effect), effect.id);
  play (fd, effect.id, 1);
  events (fd);
  joystick (js, 2);
  ioctl (fd, EVIOCGABS (ABS_X), &axis);
  unsigned char held[96] = { 0 };
  ioctl (fd, EVIOCGKEY (sizeof held), held);
  printf ("now x %d, south held %d\n", axis.value, bit (held, BTN_SOUTH));

  play (fd, effect.id, 2);
  struct pollfd poller = { .fd = fd, .events = POLLIN };
  // The page reports the release of what was held and takes the device away at once: the release is read first.
  usleep (200000);
  poll (&poller, 1, 2000);
  events (fd);
  errno = 0;
  ssize_t gone = read (fd, &early, sizeof early);
  printf ("gone: %zd %d, hangup %d\n", gone, errno == ENODEV, !!(poller.revents & POLLHUP));
  watched (notify, 2);
  int old = fd;
  close (js);
  watched (notify, 2);
  list ();
  fd = open ("/dev/input/event0", O_RDWR | O_NONBLOCK);
  printf ("again: %d\n", fd >= 0);
  // What the device that came back reports is not for who still holds the one that went.
  effect.id = -1;
  ioctl (fd, EVIOCSFF, &effect);
  play (fd, effect.id, 3);
  events (fd);
  errno = 0;
  gone = read (old, &early, sizeof early);
  printf ("still gone: %zd %d\n", gone, errno == ENODEV);
  close (old);
  close (fd);
  return 0;
}
