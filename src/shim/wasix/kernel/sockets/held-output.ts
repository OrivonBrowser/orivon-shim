// What `MSG_MORE` and `TCP_CORK` hold back on a stream, to leave as one piece: until the send that ends it, the cork coming
// out, the socket closing, or Linux's 200 ms.

export function joinParts (parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const HELD_MS = 200
/** Past this much it goes anyway, as Linux sends each full segment. */
const FULL = 16384

export class HeldOutput {
  #parts: Uint8Array[] = []
  #length = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor (private readonly write: (data: Uint8Array) => void) {}

  get length (): number { return this.#length }

  /** Keeps `data`, or sends it with what is held once there is enough. */
  hold (data: Uint8Array): void {
    this.#parts.push(data.slice())
    this.#length += data.length
    if (this.#length >= FULL) this.flush()
    else this.#timer ??= setTimeout(() => this.flush(), HELD_MS)
  }

  /** What is held, followed by `more`, as one piece, which is then held no longer. */
  take (more?: Uint8Array): Uint8Array {
    const all = joinParts(more === undefined ? this.#parts : [...this.#parts, more])
    this.#parts = []
    this.#length = 0
    clearTimeout(this.#timer)
    this.#timer = undefined
    return all
  }

  flush (): void {
    if (this.#length > 0) this.write(this.take())
  }
}
