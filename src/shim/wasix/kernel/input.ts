// The input a site writes to a program, held until the program reads it.

import { Changes } from './changes.js'
import type { InputSource } from './types.js'

/** How much may wait before whoever pushes should hold back; a take that makes room again is told as a change. */
export const INPUT_ROOM = 1 << 20

export class InputQueue extends Changes implements InputSource {
  readonly #chunks: Uint8Array[] = []
  #available = 0
  #ended = false
  readonly #taken: ((bytes: number) => void) | undefined

  /** `taken` hears of the bytes a program has read, so what feeds the queue can wait for it. */
  constructor (taken?: (bytes: number) => void) {
    super()
    this.#taken = taken
  }

  get available (): number { return this.#available }
  get ended (): boolean { return this.#ended }

  push (data: Uint8Array): void {
    if (this.#ended || data.length === 0) return
    this.#chunks.push(data)
    this.#available += data.length
    this.changed()
  }

  end (): void {
    if (this.#ended) return
    this.#ended = true
    this.changed()
  }

  take (max: number): Uint8Array {
    const parts: Uint8Array[] = []
    let taken = 0
    while (taken < max) {
      const head = this.#chunks[0]
      if (head === undefined) break
      const part = head.subarray(0, max - taken)
      if (part.length === head.length) this.#chunks.shift()
      else this.#chunks[0] = head.subarray(part.length)
      parts.push(part)
      taken += part.length
    }
    this.#available -= taken
    // Whoever stopped feeding a full queue hears of the room here.
    if (taken > 0) {
      this.#taken?.(taken)
      this.changed()
    }
    const out = new Uint8Array(taken)
    let at = 0
    for (const part of parts) { out.set(part, at); at += part.length }
    return out
  }
}
