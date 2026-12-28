// One direction of a pipe or of a joined socket: a bounded queue of bytes, or of messages, between a writing side and a
// reading side, each of which can be shut. Both directions of a socket pair are two of these.

import { Budget } from '../budget.js'
import { ByteQueue } from '../bytes.js'
import { Changes } from '../changes.js'
import { E, fail } from '../errno.js'
import { Gone } from '../call.js'
import type { Caller } from '../types.js'

/** What a pipe holds, and the largest write it takes whole or not at all: Linux's. */
export const CAPACITY = 65_536
export const PIPE_BUF = 4096
/** What an empty message counts for, so that a program cannot queue messages without end. */
const MESSAGE_COST = 64
/** The signal a write with nobody to read it raises. */
const SIGPIPE = 13

/** What rides with a chunk or a message: descriptors in flight and who sent it. `drop` is called if nobody takes it. */
export interface Attached {
  drop (): void
}

export interface Taken<T extends Attached = Attached> {
  readonly data: Uint8Array
  /** What came with these bytes; who reads it owns it. */
  readonly attached?: T | undefined
  /** A truncated message's own length. */
  readonly length?: number
  /** A message longer than the room it was read into: the rest is dropped. */
  readonly truncated: boolean
}

export interface SendOptions {
  readonly dontWait: boolean
  readonly noSignal?: boolean
  /** Goes with the first byte sent. */
  readonly attached?: Attached | undefined
  /** When to stop waiting for room, on `performance.now()`'s clock; then AGAIN. */
  readonly until?: number | undefined
}

export class Conduit extends Changes {
  readonly messages: boolean
  /** No more will be written: the writing side is closed or shut. */
  ended = false
  /** Nothing more will be read: the reading side is closed or shut. */
  broken = false
  inputEdge = 0
  outputEdge = 0
  #messages: Array<{ readonly data: Uint8Array, attached: Attached | undefined }> = []
  readonly #stream = new ByteQueue()
  /** The chunks of the stream that carry something, by their place in all that was ever queued. */
  #marks: Array<{ readonly from: number, readonly to: number, attached: Attached | undefined }> = []
  #readAt = 0
  #writeAt = 0
  #cost = 0
  /** The largest message refused for want of room: until it fits, the queue is not said to have any. */
  #wanted = 0
  /** What it holds at most; `F_SETPIPE_SZ` changes it. */
  capacity = CAPACITY

  constructor (messages = false, readonly budget: Budget = new Budget(Infinity)) {
    super()
    this.messages = messages
  }

