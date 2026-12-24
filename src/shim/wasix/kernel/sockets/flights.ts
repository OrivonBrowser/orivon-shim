// The descriptors in flight between the Unix sockets of one family: how many, and which open files they hold. A file
// with no descriptor left is had only by reading the queue it waits in, so a socket whose queue waits, through any ring
// of sockets, only in itself can never be read: what it holds is thrown away, as Linux's unix_gc does.

import { holdFile, holdsOf, onStillHeld } from '../descriptors.js'
import type { Kernel, OpenFile } from '../types.js'

/** A file whose queue may carry other files: a Unix socket. */
interface Carrier extends OpenFile {
  carried (): Iterable<OpenFile>
  discardInput (): void
}

const carries = (file: OpenFile): file is Carrier => 'carried' in file

export class Flights {
  /** Descriptors in flight, as Linux's `unix_inflight`. */
  count = 0
  readonly #flying = new Map<OpenFile, number>()
  #looking = false

  /** Holds `file` while it travels; the returned function gives it back. */
  board (file: OpenFile): () => void | Promise<void> {
    const done = holdFile(file)
    this.count++
    const before = this.#flying.get(file) ?? 0
    this.#flying.set(file, before + 1)
    // Looked at only when a hold is given back and nothing but flights is left.
    if (before === 0 && carries(file)) onStillHeld(file, () => { if (holdsOf(file) === this.#flying.get(file)) this.#collect() })
    let landed = false
    return () => {
      if (landed) return
      landed = true
      this.count--
      const left = (this.#flying.get(file) as number) - 1
      if (left > 0) this.#flying.set(file, left)
      else {
        this.#flying.delete(file)
        onStillHeld(file, undefined)
      }
      return done()
    }
  }

  #collect (): void {
    if (this.#looking) return
    this.#looking = true
    try {
      const lost = new Set([...this.#flying].filter(([file, flights]) => carries(file) && holdsOf(file) === flights).map(([file]) => file as Carrier))
      // How many of each one's flights wait in another of them; a flight that waits anywhere else can still be read.
      const inside = new Map<OpenFile, number>()
      for (const socket of lost) for (const file of socket.carried()) inside.set(file, (inside.get(file) ?? 0) + 1)
      const reached: OpenFile[] = [...lost].filter((socket) => holdsOf(socket) > (inside.get(socket) ?? 0))
      for (let file = reached.pop(); file !== undefined; file = reached.pop()) {
        if (!lost.delete(file as Carrier)) continue
        reached.push(...(file as Carrier).carried())
      }
      for (const socket of lost) socket.discardInput()
    } finally {
      this.#looking = false
    }
  }
}

const families = new WeakMap<Kernel, Flights>()

export function flightsOf (kernel: Kernel): Flights {
  let flights = families.get(kernel)
  if (flights === undefined) families.set(kernel, flights = new Flights())
  return flights
}
