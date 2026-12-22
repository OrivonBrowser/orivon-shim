// The codec over zlib in WebAssembly. A write's input is copied into the module once and stays there while the stream
// asks for more output space for the same input, as the library's own `next_in` stays where the caller's buffer is, so
// the bytes are what one native call over the whole input writes and a large write is copied once.

import type { Codec } from './codec.js'
import type { ZlibExports } from './engine.js'

/** The offsets of `z_stream`'s fields in a 32-bit module, and its size. */
const NEXT_IN = 0
const AVAIL_IN = 4
const NEXT_OUT = 12
const AVAIL_OUT = 16
const MSG = 24
const STREAM_BYTES = 56

const Z_MEM_ERROR = -4
const Z_STREAM_ERROR = -2
const Z_DEFLATED = 8

/** A region of the module's memory, grown when a write needs more and freed with the stream. */
class Region {
  pointer = 0
  private capacity = 0

  ensure (exports: ZlibExports, size: number): number {
    const wanted = Math.max(size, 1)
    if (wanted > this.capacity) {
      this.free(exports)
      const pointer = exports.malloc(wanted) >>> 0
      if (pointer === 0) throw Object.assign(new RangeError('Array buffer allocation failed'), { code: 'ERR_MEMORY_ALLOCATION_FAILED' })
      this.pointer = pointer
      this.capacity = wanted
    }
    return this.pointer
  }

  free (exports: ZlibExports): void {
    if (this.pointer !== 0) exports.free(this.pointer)
    this.pointer = 0
    this.capacity = 0
  }
}

/** A stream nobody ended has its memory given back when the codec is collected, as Node's collector frees the C++ object. */
const abandoned = new FinalizationRegistry<() => void>((release) => { release() })

interface Held {
  strm: number
  deflating: boolean
  readonly input: Region
  readonly output: Region
}

function release (exports: ZlibExports, held: Held): void {
  if (held.strm !== 0) {
    if (held.deflating) exports.deflateEnd(held.strm)
    else exports.inflateEnd(held.strm)
    exports.free(held.strm)
    held.strm = 0
  }
  held.input.free(exports)
  held.output.free(exports)
}

export class WasmCodec implements Codec {
  private readonly held: Held = { strm: 0, deflating: false, input: new Region(), output: new Region() }
  private out: Uint8Array | undefined
  private outOff = 0
  private outLen = 0

  constructor (private readonly exports: ZlibExports) {
    const held = this.held
    abandoned.register(this, () => { release(exports, held) }, held)
  }

  private words (): DataView {
    return new DataView(this.exports.memory.buffer)
  }

  private field (offset: number): number {
    return this.words().getUint32(this.held.strm + offset, true)
  }

  private setField (offset: number, value: number): void {
    this.words().setUint32(this.held.strm + offset, value, true)
  }

  private allocate (): boolean {
    const strm = this.exports.malloc(STREAM_BYTES) >>> 0
    if (strm === 0) return false
    new Uint8Array(this.exports.memory.buffer, strm, STREAM_BYTES).fill(0)
    this.held.strm = strm
    return true
  }

  /** A failed `*Init2_` leaves no state to end. */
  private initialized (status: number): number {
    if (status !== 0) {
      this.exports.free(this.held.strm)
      this.held.strm = 0
    }
    return status
  }

  deflateInit2 (level: number, windowBits: number, memLevel: number, strategy: number): number {
    if (!this.allocate()) return Z_MEM_ERROR
    this.held.deflating = true
    return this.initialized(this.exports.deflateInit2_(this.held.strm, level, Z_DEFLATED, windowBits, memLevel, strategy, this.exports.zlibVersion(), STREAM_BYTES))
  }

  inflateInit2 (windowBits: number): number {
    if (!this.allocate()) return Z_MEM_ERROR
    return this.initialized(this.exports.inflateInit2_(this.held.strm, windowBits, this.exports.zlibVersion(), STREAM_BYTES))
  }

  setDictionary (dictionary: Uint8Array): number {
    if (this.held.strm === 0) return Z_STREAM_ERROR
    const region = new Region()
    const pointer = region.ensure(this.exports, dictionary.byteLength)
    new Uint8Array(this.exports.memory.buffer).set(dictionary, pointer)
    const status = this.held.deflating
      ? this.exports.deflateSetDictionary(this.held.strm, pointer, dictionary.byteLength)
      : this.exports.inflateSetDictionary(this.held.strm, pointer, dictionary.byteLength)
    region.free(this.exports)
    return status
  }

  reset (): number {
    if (this.held.strm === 0) return Z_STREAM_ERROR
    return this.held.deflating ? this.exports.deflateReset(this.held.strm) : this.exports.inflateReset(this.held.strm)
  }

  deflateParams (level: number, strategy: number): number {
    if (this.held.strm === 0) return Z_STREAM_ERROR
    return this.exports.deflateParams(this.held.strm, level, strategy)
  }

  end (): void {
    abandoned.unregister(this.held)
    release(this.exports, this.held)
    this.out = undefined
  }

  setBuffers (input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number, resumed: boolean): void {
    const exports = this.exports
    if (!resumed) {
      const pointer = this.held.input.ensure(exports, inLen)
      if (input !== null && inLen > 0) {
        new Uint8Array(exports.memory.buffer).set(new Uint8Array(input.buffer, input.byteOffset + inOff, inLen), pointer)
      }
      this.setField(NEXT_IN, pointer)
    }
    this.setField(AVAIL_IN, inLen)
    this.setField(NEXT_OUT, this.held.output.ensure(exports, outLen))
    this.setField(AVAIL_OUT, outLen)
    this.out = out
    this.outOff = outOff
    this.outLen = outLen
  }

  process (flush: number): number {
    return this.held.deflating ? this.exports.deflate(this.held.strm, flush) : this.exports.inflate(this.held.strm, flush)
  }

  commit (): void {
    const written = this.outLen - this.availOut
    if (written > 0) this.out!.set(new Uint8Array(this.exports.memory.buffer, this.held.output.pointer, written), this.outOff)
    this.out = undefined
  }

  get availIn (): number {
    return this.field(AVAIL_IN)
  }

  get availOut (): number {
    return this.field(AVAIL_OUT)
  }

  nextByte (): number | undefined {
    if (this.availIn === 0) return undefined
    return new Uint8Array(this.exports.memory.buffer)[this.field(NEXT_IN)]
  }

  get msg (): string | null {
    const at = this.held.strm === 0 ? 0 : this.field(MSG)
    if (at === 0) return null
    const bytes = new Uint8Array(this.exports.memory.buffer)
    let end = at
    while (bytes[end] !== 0) end++
    return String.fromCharCode(...bytes.subarray(at, end))
  }
}
