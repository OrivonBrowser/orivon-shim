// stty: shows and sets the modes of the terminal at standard input, which toybox has no command for. What it prints and
// answers is what GNU stty does, since programs read that output (`stty -a`, `stty size`, `stty -g`).
//
//   orivon-cc -Os stty.c -o stty.wasm && gzip -9n stty.wasm

#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <termios.h>
#include <unistd.h>

enum group { CONTROL, INPUT, OUTPUT, LOCAL, GROUPS };
// What `stty sane` makes of it; a flag it leaves alone is never named by a bare `stty`.
enum sane { ALONE, ON, OFF };

struct flag { const char *name; enum group group; tcflag_t bits, mask; enum sane sane; int hidden; };

// In the order they are printed. One with a mask is a value of a field, shown where it is the field's.
static const struct flag flags[] = {
  {"parenb", CONTROL, PARENB, 0, ALONE, 0}, {"parodd", CONTROL, PARODD, 0, ALONE, 0}, {"cmspar", CONTROL, CMSPAR, 0, ALONE, 0},
  {"cs5", CONTROL, CS5, CSIZE, ALONE, 0}, {"cs6", CONTROL, CS6, CSIZE, ALONE, 0}, {"cs7", CONTROL, CS7, CSIZE, ALONE, 0}, {"cs8", CONTROL, CS8, CSIZE, ALONE, 0},
  {"hupcl", CONTROL, HUPCL, 0, ALONE, 0}, {"hup", CONTROL, HUPCL, 0, ALONE, 1}, {"cstopb", CONTROL, CSTOPB, 0, ALONE, 0},
  {"cread", CONTROL, CREAD, 0, ON, 0}, {"clocal", CONTROL, CLOCAL, 0, ALONE, 0}, {"crtscts", CONTROL, CRTSCTS, 0, ALONE, 0},
  {"ignbrk", INPUT, IGNBRK, 0, OFF, 0}, {"brkint", INPUT, BRKINT, 0, ON, 0}, {"ignpar", INPUT, IGNPAR, 0, ALONE, 0}, {"parmrk", INPUT, PARMRK, 0, ALONE, 0},
  {"inpck", INPUT, INPCK, 0, ALONE, 0}, {"istrip", INPUT, ISTRIP, 0, ALONE, 0}, {"inlcr", INPUT, INLCR, 0, OFF, 0}, {"igncr", INPUT, IGNCR, 0, OFF, 0},
  {"icrnl", INPUT, ICRNL, 0, ON, 0}, {"ixon", INPUT, IXON, 0, ALONE, 0}, {"ixoff", INPUT, IXOFF, 0, OFF, 0}, {"tandem", INPUT, IXOFF, 0, OFF, 1},
  {"iuclc", INPUT, IUCLC, 0, OFF, 0}, {"ixany", INPUT, IXANY, 0, OFF, 0}, {"imaxbel", INPUT, IMAXBEL, 0, ON, 0}, {"iutf8", INPUT, IUTF8, 0, OFF, 0},
  {"opost", OUTPUT, OPOST, 0, ON, 0}, {"olcuc", OUTPUT, OLCUC, 0, OFF, 0}, {"ocrnl", OUTPUT, OCRNL, 0, OFF, 0}, {"onlcr", OUTPUT, ONLCR, 0, ON, 0},
  {"onocr", OUTPUT, ONOCR, 0, OFF, 0}, {"onlret", OUTPUT, ONLRET, 0, OFF, 0}, {"ofill", OUTPUT, OFILL, 0, OFF, 0}, {"ofdel", OUTPUT, OFDEL, 0, OFF, 0},
  {"nl1", OUTPUT, NL1, NLDLY, OFF, 0}, {"nl0", OUTPUT, NL0, NLDLY, ON, 0},
  {"cr3", OUTPUT, CR3, CRDLY, OFF, 0}, {"cr2", OUTPUT, CR2, CRDLY, OFF, 0}, {"cr1", OUTPUT, CR1, CRDLY, OFF, 0}, {"cr0", OUTPUT, CR0, CRDLY, ON, 0},
  {"tab3", OUTPUT, TAB3, TABDLY, OFF, 0}, {"tab2", OUTPUT, TAB2, TABDLY, OFF, 0}, {"tab1", OUTPUT, TAB1, TABDLY, OFF, 0}, {"tab0", OUTPUT, TAB0, TABDLY, ON, 0},
  {"bs1", OUTPUT, BS1, BSDLY, OFF, 0}, {"bs0", OUTPUT, BS0, BSDLY, ON, 0}, {"vt1", OUTPUT, VT1, VTDLY, OFF, 0}, {"vt0", OUTPUT, VT0, VTDLY, ON, 0},
  {"ff1", OUTPUT, FF1, FFDLY, OFF, 0}, {"ff0", OUTPUT, FF0, FFDLY, ON, 0},
  {"isig", LOCAL, ISIG, 0, ON, 0}, {"icanon", LOCAL, ICANON, 0, ON, 0}, {"iexten", LOCAL, IEXTEN, 0, ON, 0}, {"echo", LOCAL, ECHO, 0, ON, 0},
  {"echoe", LOCAL, ECHOE, 0, ON, 0}, {"crterase", LOCAL, ECHOE, 0, ON, 1}, {"echok", LOCAL, ECHOK, 0, ON, 0}, {"echonl", LOCAL, ECHONL, 0, OFF, 0},
  {"noflsh", LOCAL, NOFLSH, 0, OFF, 0}, {"xcase", LOCAL, XCASE, 0, OFF, 0}, {"tostop", LOCAL, TOSTOP, 0, OFF, 0},
  {"echoprt", LOCAL, ECHOPRT, 0, OFF, 0}, {"prterase", LOCAL, ECHOPRT, 0, OFF, 1}, {"echoctl", LOCAL, ECHOCTL, 0, ON, 0}, {"ctlecho", LOCAL, ECHOCTL, 0, ON, 1},
  {"echoke", LOCAL, ECHOKE, 0, ON, 0}, {"crtkill", LOCAL, ECHOKE, 0, ON, 1}, {"flusho", LOCAL, FLUSHO, 0, OFF, 0}, {"extproc", LOCAL, EXTPROC, 0, OFF, 0},
};
#define FLAGS (sizeof flags / sizeof *flags)

