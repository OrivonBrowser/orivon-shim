// A pidfd: an open file that stands for a process, readable once it has ended.

import type { Filestat } from '../../../wasi/memory.js'
import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { Call, OpenFile, Process, Readiness } from '../types.js'

export class PidfdFile implements OpenFile {
  readonly kind = 'event' as const
  readonly filetype = Filetype.UNKNOWN
  readonly rights = { base: 0x8200000n, inheriting: 0n }
  flags = 0
  readonly process: Process

  constructor (process: Process) {
    this.process = process
  }

  onChange (listener: () => void): () => void {
    return this.process.onChange(listener)
  }

  readiness (): Readiness {
    const ended = this.process.status !== undefined
    return { readable: ended, writable: false, hangup: false, error: 0, available: 0, inputEdge: ended ? 1 : 0, outputEdge: 0 }
  }

  async read (_call: Call, _max: number): Promise<Uint8Array> {
    throw fail(E.INVAL)
  }

  async write (_call: Call, _data: Uint8Array): Promise<number> {
    throw fail(E.INVAL)
  }

  async stat (): Promise<Filestat> {
    return { ino: 0n, filetype: this.filetype, size: 0n, mtimNs: 0n }
  }

  release (): void {}
}
