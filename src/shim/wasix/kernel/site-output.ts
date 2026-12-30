// What goes out to the site: a program's stdout and stderr, and what a terminal echoes. It is a pipe the site reads at
// its own pace: a write is done once its bytes are held here, and waits only while HELD_MOST of them are, as a write to
// a full pipe does. The first bytes leave at once; what is written until the site has taken them leaves together after,
// so that a program of many small writes costs the page one turn for all of them.
//
// Streams made with one Order keep the order their bytes were written in: what one still holds leaves before another
// takes more.

import type { Sink } from '../../wasi/stdio.js'
import { PathError } from '../../wasi/fds.js'
import { Changes } from './changes.js'
import { E, fail } from './errno.js'
import { LIMITS } from './limits.js'
import type { Call } from './types.js'

/** The most bytes of a stream held here, the ones the site has and has not taken included. */
const HELD_MOST = 128 * 1024
/** A write of at most this many bytes goes whole or not at all: Linux's `PIPE_BUF`. */
const WHOLE = 4096

/** Bytes that wait for the site, and who asks to hear when it has taken them. */
interface Held {
  readonly data: Uint8Array
  readonly taken: (() => void) | undefined
}

/** The streams of one program, of which at most one holds bytes back at any time. */
export class Order {
  holds: SiteOutput | undefined
}

export class SiteOutput extends Changes {
  readonly #sink: Sink
  readonly #order: Order
  /** The write under way, so that no two writes interleave. */
  #owner: object | undefined
  #held: Held[] = []
  /** Bytes in `#held`, and handed to the site and not taken. */
  #waiting = 0
  #withSite = 0
  /** Pieces handed to the site and not taken. */
  #pieces = 0
  /** What the site answered a piece with, instead of taking it: the next write fails with it. */
  #refused: { readonly error: unknown } | undefined
  #broken = false
  /** The site closed its end with bytes it had not taken: Linux tells the next write of a socket pair, once, and not by SIGPIPE. */
  #reset = false
  /** Rises when there is room again. */
  outputEdge = 0

  constructor (sink: Sink, order: Order = new Order()) {
    super()
    this.#sink = sink
    this.#order = order
  }

  /** The bytes a write takes now without waiting. */
  get room (): number { return Math.max(0, HELD_MOST - this.#waiting - this.#withSite) }
  get hasRoom (): boolean { return this.#broken || this.room >= WHOLE }
  /** The site reads no more. */
  get broken (): boolean { return this.#broken }

  /** The site closed its end: what is held is lost, and a write fails, as at the socket pair Node gives a program. */
  breakOff (): void {
    if (this.#broken) return
    this.#broken = true
    this.#reset = this.#waiting + this.#withSite > 0
    for (const one of this.#take(this.#held.length)) one.taken?.()
    this.outputEdge++
    this.changed()
  }

  /**
   * A program's write of `length` bytes, read from `slice` a piece at a time, which may give more or fewer than it was
   * asked for: answered when the last is held here, and short when a signal ends the wait after some of it left.
   */
  async write (call: Call, length: number, slice: (from: number, to: number) => Uint8Array, piece: number = LIMITS.siteWriteBytes, dontWait = false): Promise<number> {
    const turn = {}
    await call.wait([this], () => {
      if (this.#owner !== undefined) {
        if (dontWait) throw fail(E.AGAIN)
        return undefined
      }
      this.#owner = turn
      return true
    })
    const least = Math.min(length, WHOLE, piece)
    let handed = 0
    try {
      while (handed < length) {
        await call.wait([this], () => {
          if (this.#broken) {
            const reset = this.#reset
            this.#reset = false
            throw fail(reset ? E.CONNRESET : E.PIPE)
          }
          if (this.#refused !== undefined) {
            const { error } = this.#refused
            this.#refused = undefined
            throw error
          }
          if (this.room >= Math.min(least, length - handed)) return true
          if (dontWait) throw fail(E.AGAIN)
          return undefined
        })
        const to = Math.min(length, handed + piece, handed + this.room)
        this.#hold({ data: slice(handed, to).slice(), taken: undefined })
        handed = to
      }
    } catch (error) {
      if (handed > 0 && error instanceof PathError && (error.errno === E.INTR || error.errno === E.AGAIN)) return handed
      throw error
    } finally {
      if (this.#owner === turn) this.#owner = undefined
      this.changed()
    }
    return handed
  }

  /** What the kernel says itself: resolves once the site has it. */
  async post (data: Uint8Array): Promise<void> {
    await new Promise<void>((taken) => { this.#hold({ data: data.slice(), taken }) })
  }

  /** Hands the site everything still here, without waiting for it to take any. */
  flush (): void {
    while (this.#held.length > 0) this.#hand()
  }

  #hold (one: Held): void {
    if (this.#broken) { one.taken?.(); return }
    if (one.data.length === 0) { one.taken?.(); return }
    if (this.#order.holds !== undefined && this.#order.holds !== this) this.#order.holds.flush()
    this.#held.push(one)
    this.#waiting += one.data.length
    this.#order.holds = this
    if (this.#pieces === 0) this.#hand()
  }

  /** Takes the first `count` out of what is held. */
  #take (count: number): Held[] {
    const taken = this.#held.splice(0, count)
    for (const { data } of taken) this.#waiting -= data.length
    if (this.#held.length === 0 && this.#order.holds === this) this.#order.holds = undefined
    return taken
  }

  /** Hands the site what is held as one piece, of LIMITS.siteWriteBytes at most. */
  #hand (): void {
    let count = 0
    let length = 0
    while (count < this.#held.length && (count === 0 || length + (this.#held[count] as Held).data.length <= LIMITS.siteWriteBytes)) {
      length += (this.#held[count++] as Held).data.length
    }
    if (count === 0) return
    const parts = this.#take(count)
    let data = (parts[0] as Held).data
    if (count > 1) {
      data = new Uint8Array(length)
      let at = 0
      for (const one of parts) {
        data.set(one.data, at)
        at += one.data.length
      }
    }
    this.#pieces++
    this.#withSite += length
    const over = (): void => {
      const full = !this.hasRoom
      this.#pieces--
      this.#withSite -= length
      if (this.#pieces === 0) this.#hand()
      if (full && this.hasRoom) this.outputEdge++
      for (const one of parts) one.taken?.()
      this.changed()
    }
    // Called in the executor, so the piece leaves now and not a turn later.
    void new Promise<void>((resolve) => { resolve(this.#sink(data)) }).then(over, (error: unknown) => {
      this.#refused = { error }
      over()
    })
  }
}