struct character { const char *name; int at; cc_t sane; };
static const struct character characters[] = {
  {"intr", VINTR, 3}, {"quit", VQUIT, 28}, {"erase", VERASE, 127}, {"kill", VKILL, 21}, {"eof", VEOF, 4}, {"eol", VEOL, 0}, {"eol2", VEOL2, 0}, {"swtch", VSWTC, 0},
  {"start", VSTART, 17}, {"stop", VSTOP, 19}, {"susp", VSUSP, 26}, {"rprnt", VREPRINT, 18}, {"werase", VWERASE, 23}, {"lnext", VLNEXT, 22}, {"discard", VDISCARD, 15},
};
#define CHARACTERS (sizeof characters / sizeof *characters)
#define PRINTED_CC 32 // The kernel's own have 19; GNU stty prints the C library's 32.

static const struct { speed_t code; long baud; } speeds[] = {
  {B0, 0}, {B50, 50}, {B75, 75}, {B110, 110}, {B134, 134}, {B150, 150}, {B200, 200}, {B300, 300}, {B600, 600}, {B1200, 1200}, {B1800, 1800}, {B2400, 2400},
  {B4800, 4800}, {B9600, 9600}, {B19200, 19200}, {B38400, 38400}, {B57600, 57600}, {B115200, 115200}, {B230400, 230400}, {B460800, 460800}, {B500000, 500000},
  {B576000, 576000}, {B921600, 921600}, {B1000000, 1000000}, {B1152000, 1152000}, {B1500000, 1500000}, {B2000000, 2000000}, {B2500000, 2500000},
  {B3000000, 3000000}, {B3500000, 3500000}, {B4000000, 4000000},
};
#define SPEEDS (sizeof speeds / sizeof *speeds)

static const char *device = "'standard input'";

static void fail (int hint, const char *format, ...) {
  va_list args;
  fflush(stdout);
  fputs("stty: ", stderr);
  va_start(args, format); vfprintf(stderr, format, args); va_end(args);
  fputs(hint ? "\nTry 'stty --help' for more information.\n" : "\n", stderr);
  exit(1);
}

static tcflag_t *field (struct termios *t, enum group group) {
  return group == CONTROL ? &t->c_cflag : group == INPUT ? &t->c_iflag : group == OUTPUT ? &t->c_oflag : &t->c_lflag;
}

static long baud (speed_t code) {
  for (size_t i = 0; i < SPEEDS; i++) if (speeds[i].code == code) return speeds[i].baud;
  return 0;
}

static int width = 80, column;

