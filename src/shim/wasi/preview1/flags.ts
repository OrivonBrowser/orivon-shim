// Bit and enum values from wasi_snapshot_preview1.witx that more than one
// function family reads.

/** A right is bit `n` of preview1's `rights` flags; the argument is its bit number. */
function rights (...bits: number[]): bigint {
  return bits.reduce((set, bit) => set | (1n << BigInt(bit)), 0n)
}

export const Rights = {
  FD_DATASYNC: rights(0),
  FD_READ: rights(1),
  FD_SEEK: rights(2),
  FD_FDSTAT_SET_FLAGS: rights(3),
  FD_SYNC: rights(4),
  FD_TELL: rights(5),
  FD_WRITE: rights(6),
  FD_ADVISE: rights(7),
  FD_ALLOCATE: rights(8),
  PATH_CREATE_DIRECTORY: rights(9),
  PATH_CREATE_FILE: rights(10),
  PATH_LINK_SOURCE: rights(11),
  PATH_LINK_TARGET: rights(12),
  PATH_OPEN: rights(13),
  FD_READDIR: rights(14),
  PATH_READLINK: rights(15),
  PATH_RENAME_SOURCE: rights(16),
  PATH_RENAME_TARGET: rights(17),
  PATH_FILESTAT_GET: rights(18),
  PATH_FILESTAT_SET_SIZE: rights(19),
  PATH_FILESTAT_SET_TIMES: rights(20),
  FD_FILESTAT_GET: rights(21),
  FD_FILESTAT_SET_SIZE: rights(22),
  FD_FILESTAT_SET_TIMES: rights(23),
  PATH_SYMLINK: rights(24),
  PATH_REMOVE_DIRECTORY: rights(25),
  PATH_UNLINK_FILE: rights(26),
  POLL_FD_READWRITE: rights(27)
} as const

// What each kind of descriptor reports it can do: the sets the standard
// runtimes report, links and file times included, since a right says which
// calls apply to a descriptor, not that each will succeed. Enforced only once a
// program narrows them (rights.ts): the broker is the boundary.
const FILE_COMMON = rights(0, 2, 3, 4, 5, 7, 21, 23, 27)
const FILE_READ = rights(1)
const FILE_WRITE = rights(6, 8, 22)
export const DIRECTORY_RIGHTS = rights(9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26)
export const DIRECTORY_INHERITING = DIRECTORY_RIGHTS | FILE_COMMON | FILE_READ | FILE_WRITE
/** No seek or tell, which is how wasi-libc's isatty() recognises a character device. */
export const STDIO_RIGHTS = rights(0, 1, 3, 4, 6, 21, 27)

export function fileRights (readable: boolean, writable: boolean): bigint {
  return FILE_COMMON | (readable ? FILE_READ : 0n) | (writable ? FILE_WRITE : 0n)
}

export const Oflags = { CREAT: 1, DIRECTORY: 2, EXCL: 4, TRUNC: 8 } as const

export const Fdflags = { APPEND: 1, DSYNC: 2, NONBLOCK: 4, RSYNC: 8, SYNC: 16 } as const

/** The synchronous modes: honoured by a `sync` after each write. */
export const SYNC_FDFLAGS = Fdflags.DSYNC | Fdflags.RSYNC | Fdflags.SYNC

export const Fstflags = { ATIM: 1, ATIM_NOW: 2, MTIM: 4, MTIM_NOW: 8 } as const

export const SYMLINK_FOLLOW = 1

/** The flag of an fd_read event at the end of standard input. */
export const EVENT_HANGUP = 1

export const Whence = { SET: 0, CUR: 1, END: 2 } as const

export const Clock = { REALTIME: 0, MONOTONIC: 1, PROCESS_CPUTIME: 2, THREAD_CPUTIME: 3 } as const

export const EventType = { CLOCK: 0, FD_READ: 1, FD_WRITE: 2 } as const

export const SUBSCRIPTION_CLOCK_ABSTIME = 1
