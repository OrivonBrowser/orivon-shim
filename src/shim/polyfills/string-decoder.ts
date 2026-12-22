// `string_decoder` module target (module-map.ts): Node's lib/string_decoder.js over a JavaScript port of
// src/string_decoder.cc (MIT, Node.js contributors). The held bytes live in a 4-byte buffer with a count of the bytes
// held and of the bytes still missing, which is what `lastChar`, `lastNeed` and `lastTotal` read.

import { Buffer } from 'buffer'
import { invalidArgType } from '../arg-errors.js'
import { unshared } from './buffer-encodings.js'
import { decode } from '../encoding.js'
import { inspectValue } from '../net/inspect-value.js'
import { codedError } from '../node-errors.js'
import { nodeModule } from './module-proxy.js'
import { pinNames } from '../pin-names.js'

/** Node's normalizeEncoding: the names it takes, mapped to the one spelling `decoder.encoding` shows. */
const ENCODINGS: Readonly<Record<string, string>> = {
  utf8: 'utf8', 'utf-8': 'utf8', ucs2: 'utf16le', 'ucs-2': 'utf16le', utf16le: 'utf16le', 'utf-16le': 'utf16le',
  latin1: 'latin1', binary: 'latin1', base64: 'base64', base64url: 'base64url', ascii: 'ascii', hex: 'hex'
}

