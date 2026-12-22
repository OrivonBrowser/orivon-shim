// `stream.duplexPair` for the page's `stream` (stream.ts): Node 24's two connected Duplex sides. What one writes the other
// reads, a write completes once the other side has read the chunk, and ending one side ends the other's readable side.
// Ported from Node's lib/internal/streams/duplexpair.js (MIT, Node.js contributors) without its internal assertions.

import stream from 'readable-stream/lib/stream.js'

const { Duplex } = stream

const kCallback = Symbol('Callback')
const kInitOtherSide = Symbol('InitOtherSide')

type WriteCallback = (error?: Error | null) => void

class DuplexSide extends Duplex {
  #otherSide: DuplexSide | null = null;
  [kCallback]: (() => void) | null = null;

  [kInitOtherSide] (otherSide: DuplexSide): void {
    // Set once, so a side cannot be re-pointed from outside.
    if (this.#otherSide === null) this.#otherSide = otherSide
  }

  override _read (): void {
    const callback = this[kCallback]
    if (callback !== null) {
      this[kCallback] = null
      callback()
    }
  }

  override _write (chunk: { length: number }, _encoding: BufferEncoding, callback: WriteCallback): void {
    const other = this.#otherSide as DuplexSide
    if (chunk.length === 0) {
      process.nextTick(callback)
    } else {
      other.push(chunk)
      other[kCallback] = callback
    }
  }

  override _final (callback: WriteCallback): void {
    const other = this.#otherSide as DuplexSide
    other.on('end', callback)
    other.push(null)
  }
}

export function duplexPair (options?: ConstructorParameters<typeof Duplex>[0]): [InstanceType<typeof Duplex>, InstanceType<typeof Duplex>] {
  const side0 = new DuplexSide(options)
  const side1 = new DuplexSide(options)
  side0[kInitOtherSide](side1)
  side1[kInitOtherSide](side0)
  return [side0, side1]
}
