// The most one family of programs may hold, so that a program can never make the kernel grow without bound.
// Provisional: what real programs use, measured, would settle each number.

import type { Tab } from '../tab-share.js'

export const LIMITS = {
  /** Processes alive at once, the dead a parent has not collected included, where the site was granted no more. */
  processes: 64,
  /** Threads alive at once, across every process, likewise. */
  threads: 512,
  /**
   * Shared memory a family may hold where the site was granted no more: anonymous mappings and segments whole, a mapped
   * file by the bytes it holds (arena/layout.ts has addresses for 1 GiB at most).
   */
  sharedMemoryBytes: 1 << 28,
  /** Descriptors open in one process until it raises `RLIMIT_NOFILE`, and the most it may raise it to. */
  descriptors: 1024,
  descriptorsHard: 1 << 19,
  /** Named pipes the family holds, which no store keeps (vfs/fifo.ts). */
  fifos: 4096,
  /** Paths, and folders, whose look is remembered at once (vfs/seen.ts). */
  seenPaths: 8192,
  /** Guest Workers kept waiting for the next thread, once one has left them. */
  idleWorkers: 8,
  /** The same for a while after that many threads ran at once: a program that had them mostly has them again. */
  idleWorkersAfterMany: 64,
  /** The most made before a thread asks for one, for a program that has many threads (workers.ts). */
  workersAhead: 4,
  /** The most bytes one read or one write moves; a program that asks for more is answered short. */
  transferBytes: 1 << 24,
  /** The most buffers one read or write may name (IOV_MAX). */
  iovecs: 1024,
  /** Byte ranges locked on one file (kernel/locks.ts). */
  lockRanges: 4096,
  /** A path, as Linux's PATH_MAX. */
  pathBytes: 4096,
  /** A program's arguments and environment together, as Linux's ARG_MAX. */
  argumentBytes: 1 << 21,
  /** One of them with its ending zero, as Linux's MAX_ARG_STRLEN. */
  argumentStringBytes: 1 << 17,
  /** A program or a library. */
  programBytes: 1 << 29,
  /** The folders of one PATH or library path that are searched. */
  searchFolders: 1024,
  /** The modules kept compiled, by the bytes they were compiled from. */
  keptModuleBytes: 1 << 28,
  /** The most the site is handed of a program's output at a time. */
  siteWriteBytes: 1 << 16,
  /** Bytes the pipes and sockets of a family hold between them; past it a write waits as for its own full buffer. */
  familyBufferBytes: 1 << 26,
  /** What each of them may hold whatever the others hold, as Linux's PIPE_BUF, so that no peer can stop them all. */
  ownBufferBytes: 4096,
  /** Pseudo terminals a family holds open at once. */
  pseudoTerminals: 256,
  /** The most one write copies out of a program at a time. */
  writePieceBytes: 1 << 16,
  /** Shared mappings of one process, as Linux's `max_map_count`. */
  mappings: 65530,
  /** inotify instances of one family, as Linux's `max_user_instances`. */
  inotifyInstances: 128,
  /** Paths one family watches, as Linux's `max_user_watches` on a computer of 16 GB: a watcher of a project's folder has one for each file in it. */
  watches: 1 << 17,
  /** System V semaphore sets, and the semaphores in them together. */
  semaphoreSets: 4096,
  semaphores: 1 << 17,
  /** System V message queues; each holds Linux's default of 16 KiB unless lowered. */
  messageQueues: 1024,
  /** POSIX message queues, as Linux's `queues_max`. */
  posixQueues: 256,
  namedSemaphores: 4096,
  /** Questions the name server at 127.0.0.53 has out at once; past it the answer is SERVFAIL. */
  dnsQueries: 64
} as const

/** What one family may hold of what a site declares in its manifest (`capabilities.resources`). */
export interface Resources {
  readonly programs: number
  readonly threads: number
  readonly sharedMemoryBytes: number
  /** The browser knows the manifest member, so a developer can be told to declare more. */
  readonly declarable?: boolean
  /** Where this start counts what it holds of what its page's renderer can (../tab-share.ts); unsaid, nothing is counted. */
  readonly tab?: Tab | undefined
}

/** Where the start says nothing (a host that is not a page): the arena may then fill its whole address range. */
export const UNDECLARED: Resources = { programs: LIMITS.processes, threads: LIMITS.threads, sharedMemoryBytes: 1 << 30 }

/** How long a thread of an ended program has to leave its Worker before the Worker is terminated. */
export const LEAVE_MS = 250
/**
 * How long a Worker may go on after `terminate()` on a program that only computes: Chromium takes two seconds. Nothing
 * reports the end, so what such a thread could still write to is held this long.
 */
export const TERMINATE_MS = 2500
/** How often a thread waiting in a futex is woken again until it has taken a flag. */
export const REWAKE_MS = 5
/** How long a signal that ends a program by default may stay untaken before the kernel ends the program itself. */
export const SIGNAL_GRACE_MS = 3000

/** How long after it was told to a process counts as stopped, where no parent has read of it before. */
export const STOP_TAKES_MS = 20

/** Names whose removal is remembered, so that a file made there again has a new inode number. */
export const MAX_RETIRED_NAMES = 65536

/**
 * How long the word that a child went on outlives the child, in milliseconds. A parent that sends SIGCONT and waits for the
 * child to go on asks before the child has had a turn on Linux, and here the child's end may be known first.
 */
export const CONTINUE_OUTLIVES_MS = 50
