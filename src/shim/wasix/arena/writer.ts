// Bytes written one after another into an array that grows. A module has millions of memory instructions, so their
// replacements are written straight in: arrays of numbers made for each cost several times the rewriting itself.

export class Writer {
  bytes: Uint8Array
  at = 0

  constructor (room = 4096) {
    this.bytes = new Uint8Array(room)
  }

  #room (more: number): void {
    if (this.at + more <= this.bytes.length) return
    const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.at + more))
    grown.set(this.bytes.subarray(0, this.at))
    this.bytes = grown
  }

  byte (value: number): void {
    if (this.at === this.bytes.length) this.#room(1)
    this.bytes[this.at++] = value
  }

  unsigned (value: number): void {
    this.#room(10)
    while (value > 0x7f) {
      this.bytes[this.at++] = (value % 128) | 0x80
      value = Math.floor(value / 128)
    }
    this.bytes[this.at++] = value
  }

  put (part: ArrayLike<number>): void {
    this.#room(part.length)
    this.bytes.set(part, this.at)
    this.at += part.length
  }

  /** [start, end) of `from`; most runs between two memory instructions are a few bytes, which a loop copies soonest. */
  copy (from: Uint8Array, start: number, end: number): void {
    const length = end - start
    this.#room(length)
    if (length > 32) this.bytes.set(from.subarray(start, end), this.at)
    else for (let index = 0; index < length; index++) this.bytes[this.at + index] = from[start + index] as number
    this.at += length
  }

  /** What was written, a view that the next write may leave behind. */
  taken (): Uint8Array {
    return this.bytes.subarray(0, this.at)
  }
}
