// When what was read from the site's store may be answered from memory again. A program sees what another writer (the
// page, another program of the site) wrote by hearing from it first: a message on stdin or a socket, a file that appears,
// a signal, a child that ended. So what was read is good only until something from outside reaches the family, or until it
// is a moment old, for a program that goes by the clock alone. The kernel's own writes are counted on the file instead
// (nodes.ts).

import type { Call, Kernel } from '../types.js'

export const MAX_AGE_MS = 20

export interface Stamp {
  readonly heard: number
  readonly changes: number
  readonly at: number
}

export class Freshness {
  #heard = 0

  /** Something from outside what a file already holds reached a program. */
  heard (): void { this.#heard++ }

  stamp (changes: number): Stamp {
    return { heard: this.#heard, changes, at: performance.now() }
  }

  holds (stamp: Stamp, changes: number): boolean {
    return stamp.heard === this.#heard && stamp.changes === changes && performance.now() - stamp.at < MAX_AGE_MS
  }
}

const kernels = new WeakMap<Kernel, Freshness>()

export function freshnessOf (kernel: Kernel): Freshness {
  let freshness = kernels.get(kernel)
  if (freshness === undefined) {
    freshness = new Freshness()
    kernels.set(kernel, freshness)
  }
  return freshness
}

/**
 * Calls that bring a program nothing from outside: they ask what the kernel holds, or move a file's own bytes, which the
 * file tells of itself (file.ts).
 */
const QUIET: ReadonlySet<string> = new Set([
  'fd_seek', 'fd_tell', 'fd_fdstat_get', 'fd_filestat_get', 'fd_write', 'fd_pwrite', 'fd_close'
])

/** Called as each call is answered. A read of a regular file is quiet; one of a pipe, a socket or the terminal is not. */
export function answered (call: Call, name: string, args: readonly unknown[], errno: number): void {
  // Opening a file told the others itself (open.ts), before this one took its stamp; a failure to open is news too.
  if (QUIET.has(name) || (errno === 0 && (name === 'path_open' || name === 'path_open2'))) return
  if ((name === 'fd_read' || name === 'fd_pread') && call.process.fds.get(args[0] as number)?.file.kind === 'file') return
  freshnessOf(call.kernel).heard()
}
