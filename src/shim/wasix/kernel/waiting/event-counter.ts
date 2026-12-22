// An event counter (Linux's eventfd): writes add to it, a read takes it all, or one at a time in semaphore mode.

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { Call, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from './open-file.js'

export const EVENT_SEMAPHORE = 1
export const EVENT_NONBLOCK = 4
const MOST = 0xfffffffffffffffen

export class EventCounter extends KernelFile {
  readonly kind = 'event' as const
  readonly filetype = Filetype.UNKNOWN
  readonly #semaphore: boolean
  #value: bigint
  #inputEdge = 0
  #outputEdge = 0

  constructor (initial: bigint, flags: number) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, (flags & EVENT_NONBLOCK) !== 0 ? NONBLOCK : 0)
    this.#semaphore = (flags & EVENT_SEMAPHORE) !== 0
    this.#value = initial > MOST ? MOST : initial
  }

  readiness (): Readiness {
    return {
      ...IDLE,
      readable: this.#value > 0n,
      writable: this.#value < MOST,
      available: this.#value > 0n ? 8 : 0,
      inputEdge: this.#inputEdge,
      outputEdge: this.#outputEdge
    }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max < 8) throw fail(E.INVAL)
    return await call.wait([this], () => {
      if (this.#value === 0n) {
        if (this.nonBlocking) throw fail(E.AGAIN)
        return undefined
      }
      const taken = this.#semaphore ? 1n : this.#value
      this.#value -= taken
      this.#outputEdge++
      const bytes = new Uint8Array(8)
      new DataView(bytes.buffer).setBigUint64(0, taken, true)
      this.changed()
      return bytes
    }) as Uint8Array
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    if (data.length < 8) throw fail(E.INVAL)
    const added = new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0, true)
    if (added > MOST) throw fail(E.INVAL)
    await call.wait([this], () => {
      if (this.#value + added > MOST) {
        if (this.nonBlocking) throw fail(E.AGAIN)
        return undefined
      }
      this.#value += added
      this.#inputEdge++
      this.changed()
      return true
    })
    return 8
  }
}