/** Words one after another, on the next line where the terminal's ends. */
static void word (const char *format, ...) {
  char text[128];
  va_list args;
  va_start(args, format); int length = vsnprintf(text, sizeof text, format, args); va_end(args);
  if (column > 0) {
    if (column + length + 1 > width) { putchar('\n'); column = 0; } else { putchar(' '); column++; }
  }
  fputs(text, stdout);
  column += length;
}
static void line (void) { if (column > 0) putchar('\n'); column = 0; }

static const char *visible (cc_t c) {
  static char text[8];
  char *at = text;
  if (c == 0) return "<undef>";
  if (c >= 128) { *at++ = 'M'; *at++ = '-'; c -= 128; }
  if (c < 32) { *at++ = '^'; *at++ = c + 64; } else if (c == 127) { *at++ = '^'; *at++ = '?'; } else *at++ = c;
  *at = 0;
  return text;
}

static void show_speed (struct termios *t) {
  speed_t in = cfgetispeed(t), out = cfgetospeed(t);
  if (in == 0 || in == out) word("speed %ld baud;", baud(out)); else word("ispeed %ld baud; ospeed %ld baud;", baud(in), baud(out));
}

static void show (struct termios *t, int all) {
  struct winsize size;
  show_speed(t);
  if (all && ioctl(0, TIOCGWINSZ, &size) == 0) word("rows %d; columns %d;", size.ws_row, size.ws_col);
  word("line = %d;", t->c_line);
  line();
  for (size_t i = 0; i < CHARACTERS; i++) {
    cc_t now = t->c_cc[characters[i].at];
    if (all || now != characters[i].sane) word("%s = %s;", characters[i].name, visible(now));
  }
  if (all || !(t->c_lflag & ICANON)) word("min = %d; time = %d;", t->c_cc[VMIN], t->c_cc[VTIME]);
  line();
  for (int group = 0; group < GROUPS; group++) {
    for (size_t i = 0; i < FLAGS; i++) {
      const struct flag *f = &flags[i];
      if (f->group != group || f->hidden) continue;
      tcflag_t now = *field(t, f->group);
      int on = (now & (f->mask ? f->mask : f->bits)) == f->bits;
      if (f->mask) { if (on && (all || f->sane == OFF)) word("%s", f->name); }
      else if (all || (on ? f->sane == OFF : f->sane == ON)) word("%s%s", on ? "" : "-", f->name);
    }
    line();
  }
}

static void save (struct termios *t) {
  printf("%x:%x:%x:%x", t->c_iflag, t->c_oflag, t->c_cflag, t->c_lflag);
  for (int i = 0; i < PRINTED_CC; i++) printf(":%x", i < NCCS ? t->c_cc[i] : 0);
  putchar('\n');
}

static int restore (struct termios *t, const char *text) {
  unsigned long values[4 + PRINTED_CC];
  for (int i = 0; i < 4 + PRINTED_CC; i++) {
    char *end;
    errno = 0;
    values[i] = strtoul(text, &end, 16);
    if (end == text || errno || *end != (i == 3 + PRINTED_CC ? 0 : ':') || (i >= 4 && values[i] > 255)) return 0;
    text = end + 1;
  }
  t->c_iflag = values[0]; t->c_oflag = values[1]; t->c_cflag = values[2]; t->c_lflag = values[3];
  for (int i = 0; i < PRINTED_CC && i < NCCS; i++) t->c_cc[i] = values[4 + i];
  cfsetospeed(t, t->c_cflag & (CBAUD | CBAUDEX)); cfsetispeed(t, t->c_cflag & (CBAUD | CBAUDEX));
  return 1;
}

/** Sets or clears one named flag. */
static int set_flag (struct termios *t, const char *name, int on) {
  for (size_t i = 0; i < FLAGS; i++) {
    const struct flag *f = &flags[i];
    if (strcmp(f->name, name) != 0) continue;
    tcflag_t *at = field(t, f->group);
    if (f->mask) { if (!on) return 0; *at = (*at & ~f->mask) | f->bits; } else if (on) *at |= f->bits; else *at &= ~f->bits;
    return 1;
  }
  return 0;
}

/** Several at once, `-` before each that is cleared. */
static void set_flags (struct termios *t, const char *names) {
  char copy[256];
  snprintf(copy, sizeof copy, "%s", names);
  for (char *name = strtok(copy, " "); name; name = strtok(NULL, " ")) set_flag(t, *name == '-' ? name + 1 : name, *name != '-');
}

