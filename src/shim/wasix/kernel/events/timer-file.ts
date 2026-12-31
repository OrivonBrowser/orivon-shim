// A timerfd: an open file that becomes readable each time its timer expires, and whose read is how often it has since
// the last one. It counts on `performance.now()`'s clock, or, set to a time of day, on the wall clock, which may be set meanwhile.

import { Filetype } from '../../../wasi/memory.js'
import { WALL_LOOK_MS } from '../clock.js'
import { E, fail } from '../errno.js'
import type { Call, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from '../waiting/open-file.js'

/** A JavaScript timer's longest wait. */
const LONGEST_TIMER = 0x7fffffff

export interface Setting {
  /** Milliseconds until it next fires; undefined when disarmed. */
  readonly left: number | undefined
  /** Milliseconds between expiries, 0 for once. */
  readonly interval: number
}

const steady = (): number => performance.now()

export class TimerFile extends KernelFile {
  readonly kind = 'event' as const
  readonly seeksNowhere = true
  readonly filetype = Filetype.UNKNOWN
  #next: number | undefined
  /** What `#next` is a time of. */
  #now = steady
  #interval = 0
  #expired = 0
  #edge = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor (readonly clock: number, nonBlocking: boolean) {
    super(RIGHT.FD_READ | RIGHT.FD_WRITE | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, nonBlocking ? NONBLOCK : 0)
  }

  /** Counts the expiries the clock has passed, however late the engine's timer is. */
  #catchUp (): void {
    if (this.#next === undefined) return
    const now = this.#now()
    if (now < this.#next) return
    // The first expiry to wait is new input, whoever counts it: an edge-triggered watcher goes by this.
    if (this.#expired === 0) this.#edge++
    if (this.#interval === 0) {
      this.#next = undefined
      this.#expired++
      return
    }
    const passed = Math.floor((now - this.#next) / this.#interval) + 1
    this.#expired += passed
    this.#next += passed * this.#interval
  }

  setting (): Setting {
    this.#catchUp()
    return { left: this.#next === undefined ? undefined : this.#next - this.#now(), interval: this.#interval }
  }

  /** `next` is a time of the clock `now` reads. */
  set (next: number | undefined, interval: number, now = steady): void {
    clearTimeout(this.#timer)
    this.#next = next
    this.#now = now
    // Kept while disarmed: timerfd_gettime reports it, as Linux does.
    this.#interval = interval
    this.#expired = 0
    this.#arm()
    this.changed()
  }

  /** As Linux: once an expiry waits to be read, nothing more wakes a waiter until it is. */
  #arm (): void {
    clearTimeout(this.#timer)
    if (this.#next === undefined || this.#expired > 0) return
    this.#timer = setTimeout(() => {
      this.#catchUp()
      // Told even where `readiness` or `timerfd_gettime` counted it first: those tell nobody.
      if (this.#expired > 0) this.changed()
      this.#arm()
    }, Math.min(Math.max(0, Math.ceil(this.#next - this.#now())), this.#now === steady ? LONGEST_TIMER : WALL_LOOK_MS))
  }

  readiness (): Readiness {
    this.#catchUp()
    const readable = this.#expired > 0
    return { ...IDLE, readable, available: readable ? 8 : 0, inputEdge: this.#edge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (max < 8) throw fail(E.INVAL)
    return await call.wait([this], () => {
      this.#catchUp()
      if (this.#expired === 0) {
        if (this.nonBlocking) throw fail(E.AGAIN)
        return undefined
      }
      const bytes = new Uint8Array(8)
      new DataView(bytes.buffer).setBigUint64(0, BigInt(this.#expired), true)
      this.#expired = 0
      this.#arm()
      return bytes
    }) as Uint8Array
  }

  async write (): Promise<number> {
    throw fail(E.INVAL)
  }

  override release (): void {
    clearTimeout(this.#timer)
    this.#next = undefined
  }
}
