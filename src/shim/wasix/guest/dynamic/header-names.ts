// The functions the sysroot's headers send to names of their own, which translate the program's numbers to the host's
// (`__orivon_open` for `open`). Who asks by name, `dlsym` from ctypes or a plugin, is given what the headers name, not
// the plain symbol kept for code built from other headers.

const NAMED = [
  'accept4', 'aio_fsync', 'dup3', 'epoll_create1', 'epoll_ctl', 'epoll_pwait', 'epoll_pwait2', 'epoll_wait', 'eventfd', 'fcntl',
  'inotify_init1', 'mkostemp', 'mkostemps', 'mq_getattr', 'mq_open', 'mq_setattr', 'open', 'openat', 'pipe2',
  'poll', 'posix_openpt', 'posix_spawn_file_actions_addopen', 'ppoll', 'pselect', 'readdir', 'sem_open', 'select', 'shm_open', 'shutdown',
  'signalfd', 'socket', 'socketpair', 'timerfd_create'
] as const

/** The headers define the `64` ones as the others, whose offsets are 64 bits here already. */
const ALSO_64 = ['fcntl', 'mkostemp', 'mkostemps', 'open', 'openat', 'readdir'] as const

export const HEADER_NAMES: ReadonlyMap<string, string> = new Map<string, string>([
  ...NAMED.map((name): [string, string] => [name, `__orivon_${name}`]),
  ...ALSO_64.map((name): [string, string] => [`${name}64`, `__orivon_${name}`]),
  ['syscall', '__orivon_syscall_fn']
])
