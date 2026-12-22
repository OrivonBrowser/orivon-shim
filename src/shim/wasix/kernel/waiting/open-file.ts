// What the open files that live in the kernel have in common: a change to tell, fdflags, rights and a stat.

import type { Filestat } from '../../../wasi/memory.js'
import { msToNs } from '../../../wasi/time.js'
import { Changes } from '../changes.js'
import type { Call, OpenFile, Readiness } from '../types.js'

/** preview1's rights, the ones these files report. */
export const RIGHT = {
  FD_DATASYNC: 1n << 0n,
  FD_READ: 1n << 1n,
  FDSTAT_SET_FLAGS: 1n << 3n,
  FD_SYNC: 1n << 4n,
  FD_WRITE: 1n << 6n,
  FILESTAT_GET: 1n << 21n,
  POLL: 1n << 27n,
  SOCK_SHUTDOWN: 1n << 28n,
  SOCK_RECV: 1n << 33n,
  SOCK_SEND: 1n << 34n,
  SOCK_ADDR_LOCAL: 1n << 35n,
  SOCK_ADDR_REMOTE: 1n << 36n,
  SOCK_RECV_FROM: 1n << 37n,
  SOCK_SEND_TO: 1n << 38n
} as const

export const NONBLOCK = 4

/** Readiness with nothing in it, for a file to say only what differs. */
export const IDLE: Readiness = { readable: false, writable: false, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }

let inodes = 0n

export abstract class KernelFile extends Changes implements OpenFile {
  abstract readonly kind: OpenFile['kind']
  abstract readonly filetype: number
  flags: number
  readonly rights: { readonly base: bigint, readonly inheriting: bigint }
  readonly #ino = ++inodes
  readonly #made = msToNs(Date.now())

  constructor (rights: bigint, flags = 0) {
    super()
    this.rights = { base: rights, inheriting: rights }
    this.flags = flags
  }

  get nonBlocking (): boolean {
    return (this.flags & NONBLOCK) !== 0
  }

  abstract readiness (): Readiness
  abstract read (call: Call, max: number): Promise<Uint8Array>
  abstract write (call: Call, data: Uint8Array): Promise<number>

  async stat (): Promise<Filestat> {
    return { ino: this.#ino, filetype: this.filetype, size: 0n, mtimNs: this.#made }
  }

  release (): void {}
}