function normalizeEncoding (encoding: unknown): string {
  if (encoding === undefined || encoding === null || encoding === '') return 'utf8'
  const known = typeof encoding === 'string' ? ENCODINGS[encoding.toLowerCase()] : undefined
  if (known === undefined) throw codedError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${typeof encoding === 'object' ? inspectValue(encoding) : String(encoding)}`)
  return known
}

interface State {
  readonly held: Buffer
  missing: number
  buffered: number
}

export interface StringDecoder {
  readonly encoding: string
  readonly lastChar: Buffer
  readonly lastNeed: number
  readonly lastTotal: number
  write (chunk: Uint8Array | string): string
  end (chunk?: Uint8Array | string): string
  text (chunk: Uint8Array, offset: number): string
}

export interface StringDecoderConstructor {
  new (encoding?: string): StringDecoder
  readonly prototype: StringDecoder
}

const states = new WeakMap<object, State>()

function stateOf (decoder: object): State {
  const state = states.get(decoder)
  if (state === undefined) throw codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type StringDecoder')
  return state
}

/** utf8 with the byte order mark kept, as V8 reads it. */
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true })

/** The text of complete bytes. utf16le keeps a lone surrogate, which TextDecoder would replace. */
function text (bytes: Uint8Array, encoding: string): string {
  if (encoding === 'utf8') return utf8.decode(unshared(bytes))
  if (encoding === 'utf16le') {
    let out = ''
    for (let start = 0; start + 1 < bytes.length; start += 8192) {
      const units: number[] = []
      for (let at = start; at + 1 < bytes.length && at < start + 8192; at += 2) units.push((bytes[at] as number) | ((bytes[at + 1] as number) << 8))
      out += String.fromCharCode(...units)
    }
    return out
  }
  return decode(bytes, encoding) as string
}

/** How many bytes of an unfinished utf8 character end `data`, and how many it still misses. */
function unfinishedUtf8 (data: Uint8Array, state: State): void {
  for (let index = data.length - 1; ; index--) {
    state.buffered++
    const byte = data[index] as number
    if ((byte & 0xC0) === 0x80) {
      if (state.buffered >= 4 || index === 0) { state.buffered = 0; return }
      continue
    }
    if ((byte & 0xE0) === 0xC0) state.missing = 2
    else if ((byte & 0xF0) === 0xE0) state.missing = 3
    else if ((byte & 0xF8) === 0xF0) state.missing = 4
    else { state.buffered = 0; return }
    if (state.buffered >= state.missing) {
      state.missing = 0
      state.buffered = 0
    }
    state.missing -= state.buffered
    return
  }
}

/** string_decoder.cc's DecodeData: completes what was held, then holds the unfinished end of this chunk. */
function decodeData (state: State, encoding: string, chunk: Uint8Array): string {
  if (encoding === 'ascii' || encoding === 'latin1' || encoding === 'hex') return text(chunk, encoding)
  let data = chunk
  let prefix = ''
  if (state.missing > 0) {
    if (encoding === 'utf8') {
      // A byte that is no continuation ends the character early: what was held is decoded as it is.
      for (let index = 0; index < data.length && index < state.missing; index++) {
        if (((data[index] as number) & 0xC0) !== 0x80) {
          state.missing = 0
          state.held.set(data.subarray(0, index), state.buffered)
          state.buffered += index
          data = data.subarray(index)
          break
        }
      }
    }
    const found = Math.min(data.length, state.missing)
    state.held.set(data.subarray(0, found), state.buffered)
    data = data.subarray(found)
    state.missing -= found
    state.buffered += found
    if (state.missing === 0) {
      prefix = text(state.held.subarray(0, state.buffered), encoding)
      state.buffered = 0
    }
  }
  if (data.length === 0) return prefix
  const last = data[data.length - 1] as number
  if (encoding === 'utf8' && (last & 0x80) !== 0) {
    unfinishedUtf8(data, state)
  } else if (encoding === 'utf16le') {
    if (data.length % 2 === 1) {
      state.buffered = 1
      state.missing = 1
    } else if ((last & 0xFC) === 0xD8) {
      state.buffered = 2
      state.missing = 2
    }
  } else if (encoding === 'base64' || encoding === 'base64url') {
    state.buffered = data.length % 3
    if (state.buffered > 0) state.missing = 3 - state.buffered
  }
  if (state.buffered > 0) {
    state.held.set(data.subarray(data.length - state.buffered))
    data = data.subarray(0, data.length - state.buffered)
  }
  return data.length > 0 ? prefix + text(data, encoding) : prefix
}

/** string_decoder.cc's FlushData: what is still held, decoded; an odd last utf16le byte is dropped. */
function flushData (state: State, encoding: string): string {
  if (encoding === 'utf16le' && state.buffered % 2 === 1) {
    state.buffered--
    state.missing--
  }
  if (state.buffered === 0) return ''
  const out = text(state.held.subarray(0, state.buffered), encoding)
  state.missing = 0
  state.buffered = 0
  return out
}

/**
 * A function, not a class: `iconv-lite` (through body-parser, so every express app) builds its
 * decoder with `StringDecoder.call(this, encoding)`, which a class constructor refuses.
 */
export const StringDecoder = function StringDecoder (this: { encoding?: string }, encoding?: unknown): void {
  this.encoding = normalizeEncoding(encoding)
  states.set(this, { held: Buffer.alloc(4), missing: 0, buffered: 0 })
} as unknown as StringDecoderConstructor
Object.defineProperty(StringDecoder, 'name', { value: 'StringDecoder' })

StringDecoder.prototype.write = function write (this: StringDecoder, chunk: Uint8Array | string): string {
  if (typeof chunk === 'string') return chunk
  if (!ArrayBuffer.isView(chunk)) throw invalidArgType('buf', 'an instance of Buffer, TypedArray, or DataView', chunk)
  const state = stateOf(this)
  const view = chunk as ArrayBufferView
  return decodeData(state, this.encoding, new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
}

StringDecoder.prototype.end = function end (this: StringDecoder, chunk?: Uint8Array | string): string {
  const out = chunk === undefined ? '' : this.write(chunk)
  return out + flushData(stateOf(this), this.encoding)
}

/** Node's undocumented `text`, which `readable-stream` and a few parsers call: decodes from `offset` with nothing held. */
StringDecoder.prototype.text = function text (this: StringDecoder, chunk: Uint8Array, offset: number): string {
  const state = stateOf(this)
  state.missing = 0
  state.buffered = 0
  return this.write(chunk.subarray(offset))
}

// orivon:locked-global -- accessors on the prototype of the shim's own `StringDecoder`, never a page global
Object.defineProperties(StringDecoder.prototype, {
  lastChar: { configurable: true, enumerable: true, get (this: object): Buffer { return stateOf(this).held } },
  lastNeed: { configurable: true, enumerable: true, get (this: object): number { return stateOf(this).missing } },
  lastTotal: { configurable: true, enumerable: true, get (this: object): number { const state = stateOf(this); return state.buffered + state.missing } }
})

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/string-decoder.js'

// A bundle renames a binding (`StringDecoder` becomes `StringDecoder2`) and drops a function expression's name when minifying, so each name is pinned as Node has it.
export default pinNames(nodeModule('string_decoder', { StringDecoder }), {
  StringDecoder: 'StringDecoder',
  'StringDecoder#end': 'end',
  'StringDecoder#text': 'text',
  'StringDecoder#write': 'write'
})