  get room (): number { return Math.max(0, Math.min(this.capacity - this.#cost, this.budget.roomFor(this.#cost))) }
  /** Bytes queued, or of the next message. */
  get available (): number { return this.messages ? this.#messages[0]?.data.length ?? 0 : this.#stream.length }
  get #empty (): boolean { return this.messages ? this.#messages.length === 0 : this.#stream.length === 0 }
  get bytes (): number { return this.messages ? this.#messages.reduce((sum, message) => sum + message.data.length, 0) : this.#stream.length }
  get hasInput (): boolean { return !this.#empty || this.ended }
  get hasRoom (): boolean { return this.room >= Math.max(PIPE_BUF, this.#wanted) || this.broken }

  /** What came with the queued bytes and nobody has taken. */
  * carried (): Iterable<Attached> {
    for (const { attached } of [...this.#messages, ...this.#marks]) if (attached !== undefined) yield attached
  }

  /** Fails with BUSY when it holds more than `capacity` already. */
  resize (capacity: number): void {
    if (capacity < this.#cost) throw fail(E.BUSY)
    const grew = capacity > this.capacity
    this.capacity = capacity
    if (grew) this.outputEdge++
    this.changed()
  }

  end (): void {
    if (this.ended) return
    this.ended = true
    this.inputEdge++
    this.changed()
  }

  /** The reading side shuts its own end, as `shutdown(SHUT_RD)`: what is queued is still read, and nothing more comes. */
  shutReading (): void {
    if (this.broken) return
    this.broken = true
    this.ended = true
    this.inputEdge++
    this.outputEdge++
    this.changed()
  }

  /** Nobody reads for now and another may come, as at a named pipe: what is queued is kept for it. */
  unread (): void {
    this.broken = true
    this.outputEdge++
    this.changed()
  }

  breakOff (): void {
    if (this.broken && this.#empty) return
    this.broken = true
    for (const { attached } of [...this.#messages, ...this.#marks]) attached?.drop()
    this.#marks = []
    this.#messages = []
    this.#stream.clear()
    this.budget.give(this.#cost)
    this.#cost = 0
    this.outputEdge++
    this.changed()
  }

  /**
   * Takes what there is, at most `max`; undefined when a reader would have to wait. A stream stops after a chunk that
   * carried something, as Linux never merges two such reads. A peek leaves what is attached where it is.
   */
  take (max: number, peek = false): Taken | undefined {
    if (this.#empty) return this.ended || this.broken ? { data: new Uint8Array(0), truncated: false } : undefined
    if (this.messages) {
      const next = this.#messages[0] as { data: Uint8Array, attached: Attached | undefined }
      const { data: message, attached } = next
      if (!peek) {
        this.#messages.shift()
        this.#removed(costOf(message))
      }
      return { data: message.slice(0, max), truncated: message.length > max, length: message.length, attached }
    }
    const mark = this.#marks[0]
    const data = this.#stream.take(mark === undefined ? max : Math.min(max, mark.to - this.#readAt), peek)
    let attached: Attached | undefined
    if (mark !== undefined && this.#readAt + data.length > mark.from) {
      attached = mark.attached
      if (!peek) {
        mark.attached = undefined
        if (this.#readAt + data.length >= mark.to) this.#marks.shift()
      }
    }
    if (!peek && data.length > 0) {
      this.#readAt += data.length
      this.#removed(data.length)
    }
    return { data, truncated: false, attached }
  }

  #removed (cost: number): void {
    this.#cost -= cost
    this.budget.give(cost)
    if (this.room >= this.#wanted) this.#wanted = 0
    this.outputEdge++
    this.changed()
  }

  #push (chunk: Uint8Array, attached?: Attached): void {
    if (this.messages) this.#messages.push({ data: chunk.slice(), attached })
    else {
      if (attached !== undefined) this.#marks.push({ from: this.#writeAt, to: this.#writeAt + chunk.length, attached })
      this.#writeAt += chunk.length
      this.#stream.push(chunk)
    }
    const cost = this.messages ? costOf(chunk) : chunk.length
    this.#cost += cost
    this.budget.take(cost)
    this.inputEdge++
    this.changed()
  }

  /** Queues all of `data` with what came with it, room or not: for a sender that cannot wait, whose bound is its own. */
  deliver (data: Uint8Array, attached?: Attached): void {
    if (this.broken || this.ended) attached?.drop()
    else this.#push(data, attached)
  }

  /** Queues what there is room for and answers how much that was: for a writer that is no thread of the family. */
  put (data: Uint8Array): number {
    const size = Math.min(data.length, this.room)
    if (size > 0) this.#push(data.subarray(0, size))
    return size
  }

  /** Waits for input and takes it. `waitAll` waits until `max` bytes came or no more will. */
  async receive (call: Caller, max: number, options: { readonly dontWait: boolean, readonly peek?: boolean, readonly waitAll?: boolean }): Promise<Taken> {
    if (max === 0 && !this.messages) return { data: new Uint8Array(0), truncated: false }
    const parts: Uint8Array[] = []
    let got = 0
    const all = options.waitAll === true && !this.messages && options.peek !== true && !options.dontWait
    try {
      for (;;) {
        const taken = await call.wait([this], () => {
          const next = this.take(max - got, options.peek)
          if (next !== undefined) return next
          if (options.dontWait) throw fail(E.AGAIN)
          return undefined
        }) as Taken
        if (!all) return taken
        parts.push(taken.data)
        got += taken.data.length
        if (got >= max || taken.data.length === 0 || taken.attached !== undefined) return { data: join(parts), truncated: false, attached: taken.attached }
      }
    } catch (error) {
      // A signal or the end cuts a partly filled wait short: what came is answered.
      if (got > 0 && !(error instanceof Gone)) return { data: join(parts), truncated: false }
      throw error
    }
  }

  /**
   * Writes `data`: whole when it is a message or at most PIPE_BUF bytes, in as many pieces as room allows otherwise. A
   * reader gone raises SIGPIPE (a stream only) and fails with PIPE, or answers what had already gone.
   */
  async send (call: Caller, data: Uint8Array, options: SendOptions): Promise<number> {
    let carried = options.attached
    if (this.ended) { carried?.drop(); this.#refuse(call, options) }
    if (this.messages && Math.max(data.length, MESSAGE_COST) > this.capacity) {
      carried?.drop()
      throw fail(E.MSGSIZE)
    }
    const whole = this.messages || data.length <= PIPE_BUF
    let sent = 0
    try {
      for (;;) {
        const step = await call.wait([this, this.budget], () => {
          if (this.broken) return 'broken' as const
          const left = data.length - sent
          if (whole ? this.room >= (this.messages ? costOf(data) : left) : this.room > 0) {
            const size = whole ? left : Math.min(left, this.room)
            if (size > 0 || this.messages) {
              this.#push(data.subarray(sent, sent + size), carried)
              carried = undefined
            }
            sent += size
            if (sent >= data.length) return 'done' as const
          }
          if (options.dontWait) {
            if (sent > 0) return 'done' as const
            if (this.messages) this.#wanted = Math.max(this.#wanted, costOf(data))
            throw fail(E.AGAIN)
          }
          return undefined
        }, options.until === undefined ? {} : { until: options.until })
        if (step === undefined) {
          if (sent > 0) return sent
          throw fail(E.AGAIN)
        }
        if (step === 'done') return sent
        if (step === 'broken') {
          if (sent > 0) return sent
          this.#refuse(call, options)
        }
      }
    } catch (error) {
      if (sent > 0 && !(error instanceof Gone)) return sent
      throw error
    } finally {
      carried?.drop()
    }
  }

  #refuse (call: Caller, options: SendOptions): never {
    if (this.messages) throw fail(E.CONNREFUSED)
    if (options.noSignal !== true) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
    throw fail(E.PIPE)
  }
}

function costOf (message: Uint8Array): number {
  return Math.max(message.length, MESSAGE_COST)
}

function join (parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
