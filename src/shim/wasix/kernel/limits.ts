// The most one family of programs may hold, so that a program can never make the kernel grow without bound.
// Provisional: what real programs use, measured, would settle each number.

export const LIMITS = {
  /** Processes alive at once, the dead a parent has not collected included. */
  processes: 64,
  /** Threads alive at once, across every process. */
  threads: 512,
  /** Descriptors open in one process. */
  descriptors: 1024,
  /** Real file handles held at once; the browser gives a site 64, the page's own included (vfs/handles.ts). */
  fileHandles: 40,
  /** Guest Workers kept waiting for the next thread. */
  idleWorkers: 8,
  /** The most bytes one read or one write moves; a program that asks for more is answered short. */
  transferBytes: 1 << 24,
  /** The most buffers one read or write may name (IOV_MAX). */
  iovecs: 1024,
  /** Bytes the pipes and sockets of a family hold between them; past it a write waits as for its own full buffer. */
  familyBufferBytes: 1 << 26,
  /** The most one write copies out of a program at a time. */
  writePieceBytes: 1 << 16
} as const

/** How long a thread of an ended program has to leave its Worker before the Worker is terminated. */
export const LEAVE_MS = 250
/** How often a thread waiting in a futex is woken again until it has taken a flag. */
export const REWAKE_MS = 5