static void sane (struct termios *t) {
  for (size_t i = 0; i < CHARACTERS; i++) t->c_cc[characters[i].at] = characters[i].sane;
  t->c_cc[VMIN] = 1; t->c_cc[VTIME] = 0;
  for (size_t i = 0; i < FLAGS; i++) {
    if (flags[i].sane == ALONE || (flags[i].mask && flags[i].sane == OFF)) continue;
    set_flag(t, flags[i].name, flags[i].sane == ON);
  }
}

/** The names that stand for several settings; `on` is false for one written with `-`. */
static int set_together (struct termios *t, const char *name, int on) {
#define IS(word) (strcmp(name, word) == 0)
  if (IS("raw") || IS("cooked")) {
    if (IS("raw") == on) {
      set_flags(t, "-ignbrk -brkint -ignpar -parmrk -inpck -istrip -inlcr -igncr -icrnl -ixon -ixoff -iuclc -ixany -imaxbel -opost -isig -icanon -xcase");
      t->c_cc[VMIN] = 1; t->c_cc[VTIME] = 0;
    } else {
      set_flags(t, "brkint ignpar istrip icrnl ixon opost isig icanon");
      if (VMIN == VEOF) { t->c_cc[VEOF] = 4; t->c_cc[VEOL] = 0; }
    }
  } else if (IS("cbreak")) set_flags(t, on ? "-icanon" : "icanon");
  else if (IS("nl")) set_flags(t, on ? "-icrnl -onlcr" : "icrnl -inlcr -igncr onlcr -ocrnl -onlret");
  else if (IS("evenp") || IS("parity")) set_flags(t, on ? "parenb -parodd cs7" : "-parenb cs8");
  else if (IS("oddp")) set_flags(t, on ? "parenb parodd cs7" : "-parenb cs8");
  else if (IS("pass8")) set_flags(t, on ? "-parenb -istrip cs8" : "parenb istrip cs7");
  else if (IS("litout")) set_flags(t, on ? "-parenb -istrip -opost cs8" : "parenb istrip opost cs7");
  else if (IS("decctlq")) set_flags(t, on ? "-ixany" : "ixany");
  else if (IS("tabs")) set_flags(t, on ? "tab0" : "tab3");
  else if (IS("lcase") || IS("LCASE")) set_flags(t, on ? "xcase iuclc olcuc" : "-xcase -iuclc -olcuc");
  else if (!on) return 0;
  else if (IS("sane")) sane(t);
  else if (IS("ek")) { t->c_cc[VERASE] = 127; t->c_cc[VKILL] = 21; }
  else if (IS("crt")) set_flags(t, "echoe echoctl echoke");
  else if (IS("dec")) { set_flags(t, "echoe echoctl echoke -ixany"); t->c_cc[VINTR] = 3; t->c_cc[VERASE] = 127; t->c_cc[VKILL] = 21; }
  else return 0;
  return 1;
}

static unsigned long number (const char *text, unsigned long most) {
  char *end;
  errno = 0;
  unsigned long value = strtoul(text, &end, 0);
  if (*text < '0' || *text > '9' || *end) fail(0, "invalid integer argument: '%s'", text);
  if (errno || value > most) fail(0, "invalid integer argument: '%s': Numerical result out of range", text);
  return value;
}

static cc_t character (const char *text) {
  if (strcmp(text, "^-") == 0 || strcmp(text, "undef") == 0 || *text == 0) return 0;
  if (text[1] == 0) return *text;
  if (*text == '^') return text[1] == '?' ? 127 : text[1] & 0x1f;
  return number(text, 255);
}

static int speed_of (const char *text, speed_t *code) {
  char *end;
  long value = strtol(text, &end, 10);
  if (end == text || *end) return 0;
  for (size_t i = 0; i < SPEEDS; i++) if (speeds[i].baud == value) { *code = speeds[i].code; return 1; }
  return 0;
}

static void resize (int rows, int columns) {
  struct winsize size;
  if (ioctl(0, TIOCGWINSZ, &size) != 0) fail(0, "%s: %s", device, strerror(errno));
  if (rows >= 0) size.ws_row = rows;
  if (columns >= 0) size.ws_col = columns;
  if (ioctl(0, TIOCSWINSZ, &size) != 0) fail(0, "%s: %s", device, strerror(errno));
}

static int same (const struct termios *a, const struct termios *b) {
  return a->c_iflag == b->c_iflag && a->c_oflag == b->c_oflag && a->c_cflag == b->c_cflag && a->c_lflag == b->c_lflag &&
    a->c_line == b->c_line && memcmp(a->c_cc, b->c_cc, VEOL2 + 1) == 0;
}

