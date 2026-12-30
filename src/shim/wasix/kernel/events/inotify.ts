// One inotify instance: its watches by number and the queue a read takes `struct inotify_event` from
// (wd, mask, cookie and len at 0, 4, 8 and 12 of 16 bytes, then the name padded with NULs to a multiple of 16).

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { Call, Readiness } from '../types.js'
import { IDLE, KernelFile, NONBLOCK, RIGHT } from '../waiting/open-file.js'
import { IN } from './masks.js'
import { bytesOfText } from '../../../fs/name-bytes.js'

const HEADER = 16
/** Linux's `max_queued_events`. */
const FIONREAD = 0x541b

export const MOST_QUEUED = 16384

export interface Watch {
  readonly owner: Inotify
  readonly wd: number
  mask: number
  /** Where what it watches is, or was last. */
  path: () => string
  /** Takes the watch off whatever it watches. */
  detach: () => void
}

interface Queued {
  readonly wd: number
  readonly mask: number
  readonly cookie: number
  readonly name: Uint8Array
}


const sizeOf = (event: Queued): number => HEADER + (event.name.length === 0 ? 0 : Math.ceil((event.name.length + 1) / HEADER) * HEADER)

const same = (one: Queued, other: Queued): boolean => one.wd === other.wd && one.mask === other.mask && one.cookie === other.cookie &&
  one.name.length === other.name.length && one.name.every((byte, index) => byte === other.name[index])

export class Inotify extends KernelFile {
  readonly kind = 'event' as const
  readonly seeksNowhere = true
  readonly filetype = Filetype.UNKNOWN
  readonly watches = new Map<number, Watch>()
  #queue: Queued[] = []
  #bytes = 0
  #edge = 0
  #lastWd = 0

  constructor (nonBlocking: boolean) {
    super(RIGHT.FD_READ | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS, nonBlocking ? NONBLOCK : 0)
  }

  nextWd (): number {
    return ++this.#lastWd
  }

  /** Puts an event at the end, unless it repeats the last one still unread, as Linux does. */
  queue (wd: number, mask: number, cookie: number, name: string): void {
    const event: Queued = { wd, mask: mask >>> 0, cookie, name: bytesOfText(name) }
    const last = this.#queue.at(-1)
    if (last !== undefined && same(last, event)) return
    if (this.#queue.length >= MOST_QUEUED) {
      if (last?.mask === IN.Q_OVERFLOW) return
      this.#push({ wd: -1, mask: IN.Q_OVERFLOW, cookie: 0, name: new Uint8Array() })
    } else {
      this.#push(event)
    }
    this.#edge++
    this.changed()
  }

  #push (event: Queued): void {
    this.#queue.push(event)
    this.#bytes += sizeOf(event)
  }

  /** Ends a watch: its IN_IGNORED is the last thing told of it. */
  drop (watch: Watch): void {
    if (!this.watches.delete(watch.wd)) return
    watch.detach()
    this.queue(watch.wd, IN.IGNORED, 0, '')
  }

  readiness (): Readiness {
    return { ...IDLE, readable: this.#queue.length > 0, available: this.#bytes, inputEdge: this.#edge }
  }

  /** `FIONREAD`: the bytes the waiting events take. */
  ioctl (call: Call, request: number, argument: number): number | undefined {
    if (request !== FIONREAD) return undefined
    call.memory.u32(argument, this.#bytes)
    return 0
  }

  /** As many whole events as `max` holds; EINVAL when it holds not even the next one. */
  async read (call: Call, max: number): Promise<Uint8Array> {
    // Taken inside the check, so that of two that wait for one event the second goes on waiting.
    return await call.wait([this], () => {
      if (this.#queue.length > 0) return this.#take(max)
      if (this.nonBlocking) throw fail(E.AGAIN)
      return undefined
    }) as Uint8Array
  }

  #take (max: number): Uint8Array {
    let size = 0
    let count = 0
    for (const event of this.#queue) {
      if (size + sizeOf(event) > max) break
      size += sizeOf(event)
      count++
    }
    if (count === 0) throw fail(E.INVAL)
    const bytes = new Uint8Array(size)
    const view = new DataView(bytes.buffer)
    let at = 0
    for (const event of this.#queue.splice(0, count)) {
      const length = sizeOf(event)
      view.setInt32(at, event.wd, true)
      view.setUint32(at + 4, event.mask, true)
      view.setUint32(at + 8, event.cookie, true)
      view.setUint32(at + 12, length - HEADER, true)
      bytes.set(event.name, at + HEADER)
      at += length
    }
    this.#bytes -= size
    this.changed()
    return bytes
  }

  async write (): Promise<number> {
    throw fail(E.BADF)
  }

  override release (): void {
    for (const watch of [...this.watches.values()]) watch.detach()
    this.watches.clear()
    this.#queue = []
  }
}
