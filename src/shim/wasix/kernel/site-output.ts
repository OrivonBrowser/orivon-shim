// What goes out to the site: a program's stdout and stderr, and what a terminal echoes. The site takes it at its own
// pace, and a site may never take it, so the kernel holds one piece of at most 64 KiB with the site per stream. A write
// waits for the site as any call waits: a signal ends it, and so does the end of its process.

import type { Sink } from '../../wasi/stdio.js'
import { PathError } from '../../wasi/fds.js'
import { Changes } from './changes.js'
import { E } from './errno.js'
import { LIMITS } from './limits.js'
import type { Call } from './types.js'

/** One piece handed to the site. */
interface Sent {
  done: boolean
  failed: boolean
  error: unknown
}

/** A piece the kernel itself says (an echo, why a program crashed), waiting for the one with the site. */
interface Said {
  readonly data: Uint8Array
  readonly taken: () => void
}

export class SiteOutput extends Changes {
  readonly #sink: Sink
  /** The write under way, so that no two writes interleave. */
  #owner: object | undefined
  #withSite = 0
  readonly #said: Said[] = []

  constructor (sink: Sink) {
    super()
    this.#sink = sink
  }

  /**
   * A program's write of `length` bytes, read from `slice` a piece at a time: answered when the site has taken the last,
   * and short when a signal ends the wait after some of it left.
   */
  async write (call: Call, length: number, slice: (from: number, to: number) => Uint8Array, piece: number = LIMITS.siteWriteBytes): Promise<number> {
    const turn = {}
    await call.wait([this], () => {
      if (this.#owner !== undefined) return undefined
      this.#owner = turn
      return true
    })
    let handed = 0
    try {
      while (handed < length) {
        await call.wait([this], () => this.#withSite === 0 ? true : undefined)
        const to = Math.min(length, handed + piece)
        const sent = this.#hand(slice(handed, to))
        handed = to
        await call.wait([this], () => sent.done ? true : undefined)
        if (sent.failed) throw sent.error
      }
    } catch (error) {
      if (handed > 0 && error instanceof PathError && error.errno === E.INTR) return handed
      throw error
    } finally {
      if (this.#owner === turn) this.#owner = undefined
      this.changed()
    }
    return handed
  }

  /** What the kernel says itself: handed over after what is with the site, whether or not anyone waits for it. */
  async post (data: Uint8Array): Promise<void> {
    await new Promise<void>((taken) => {
      this.#said.push({ data, taken })
      this.#next()
    })
  }

  /** Hands the site everything still here, without waiting for it to take any: the family is over. */
  flush (): void {
    for (const { data, taken } of this.#said.splice(0)) {
      this.#hand(data)
      taken()
    }
  }

  #next (): void {
    if (this.#withSite > 0) return
    const next = this.#said.shift()
    if (next === undefined) return
    const sent = this.#hand(next.data)
    const off = this.onChange(() => {
      if (!sent.done) return
      off()
      next.taken()
    })
  }

  #hand (data: Uint8Array): Sent {
    const sent: Sent = { done: false, failed: false, error: undefined }
    this.#withSite++
    const over = (): void => {
      sent.done = true
      this.#withSite--
      this.#next()
      this.changed()
    }
    // Called in the executor, so the piece leaves now and not a turn later.
    void new Promise<void>((resolve) => { resolve(this.#sink(data)) }).then(over, (error: unknown) => {
      sent.failed = true
      sent.error = error
      over()
    })
    return sent
  }
}
