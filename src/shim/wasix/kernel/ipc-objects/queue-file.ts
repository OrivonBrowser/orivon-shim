// The open file a message queue descriptor is: ready to read while a message waits and to write while there is room, so
// `poll` and `epoll` take it as they take a pipe. Reading it says the queue's state, as on Linux.

import { Filetype, type Filestat } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { Call, Process, Readiness } from '../types.js'
import { IDLE, KernelFile, RIGHT } from '../waiting/open-file.js'
import { STATUS_SIZE, statusOf, type PosixQueue } from './posix-queues.js'

export class QueueFile extends KernelFile {
  readonly kind = 'event' as const
  readonly filetype = Filetype.REGULAR_FILE
  /** Processes that asked to be told through this file: closing it takes that back. */
  readonly notified = new Set<Process>()
  #position = 0

  constructor (readonly queue: PosixQueue, readonly reads: boolean, readonly writes: boolean, flags: number) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.FDSTAT_SET_FLAGS | RIGHT.FILESTAT_GET | RIGHT.POLL, flags)
  }

  override onChange (listener: () => void): () => void {
    const own = super.onChange(listener)
    const queue = this.queue.onChange(listener)
    return () => { own(); queue() }
  }

  readiness (): Readiness {
    const { messages, maxmsg, bytes } = this.queue
    return { ...IDLE, readable: messages.length > 0, writable: messages.length < maxmsg, available: bytes }
  }

  async read (_call: Call, max: number): Promise<Uint8Array> {
    const data = statusOf(this.queue).slice(this.#position, this.#position + max)
    this.#position += data.length
    return data
  }

  async write (): Promise<number> {
    throw fail(E.INVAL)
  }

  override async stat (): Promise<Filestat> {
    return { ...await super.stat(), size: STATUS_SIZE }
  }

  override release (): void {
    for (const process of this.notified) this.queue.forget(process)
  }
}
