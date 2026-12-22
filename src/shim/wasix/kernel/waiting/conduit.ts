// One direction of a pipe or of a joined socket: a bounded queue of bytes, or of messages, between a writing side and a
// reading side, each of which can be shut. Both directions of a socket pair are two of these.

import { Budget } from '../budget.js'
import { ByteQueue } from '../bytes.js'
import { Changes } from '../changes.js'
import { E, fail } from '../errno.js'
import { Gone } from '../call.js'
import type { Call } from '../types.js'

/** What a pipe holds, and the largest write it takes whole or not at all: Linux's. */
export const CAPACITY = 65_536
export const PIPE_BUF = 4096
/** What an empty message counts for, so that a program cannot queue messages without end. */
const MESSAGE_COST = 64
/** The signal a write with nobody to read it raises. */
const SIGPIPE = 13

export interface Taken {
  readonly data: Uint8Array
  /** A message longer than the room it was read into: the rest is dropped. */
  readonly truncated: boolean
}

export interface SendOptions {
  readonly dontWait: boolean
  readonly noSignal?: boolean
}

export class Conduit extends Changes {
  readonly messages: boolean
  /** No more will be written: the writing side is closed or shut. */
  ended = false
  /** Nothing more will be read: the reading side is closed or shut. */
  broken = false
  inputEdge = 0
  outputEdge = 0
  #messages: Uint8Array[] = []
  readonly #stream = new ByteQueue()
  #cost = 0

  constructor (messages = false, readonly budget: Budget = new Budget(Infinity)) {
    super()
    this.messages = messages
  }

  get room (): number { return Math.max(0, Math.min(CAPACITY - this.#cost, this.budget.room)) }
  /** Bytes queued, or of the next message. */
  get available (): number { return this.messages ? this.#messages[0]?.length ?? 0 : this.#stream.length }
  get #empty (): boolean { return this.messages ? this.#messages.length === 0 : this.#stream.length === 0 }
  get bytes (): number { return this.messages ? this.#messages.reduce((sum, message) => sum + message.length, 0) : this.#stream.length }
  get hasInput (): boolean { return !this.#empty || this.ended }
  get hasRoom (): boolean { return this.room >= PIPE_BUF || this.broken }

  end (): void {
    if (this.ended) return
    this.ended = true
    this.inputEdge++
    this.changed()
  }

  breakOff (): void {
    if (this.broken) return
    this.broken = true
    this.#messages = []
    this.#stream.clear()
    this.budget.give(this.#cost)
    this.#cost = 0
    this.outputEdge++
    this.changed()
  }

  /** Takes what there is, at most `max`; undefined when a reader would have to wait. */
  take (max: number, peek = false): Taken | undefined {
    if (this.#empty) return this.ended || this.broken ? { data: new Uint8Array(0), truncated: false } : undefined
    if (this.messages) {
      const message = this.#messages[0] as Uint8Array
      if (!peek) {
        this.#messages.shift()
        this.#removed(costOf(message))
      }
      return { data: message.slice(0, max), truncated: message.length > max }
    }
    const data = this.#stream.take(max, peek)
    if (!peek && data.length > 0) this.#removed(data.length)
    return { data, truncated: false }
  }

  #removed (cost: number): void {
    this.#cost -= cost
    this.budget.give(cost)
    this.outputEdge++
    this.changed()
  }

  #push (chunk: Uint8Array): void {
    if (this.messages) this.#messages.push(chunk.slice())
    else this.#stream.push(chunk)
    const cost = this.messages ? costOf(chunk) : chunk.length
    this.#cost += cost
    this.budget.take(cost)
    this.inputEdge++
    this.changed()
  }

  /** Waits for input and takes it. `waitAll` waits until `max` bytes came or no more will. */
  async receive (call: Call, max: number, options: { readonly dontWait: boolean, readonly peek?: boolean, readonly waitAll?: boolean }): Promise<Taken> {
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
        if (got >= max || taken.data.length === 0) return { data: join(parts), truncated: false }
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
  async send (call: Call, data: Uint8Array, options: SendOptions): Promise<number> {
    if (this.ended) this.#refuse(call, options)
    if (this.messages && Math.max(data.length, MESSAGE_COST) > CAPACITY) throw fail(E.MSGSIZE)
    const whole = this.messages || data.length <= PIPE_BUF
    let sent = 0
    try {
      for (;;) {
        const step = await call.wait([this, this.budget], () => {
          if (this.broken) return 'broken' as const
          const left = data.length - sent
          if (whole ? this.room >= (this.messages ? costOf(data) : left) : this.room > 0) {
            const size = whole ? left : Math.min(left, this.room)
            if (size > 0 || this.messages) this.#push(data.subarray(sent, sent + size))
            sent += size
            if (sent >= data.length) return 'done' as const
          }
          if (options.dontWait) {
            if (sent > 0) return 'done' as const
            throw fail(E.AGAIN)
          }
          return undefined
        })
        if (step === 'done') return sent
        if (step === 'broken') {
          if (sent > 0) return sent
          this.#refuse(call, options)
        }
      }
    } catch (error) {
      if (sent > 0 && !(error instanceof Gone)) return sent
      throw error
    }
  }

  #refuse (call: Call, options: SendOptions): never {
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
