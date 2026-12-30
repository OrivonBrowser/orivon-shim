// An event counter (Linux's eventfd): writes add to it, a read takes it all, or one at a time in semaphore mode.

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { LOOK, type SharedReads, type TakesPosted } from '../../shared-reads.js'
import { Place } from '../placed.js'
import type { Call, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from './open-file.js'

export const EVENT_SEMAPHORE = 1
export const EVENT_NONBLOCK = 4
const MOST = 0xfffffffffffffffen
/** Up to here it surely takes one more number. */
const ROOMY = 1n << 62n

export class EventCounter extends KernelFile implements TakesPosted {
  readonly kind = 'event' as const
  readonly seeksNowhere = true
  readonly filetype = Filetype.UNKNOWN
  readonly tellsAll = true
  readonly #semaphore: boolean
  #value: bigint
  #inputEdge = 0
  #outputEdge = 0
  readonly #place = new Place(() => ({ look: LOOK.COUNTER, room: this.#value < ROOMY ? 8 : 0 }), this)

  constructor (initial: bigint, flags: number) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, (flags & EVENT_NONBLOCK) !== 0 ? NONBLOCK : 0)
    this.#semaphore = (flags & EVENT_SEMAPHORE) !== 0
    this.#value = initial > MOST ? MOST : initial
  }

  placeIn (reads: SharedReads): number | undefined { return this.#place.in(reads) }

  takePosted (data: Uint8Array): void {
    // What two threads post at once may be past the most by a little, which only one that reads nothing finds out.
    const sum = this.#value + new DataView(data.buffer, data.byteOffset, 8).getBigUint64(0, true)
    this.#value = sum > MOST ? MOST : sum
    this.#inputEdge++
    this.changed()
  }

  override changed (): void {
    this.#place.tell()
    super.changed()
  }

  override release (): void { this.#place.close() }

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
