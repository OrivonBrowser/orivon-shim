// The codec over pako, zlib's JavaScript port: what a stream uses while the WebAssembly library is not compiled, which
// is a page whose policy refuses WebAssembly, so that gzip and deflate work there too. pako reads and writes the
// caller's own arrays. Its default hash is Chromium's, so it writes the bytes Node writes.

import {
  ZStream, zlibDeflate, zlibDeflateEnd, zlibDeflateInit2, zlibDeflateReset, zlibDeflateSetDictionary,
  zlibInflate, zlibInflateEnd, zlibInflateInit2, zlibInflateReset, zlibInflateSetDictionary
} from 'pako'
import type { Codec } from './codec.js'

const Z_OK = 0
const Z_STREAM_ERROR = -2
const Z_BUF_ERROR = -5
const Z_BLOCK = 5
const Z_DEFLATED = 8

/** zlib's `configuration_table` (deflate.c): good_length, max_lazy, nice_length, max_chain, and which compressor the level runs. */
const LEVELS: ReadonlyArray<readonly [number, number, number, number, 'stored' | 'fast' | 'slow']> = [
  [0, 0, 0, 0, 'stored'], [4, 4, 8, 4, 'fast'], [4, 5, 16, 8, 'fast'], [4, 6, 32, 32, 'fast'], [4, 4, 16, 16, 'slow'],
  [8, 16, 32, 32, 'slow'], [8, 16, 128, 128, 'slow'], [8, 32, 128, 256, 'slow'], [32, 128, 258, 1024, 'slow'], [32, 258, 258, 4096, 'slow']
]

interface DeflateState {
  level: number
  strategy: number
  last_flush: number
  strstart: number
  block_start: number
  lookahead: number
  matches: number
  head: Uint16Array
  good_match: number
  max_lazy_match: number
  nice_match: number
  max_chain_length: number
}

const EMPTY = new Uint8Array(0)

export class PakoCodec implements Codec {
  private readonly strm = new ZStream()
  private deflating = false

  deflateInit2 (level: number, windowBits: number, memLevel: number, strategy: number): number {
    this.deflating = true
    return zlibDeflateInit2(this.strm, level, Z_DEFLATED, windowBits, memLevel, strategy)
  }

  inflateInit2 (windowBits: number): number {
    return zlibInflateInit2(this.strm, windowBits)
  }

  setDictionary (dictionary: Uint8Array): number {
    return this.deflating ? zlibDeflateSetDictionary(this.strm, dictionary) : zlibInflateSetDictionary(this.strm, dictionary)
  }

  reset (): number {
    return this.deflating ? zlibDeflateReset(this.strm) : zlibInflateReset(this.strm)
  }

  /** zlib's `deflateParams`, which pako does not have: the pending block is flushed, then the level's settings are changed. */
  deflateParams (level: number, strategy: number): number {
    const strm = this.strm
    const s = strm.state as DeflateState | null
    if (s === null) return Z_STREAM_ERROR
    const wanted = LEVELS[level === -1 ? 6 : level]
    if (wanted === undefined || strategy < 0 || strategy > 4) return Z_STREAM_ERROR
    const next = level === -1 ? 6 : level
    if ((strategy !== s.strategy || LEVELS[s.level]![4] !== wanted[4]) && s.last_flush !== -2) {
      if (zlibDeflate(strm, Z_BLOCK) === Z_STREAM_ERROR) return Z_STREAM_ERROR
      if (strm.avail_in !== 0 || (s.strstart - s.block_start) + s.lookahead !== 0) return Z_BUF_ERROR
    }
    if (s.level !== next) {
      if (s.level === 0 && s.matches !== 0) {
        s.head.fill(0)
        s.matches = 0
      }
      s.level = next
      s.good_match = wanted[0]
      s.max_lazy_match = wanted[1]
      s.nice_match = wanted[2]
      s.max_chain_length = wanted[3]
    }
    s.strategy = strategy
    return Z_OK
  }

  end (): void {
    if (this.deflating) zlibDeflateEnd(this.strm)
    else zlibInflateEnd(this.strm)
    this.strm.input = EMPTY
    this.strm.output = EMPTY
  }

  setBuffers (input: Uint8Array | null, inOff: number, inLen: number, out: Uint8Array, outOff: number, outLen: number): void {
    const strm = this.strm
    strm.input = input === null ? EMPTY : new Uint8Array(input.buffer as ArrayBuffer, input.byteOffset, input.byteLength)
    strm.next_in = inOff
    strm.avail_in = inLen
    strm.output = new Uint8Array(out.buffer as ArrayBuffer, out.byteOffset, out.byteLength)
    strm.next_out = outOff
    strm.avail_out = outLen
  }

  process (flush: number): number {
    const mode = flush as Parameters<typeof zlibDeflate>[1]
    return this.deflating ? zlibDeflate(this.strm, mode) : zlibInflate(this.strm, mode)
  }

  commit (): void {}

  get availIn (): number {
    return this.strm.avail_in
  }

  get availOut (): number {
    return this.strm.avail_out
  }

  nextByte (): number | undefined {
    return this.strm.avail_in > 0 ? this.strm.input[this.strm.next_in] : undefined
  }

  get msg (): string | null {
    return this.strm.msg === '' ? null : this.strm.msg
  }
}
