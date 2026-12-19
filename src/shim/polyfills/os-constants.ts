// `os.constants` and `os.devNull`: the values Node 24 answers on Linux x64, written out as data (read from that
// Node once, never from the page's own system), since this package answers as a Linux x64 Node on every host
// (node-identity.ts). Built the way Node builds them: every object has a null prototype, every number is a
// read-only property, and the four groups can still be replaced on the table (they are plain properties there),
// so code that patches `os.constants.signals` behaves as it does on Node.

export const OS_CONSTANTS = {
  UV_UDP_REUSEADDR: 4,
  dlopen: {
    RTLD_LAZY: 1,
    RTLD_NOW: 2,
    RTLD_GLOBAL: 256,
    RTLD_LOCAL: 0,
    RTLD_DEEPBIND: 8
  },
  errno: {
    E2BIG: 7,
    EACCES: 13,
    EADDRINUSE: 98,
    EADDRNOTAVAIL: 99,
    EAFNOSUPPORT: 97,
    EAGAIN: 11,
    EALREADY: 114,
    EBADF: 9,
    EBADMSG: 74,
    EBUSY: 16,
    ECANCELED: 125,
    ECHILD: 10,
    ECONNABORTED: 103,
    ECONNREFUSED: 111,
    ECONNRESET: 104,
    EDEADLK: 35,
    EDESTADDRREQ: 89,
    EDOM: 33,
    EDQUOT: 122,
    EEXIST: 17,
    EFAULT: 14,
    EFBIG: 27,
    EHOSTUNREACH: 113,
    EIDRM: 43,
    EILSEQ: 84,
    EINPROGRESS: 115,
    EINTR: 4,
    EINVAL: 22,
    EIO: 5,
    EISCONN: 106,
    EISDIR: 21,
    ELOOP: 40,
    EMFILE: 24,
    EMLINK: 31,
    EMSGSIZE: 90,
    EMULTIHOP: 72,
    ENAMETOOLONG: 36,
    ENETDOWN: 100,
    ENETRESET: 102,
    ENETUNREACH: 101,
    ENFILE: 23,
    ENOBUFS: 105,
    ENODATA: 61,
    ENODEV: 19,
    ENOENT: 2,
    ENOEXEC: 8,
    ENOLCK: 37,
    ENOLINK: 67,
    ENOMEM: 12,
    ENOMSG: 42,
    ENOPROTOOPT: 92,
    ENOSPC: 28,
    ENOSR: 63,
    ENOSTR: 60,
    ENOSYS: 38,
    ENOTCONN: 107,
    ENOTDIR: 20,
    ENOTEMPTY: 39,
    ENOTSOCK: 88,
    ENOTSUP: 95,
    ENOTTY: 25,
    ENXIO: 6,
    EOPNOTSUPP: 95,
    EOVERFLOW: 75,
    EPERM: 1,
    EPIPE: 32,
    EPROTO: 71,
    EPROTONOSUPPORT: 93,
    EPROTOTYPE: 91,
    ERANGE: 34,
    EROFS: 30,
    ESPIPE: 29,
    ESRCH: 3,
    ESTALE: 116,
    ETIME: 62,
    ETIMEDOUT: 110,
    ETXTBSY: 26,
    EWOULDBLOCK: 11,
    EXDEV: 18
  },
  signals: {
    SIGHUP: 1,
    SIGINT: 2,
    SIGQUIT: 3,
    SIGILL: 4,
    SIGTRAP: 5,
    SIGABRT: 6,
    SIGIOT: 6,
    SIGBUS: 7,
    SIGFPE: 8,
    SIGKILL: 9,
    SIGUSR1: 10,
    SIGSEGV: 11,
    SIGUSR2: 12,
    SIGPIPE: 13,
    SIGALRM: 14,
    SIGTERM: 15,
    SIGCHLD: 17,
    SIGSTKFLT: 16,
    SIGCONT: 18,
    SIGSTOP: 19,
    SIGTSTP: 20,
    SIGTTIN: 21,
    SIGTTOU: 22,
    SIGURG: 23,
    SIGXCPU: 24,
    SIGXFSZ: 25,
    SIGVTALRM: 26,
    SIGPROF: 27,
    SIGWINCH: 28,
    SIGIO: 29,
    SIGPOLL: 29,
    SIGPWR: 30,
    SIGSYS: 31
  },
  priority: {
    PRIORITY_LOW: 19,
    PRIORITY_BELOW_NORMAL: 10,
    PRIORITY_NORMAL: 0,
    PRIORITY_ABOVE_NORMAL: -7,
    PRIORITY_HIGH: -14,
    PRIORITY_HIGHEST: -20
  }
} as const

/**
 * Each name as Node's: a read-only, enumerable, permanent property. The descriptors go through
 * `Object.defineProperties`: these objects are tables an app reads, never a page global, and their names are the
 * table's own keys, which a call to `Object.defineProperty` with a literal name cannot spell.
 */
function readOnlyDescriptors (values: Record<string, number>): PropertyDescriptorMap {
  const descriptors: PropertyDescriptorMap = {}
  for (const [name, value] of Object.entries(values)) {
    descriptors[name] = { value, writable: false, enumerable: true, configurable: false }
  }
  return descriptors
}

/** A group of numbers as Node's: null prototype, every property read-only. */
function readOnlyGroup<T extends Record<string, number>> (values: T): Readonly<T> {
  return Object.defineProperties(Object.create(null) as T, readOnlyDescriptors(values))
}

export interface OsConstants {
  readonly UV_UDP_REUSEADDR: 4
  dlopen: Readonly<typeof OS_CONSTANTS.dlopen>
  errno: Readonly<typeof OS_CONSTANTS.errno>
  signals: Readonly<typeof OS_CONSTANTS.signals>
  priority: Readonly<typeof OS_CONSTANTS.priority>
}

function buildConstants (): OsConstants {
  const table = Object.create(null) as OsConstants
  Object.defineProperties(table, readOnlyDescriptors({ UV_UDP_REUSEADDR: OS_CONSTANTS.UV_UDP_REUSEADDR }))
  table.dlopen = readOnlyGroup(OS_CONSTANTS.dlopen)
  table.errno = readOnlyGroup(OS_CONSTANTS.errno)
  table.signals = readOnlyGroup(OS_CONSTANTS.signals)
  table.priority = readOnlyGroup(OS_CONSTANTS.priority)
  return table
}

export const constants: OsConstants = buildConstants()

/** The null device's path: a plain string on Linux, whatever the host. */
export const devNull = '/dev/null'
