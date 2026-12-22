// An open file that has bytes at positions: what `lseek`, `pread` and `ftruncate` mean something on. Every copy of a
// descriptor, in this process or a child, shares the one position, and reads and writes on it are done in turn.

import { Fdflags } from '../../../wasi/preview1/flags.js'
import type { Call, OpenFile, Readiness } from '../types.js'
import { fail } from './errno.js'
import type { FullFilestat } from './filestat.js'

export const Right = { FD_READ: 2n, FD_SEEK: 4n, FD_TELL: 32n, FD_WRITE: 64n } as const

/** The most one read takes: a program's buffer may be larger than what one orivon.fs answer should carry. */
export const MAX_READ = 1 << 23

const ALWAYS_READY: Readiness = { readable: true, writable: true, hangup: false, error: 0, available: 0, inputEdge: 0, outputEdge: 0 }

export abstract class Positioned implements OpenFile {
  abstract readonly kind: OpenFile['kind']
  abstract readonly filetype: number
  flags: number
  readonly rights: { readonly base: bigint, readonly inheriting: bigint }
  protected position = 0
  #turn: Promise<unknown> = Promise.resolve()

  constructor (flags: number, rightsBase: bigint) {
    this.flags = flags
    this.rights = { base: rightsBase, inheriting: 0n }
  }

  get readable (): boolean { return (this.rights.base & Right.FD_READ) !== 0n }
  get writable (): boolean { return (this.rights.base & Right.FD_WRITE) !== 0n }

  readiness (): Readiness { return ALWAYS_READY }
  onChange (): () => void { return () => {} }

  /** Runs `task` after the reads, writes and seeks already asked of this open file. */
  async #inTurn<T> (task: () => Promise<T>): Promise<T> {
    const result = this.#turn.then(task, task)
    this.#turn = result.catch(() => {})
    return await result
  }

  protected abstract fetch (offset: number, max: number): Promise<Uint8Array>
  /** Writes at `offset`, or at the end when `append`, and answers the offset just after what was written. */
  protected abstract store (offset: number, data: Uint8Array, append: boolean): Promise<{ readonly written: number, readonly end: number }>
  abstract size (): Promise<number>
  abstract setSize (length: number): Promise<void>
  abstract sync (): Promise<void>
  abstract stat (call?: Call): Promise<FullFilestat>
  abstract release (): void | Promise<void>

  async read (_call: Call | undefined, max: number): Promise<Uint8Array> {
    return await this.#inTurn(async () => {
      const data = await this.readAt(this.position, max)
      this.position += data.length
      return data
    })
  }

  async readAt (offset: number, max: number): Promise<Uint8Array> {
    if (!this.readable) fail('EBADF')
    return max === 0 ? new Uint8Array() : await this.fetch(offset, Math.min(max, MAX_READ))
  }

  async write (_call: Call | undefined, data: Uint8Array): Promise<number> {
    return await this.#inTurn(async () => {
      if (!this.writable) fail('EBADF')
      if (data.length === 0) return 0
      const { written, end } = await this.store(this.position, data, (this.flags & Fdflags.APPEND) !== 0)
      this.position = end
      return written
    })
  }

  /** `pwrite`: the position stays. As Linux, an appending file appends whatever the offset. */
  async writeAt (offset: number, data: Uint8Array): Promise<number> {
    if (!this.writable) fail('EBADF')
    if (data.length === 0) return 0
    return (await this.store(offset, data, (this.flags & Fdflags.APPEND) !== 0)).written
  }

  tell (): number { return this.position }

  /** `whence` as preview1 numbers it: set, current, end. */
  async seek (offset: bigint, whence: number): Promise<number> {
    return await this.#inTurn(async () => {
      if (whence < 0 || whence > 2) fail('EINVAL')
      const from = whence === 0 ? 0 : whence === 1 ? this.position : await this.size()
      const next = BigInt(from) + offset
      if (next < 0n || next > BigInt(Number.MAX_SAFE_INTEGER)) fail('EINVAL')
      this.position = Number(next)
      return this.position
    })
  }
}