int main (int argc, char **argv) {
  int all = 0, saving = 0, count = 0;
  char *file = NULL, **settings = calloc(argc + 1, sizeof *settings);
  // An option may stand anywhere; what is none is a setting, though it begins with `-` as well.
  for (int i = 1; i < argc; i++) {
    char *a = argv[i];
    if (strcmp(a, "-a") == 0 || strcmp(a, "--all") == 0) all = 1;
    else if (strcmp(a, "-g") == 0 || strcmp(a, "--save") == 0) saving = 1;
    else if (strcmp(a, "-F") == 0 || strcmp(a, "--file") == 0) { if (++i == argc) fail(1, "option requires an argument -- 'F'"); file = argv[i]; }
    else if (strncmp(a, "-F", 2) == 0) file = a + 2;
    else if (strncmp(a, "--file=", 7) == 0) file = a + 7;
    else if (strcmp(a, "--") != 0 && strcmp(a, "drain") != 0 && strcmp(a, "-drain") != 0) settings[count++] = a;
  }
  if (all && saving) fail(0, "the options for verbose and stty-readable output styles are\nmutually exclusive");
  if (count > 0 && (all || saving)) fail(0, "when specifying an output style, modes may not be set");
  if (file) {
    device = file;
    int fd = open(file, O_RDONLY | O_NONBLOCK);
    if (fd < 0 || dup2(fd, 0) < 0) fail(0, "%s: %s", file, strerror(errno));
    fcntl(0, F_SETFL, fcntl(0, F_GETFL) & ~O_NONBLOCK);
  }
  struct termios modes, before;
  if (tcgetattr(0, &modes) != 0) fail(0, "%s: %s", device, strerror(errno));
  before = modes;
  struct winsize shown;
  if (ioctl(1, TIOCGWINSZ, &shown) == 0 && shown.ws_col > 0) width = shown.ws_col;
  else if (getenv("COLUMNS") && atoi(getenv("COLUMNS")) > 0) width = atoi(getenv("COLUMNS"));
  if (saving) { save(&modes); return 0; }
  if (count == 0) { show(&modes, all); return 0; }

  for (int i = 0; i < count; i++) {
    char *name = settings[i], *value = settings[i + 1];
    int on = *name != '-';
    speed_t speed;
#define VALUE (value ? (i++, value) : (fail(1, "missing argument to '%s'", name), value))
    if (set_flag(&modes, on ? name : name + 1, on) || set_together(&modes, on ? name : name + 1, on)) continue;
    if (!on) fail(1, "invalid argument '%s'", name);
    size_t c = 0;
    while (c < CHARACTERS && strcmp(characters[c].name, name) != 0) c++;
    if (c < CHARACTERS) modes.c_cc[characters[c].at] = character(VALUE);
    else if (strcmp(name, "min") == 0) modes.c_cc[VMIN] = number(VALUE, 255);
    else if (strcmp(name, "time") == 0) modes.c_cc[VTIME] = number(VALUE, 255);
    else if (strcmp(name, "line") == 0) modes.c_line = number(VALUE, 255);
    else if (strcmp(name, "rows") == 0) resize(number(VALUE, 65535), -1);
    else if (strcmp(name, "cols") == 0 || strcmp(name, "columns") == 0) resize(-1, number(VALUE, 65535));
    else if (strcmp(name, "ispeed") == 0 || strcmp(name, "ospeed") == 0) {
      const char *text = VALUE;
      if (!speed_of(text, &speed)) fail(1, "invalid %s '%s'", name, text);
      if (*name == 'i') cfsetispeed(&modes, speed); else cfsetospeed(&modes, speed);
    } else if (strcmp(name, "size") == 0) {
      struct winsize size;
      if (ioctl(0, TIOCGWINSZ, &size) != 0) fail(0, "%s: %s", device, strerror(errno));
      printf("%d %d\n", size.ws_row, size.ws_col);
    } else if (strcmp(name, "speed") == 0) printf("%ld\n", baud(cfgetospeed(&modes)));
    else if (speed_of(name, &speed)) { cfsetispeed(&modes, speed); cfsetospeed(&modes, speed); }
    else if (!restore(&modes, name)) fail(1, "invalid argument '%s'", name);
  }
  if (same(&modes, &before)) return 0;
  if (tcsetattr(0, TCSADRAIN, &modes) != 0 || tcgetattr(0, &before) != 0) fail(0, "%s: %s", device, strerror(errno));
  // The terminal takes what it can of them, and says nothing of the rest.
  if (!same(&modes, &before)) fail(0, "%s: unable to perform all requested operations", device);
  return 0;
}
