// One direction of a pipe or of a joined socket: a bounded queue of bytes, or of messages, between a writing side and a
// reading side, each of which can be shut. Both directions of a socket pair are two of these.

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
  #chunks: Uint8Array[] = []
  #bytes = 0
  #cost = 0

  constructor (messages = false) {
    super()
    this.messages = messages
  }

  get bytes (): number { return this.#bytes }
  get queued (): number { return this.#chunks.length }
  get room (): number { return CAPACITY - this.#cost }
  /** Bytes the next read can take at once. */
  get available (): number { return this.messages ? this.#chunks[0]?.length ?? 0 : this.#bytes }
  get hasInput (): boolean { return this.#chunks.length > 0 || this.ended }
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
    this.#chunks = []
    this.#bytes = 0
    this.#cost = 0
    this.outputEdge++
    this.changed()
  }

  /** Takes what there is, at most `max`; undefined when a reader would have to wait. */
  take (max: number, peek = false): Taken | undefined {
    if (this.#chunks.length === 0) return this.ended || this.broken ? { data: new Uint8Array(0), truncated: false } : undefined
    if (this.messages) {
      const message = this.#chunks[0] as Uint8Array
      if (!peek) {
        this.#chunks.shift()
        this.#removed(message.length, costOf(message))
      }
      return { data: message.slice(0, max), truncated: message.length > max }
    }
    const data = new Uint8Array(Math.min(max, this.#bytes))
    let filled = 0
    for (let index = 0; filled < data.length; index++) {
      const chunk = this.#chunks[index] as Uint8Array
      const part = chunk.subarray(0, data.length - filled)
      data.set(part, filled)
      filled += part.length
    }
    if (!peek) {
      let left = filled
      while (left > 0) {
        const chunk = this.#chunks[0] as Uint8Array
        if (chunk.length <= left) {
          left -= chunk.length
          this.#chunks.shift()
        } else {
          this.#chunks[0] = chunk.subarray(left)
          left = 0
        }
      }
      if (filled > 0) this.#removed(filled, filled)
    }
    return { data, truncated: false }
  }

  #removed (bytes: number, cost: number): void {
    this.#bytes -= bytes
    this.#cost -= cost
    this.outputEdge++
    this.changed()
  }

  #push (chunk: Uint8Array): void {
    this.#chunks.push(chunk)
    this.#bytes += chunk.length
    this.#cost += this.messages ? costOf(chunk) : chunk.length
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
        const step = await call.wait([this], () => {
          if (this.broken) return 'broken' as const
          const left = data.length - sent
          if (whole ? this.room >= (this.messages ? costOf(data) : left) : this.room > 0) {
            const size = whole ? left : Math.min(left, this.room)
            if (size > 0 || this.messages) this.#push(data.slice(sent, sent + size))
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
