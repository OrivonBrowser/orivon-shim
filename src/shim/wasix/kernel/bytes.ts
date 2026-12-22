// Bytes queued in order. A small write joins the chunk before it, so that a program writing a byte at a time holds
// bytes and not one object for each.

const SMALL = 4096

export class ByteQueue {
  #chunks: Uint8Array[] = []
  #length = 0

  get length (): number { return this.#length }

  /** Copies `data` in. */
  push (data: Uint8Array): void {
    if (data.length === 0) return
    this.#length += data.length
    if (data.length >= SMALL) { this.#chunks.push(data.slice()); return }
    const last = this.#chunks[this.#chunks.length - 1]
    // The last chunk is a view of a block with room behind it, so it can grow where it is.
    if (last !== undefined && last.byteOffset + last.length + data.length <= last.buffer.byteLength) {
      const grown = new Uint8Array(last.buffer, last.byteOffset, last.length + data.length)
      grown.set(data, last.length)
      this.#chunks[this.#chunks.length - 1] = grown
      return
    }
    const block = new Uint8Array(SMALL)
    block.set(data)
    this.#chunks.push(block.subarray(0, data.length))
  }

  /** Up to `max` bytes from the front, copied; a peek leaves them. */
  take (max: number, peek = false): Uint8Array {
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
    while (whole < this.#chunks.length && (this.#chunks[whole] as Uint8Array).length <= left) left -= (this.#chunks[whole++] as Uint8Array).length
    this.#chunks.splice(0, whole)
    if (left > 0) this.#chunks[0] = (this.#chunks[0] as Uint8Array).subarray(left)
    this.#length -= count
  }
}
