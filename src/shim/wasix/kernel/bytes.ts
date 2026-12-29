// Bytes queued in order. A small write joins the chunk before it, so that a program writing a byte at a time holds
// bytes and not one object for each.

import { LIMITS } from './limits.js'

const SMALL = 4096

/** The buffers of pieces that were copied out of a program to be queued: nobody else writes in one, so a queue keeps its bytes where they are. */
const pieces = new WeakSet<ArrayBufferLike>()
/** Pieces of this size are used again: a stream of them would else make the engine collect all the time. */
const BLOCK = LIMITS.writePieceBytes
const MOST_KEPT = 16
const kept: Uint8Array[] = []

/** Room for `length` bytes a program writes, each of which is to be queued once and is not touched after. */
export function pieceOf (length: number): Uint8Array {
  if (length === BLOCK && kept.length > 0) return kept.pop() as Uint8Array
  const piece = new Uint8Array(length)
  if (length >= SMALL) pieces.add(piece.buffer)
  return piece
}

/** Says that nobody reads `data` any more, which came whole out of a queue. */
export function pieceRead (data: Uint8Array): void {
  if (data.length === BLOCK && data.buffer.byteLength === BLOCK && kept.length < MOST_KEPT && pieces.has(data.buffer)) kept.push(data)
}

export class ByteQueue {
  #chunks: Uint8Array[] = []
  #length = 0
  /** A block nobody has bytes in any more, for the next small write: a stream that is read as it is written makes one, once. */
  #spare: Uint8Array | undefined

  get length (): number { return this.#length }

  /** Copies `data` in, unless it is of a piece. */
  push (data: Uint8Array): void {
    if (data.length === 0) return
    this.#length += data.length
    if (data.length >= SMALL) { this.#chunks.push(pieces.has(data.buffer) ? data : data.slice()); return }
    const last = this.#chunks[this.#chunks.length - 1]
    // The last chunk is a view of a block with room behind it, so it can grow where it is. Behind a part of a piece lies the rest of it.
    if (last !== undefined && last.buffer.byteLength === SMALL && last.byteOffset + last.length + data.length <= last.buffer.byteLength) {
      const grown = new Uint8Array(last.buffer, last.byteOffset, last.length + data.length)
      grown.set(data, last.length)
      this.#chunks[this.#chunks.length - 1] = grown
      return
    }
    const block = this.#spare ?? new Uint8Array(SMALL)
    this.#spare = undefined
    block.set(data)
    this.#chunks.push(block.subarray(0, data.length))
  }

  /** Up to `max` bytes from the front, which are the caller's own; a peek leaves them. */
  take (max: number, peek = false): Uint8Array {
    const first = this.#chunks[0]
    // A large chunk that is wanted whole changes hands, where nothing else is in its block.
    if (!peek && first !== undefined && first.length >= SMALL && first.length === first.buffer.byteLength && (first.length === max || (first.length < max && this.#chunks.length === 1))) {
      this.#chunks.shift()
      this.#length -= first.length
      return first
    }
    const out = new Uint8Array(Math.min(max, this.#length))
    let filled = 0
    for (let index = 0; filled < out.length; index++) {
      const part = (this.#chunks[index] as Uint8Array).subarray(0, out.length - filled)
      out.set(part, filled)
      filled += part.length
    }
    if (!peek) this.#drop(out.length)
    return out
  }

  clear (): void {
    this.#chunks = []
    this.#length = 0
  }

  #drop (count: number): void {
    let left = count
    let whole = 0
    while (whole < this.#chunks.length && (this.#chunks[whole] as Uint8Array).length <= left) {
      const chunk = this.#chunks[whole++] as Uint8Array
      left -= chunk.length
      if (chunk.buffer.byteLength === SMALL) this.#spare = new Uint8Array(chunk.buffer)
    }
    this.#chunks.splice(0, whole)
    if (left > 0) this.#chunks[0] = (this.#chunks[0] as Uint8Array).subarray(left)
    this.#length -= count
  }
}
