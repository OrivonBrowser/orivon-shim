// `buffer.transcode`: Node's function over the platform's text codecs, for the four encodings Node's ICU converts
// between (`utf8`, `ucs2`/`utf16le`, `latin1`/`binary`, `ascii`), with the answers of Node 24.11.1 for every input
// measured: which pairs substitute and which refuse, what a character the target lacks becomes, and the ICU status
// a refusal reports.
//
// Node does not convert every pair the same way, so neither does this file:
//   - from `latin1` or `ascii` to `ucs2`, each byte is one unit (an `ascii` byte above 0x7f stays that unit);
//   - from `utf8` to `ucs2`, and from `ucs2` to `utf8`, the input must be well formed, or the call throws
//     `U_INVALID_CHAR_FOUND`;
//   - every other pair decodes what it can and substitutes: U+FFFD for a byte or unit the source cannot decode,
//     `?` for a character the single-byte target lacks, and nothing at all for such a character that is a
//     default-ignorable code point (a byte-order mark, a zero-width space, a variation selector).

import { invalidArgType } from '../arg-errors.js'

type Encoding = 'utf8' | 'ucs2' | 'latin1' | 'ascii'

/** The status Node reports when a conversion fails, as ICU's `u_errorName` names it. */
const ILLEGAL_ARGUMENT = { code: 'U_ILLEGAL_ARGUMENT_ERROR', errno: 1 }
const INVALID_CHAR = { code: 'U_INVALID_CHAR_FOUND', errno: 10 }

/** Raised inside a conversion, turned into Node's error by `transcode`. */
class IcuFailure {
  constructor (readonly code: string, readonly errno: number) {}
}

const REPLACEMENT = 0xfffd
const QUESTION_MARK = 0x3f

/** The default-ignorable code points: a single-byte target drops each of them instead of writing `?`. */
const DEFAULT_IGNORABLE: ReadonlyArray<readonly [number, number]> = [
  [0xad, 0xad], [0x34f, 0x34f], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
  [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff],
  [0xffa0, 0xffa0], [0xfff0, 0xfff8], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff]
]

function isDefaultIgnorable (codePoint: number): boolean {
  if (codePoint < 0xad) return false
  for (const [first, last] of DEFAULT_IGNORABLE) if (codePoint >= first && codePoint <= last) return true
  return false
}

/** The byte a single-byte target writes for a code point, or -1 when it writes none. */
function narrowByte (codePoint: number, limit: number): number {
  if (codePoint < limit) return codePoint
  return isDefaultIgnorable(codePoint) ? -1 : QUESTION_MARK
}

/** Node's `normalizeEncoding`, worded as Node's is: the same spellings, in the same order, reaching the same `toLowerCase`. */
function normalizeEncoding (encoding: unknown): string | undefined {
  if (encoding == null || encoding === 'utf8' || encoding === 'utf-8') return 'utf8'
  return slowCases(encoding as { length?: unknown })
}

function slowCases (given: { length?: unknown }): string | undefined {
  let encoding: unknown = given
  switch (given.length) {
    case 4:
      if (encoding === 'UTF8') return 'utf8'
      if (encoding === 'ucs2' || encoding === 'UCS2') return 'utf16le'
      encoding = String(encoding).toLowerCase()
      if (encoding === 'utf8') return 'utf8'
      if (encoding === 'ucs2') return 'utf16le'
      break
    case 3:
      if (encoding === 'hex' || encoding === 'HEX' || String(encoding).toLowerCase() === 'hex') return 'hex'
      break
    case 5:
      if (encoding === 'ascii') return 'ascii'
      if (encoding === 'ucs-2') return 'utf16le'
      if (encoding === 'UTF-8') return 'utf8'
      if (encoding === 'ASCII') return 'ascii'
      if (encoding === 'UCS-2') return 'utf16le'
      encoding = String(encoding).toLowerCase()
      if (encoding === 'utf-8') return 'utf8'
      if (encoding === 'ascii') return 'ascii'
      if (encoding === 'ucs-2') return 'utf16le'
      break
    case 6:
      if (encoding === 'base64') return 'base64'
      if (encoding === 'latin1' || encoding === 'binary') return 'latin1'
      if (encoding === 'BASE64') return 'base64'
      if (encoding === 'LATIN1' || encoding === 'BINARY') return 'latin1'
      encoding = String(encoding).toLowerCase()
      if (encoding === 'base64') return 'base64'
      if (encoding === 'latin1' || encoding === 'binary') return 'latin1'
      break
    case 7:
      if (encoding === 'utf16le' || encoding === 'UTF16LE' || String(encoding).toLowerCase() === 'utf16le') return 'utf16le'
      break
    case 8:
      if (encoding === 'utf-16le' || encoding === 'UTF-16LE' || String(encoding).toLowerCase() === 'utf-16le') return 'utf16le'
      break
    case 9:
      if (encoding === 'base64url' || encoding === 'BASE64URL' || String(encoding).toLowerCase() === 'base64url') return 'base64url'
      break
    default:
      if (encoding === '') return 'utf8'
  }
  return undefined
}

/**
 * The encoding the converter takes a name for, or undefined when it has no converter for it. Node's native side
 * reads a string up to its first NUL and compares it without regard to case; anything that is not a string is
 * no encoding at all.
 */
function converterEncoding (name: unknown): Encoding | undefined {
  if (typeof name !== 'string') return undefined
  switch (name.split('\0')[0]!.toLowerCase()) {
    case 'utf8': case 'utf-8': return 'utf8'
    case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'ucs2'
    case 'latin1': case 'binary': return 'latin1'
    case 'ascii': return 'ascii'
    default: return undefined
  }
}

/** The check `util.types.isUint8Array` makes: the engine's own tag, which a `Buffer` of any realm has and a forged object lacks. */
const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get as (this: unknown) => unknown
const isUint8Array = (value: unknown): value is Uint8Array => typeof value === 'object' && value !== null && Reflect.apply(typedArrayTag, value, []) === 'Uint8Array'

const lenientUtf8 = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })
const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const utf8Encoder = new TextEncoder()

/** The same bytes where the engine's decoders can read them: they refuse a view over shared memory. */
function readable (source: Uint8Array): Uint8Array {
  return typeof SharedArrayBuffer !== 'undefined' && source.buffer instanceof SharedArrayBuffer ? new Uint8Array(source) : source
}

/** The bytes written, cut to the count: a buffer of its own, as Node's result is. */
function written (out: Uint8Array, count: number): Uint8Array {
  return count === out.length ? out : out.slice(0, count)
}

/** The code points of a string, each as one number. */
function* codePointsOf (text: string): Generator<number> {
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index) as number
    index += codePoint > 0xffff ? 2 : 1
    yield codePoint
  }
}

/** `codePoint` as UTF-8 at `at` in `out`; returns the next position. */
function putUtf8 (out: Uint8Array, at: number, codePoint: number): number {
  if (codePoint < 0x80) {
    out[at++] = codePoint
  } else if (codePoint < 0x800) {
    out[at++] = 0xc0 | (codePoint >> 6)
    out[at++] = 0x80 | (codePoint & 0x3f)
  } else if (codePoint < 0x10000) {
    out[at++] = 0xe0 | (codePoint >> 12)
    out[at++] = 0x80 | ((codePoint >> 6) & 0x3f)
    out[at++] = 0x80 | (codePoint & 0x3f)
  } else {
    out[at++] = 0xf0 | (codePoint >> 18)
    out[at++] = 0x80 | ((codePoint >> 12) & 0x3f)
    out[at++] = 0x80 | ((codePoint >> 6) & 0x3f)
    out[at++] = 0x80 | (codePoint & 0x3f)
  }
  return at
}

/** The code points of `text` in a single-byte target. */
function narrowTarget (codePoints: Iterable<number>, capacity: number, to: 'latin1' | 'ascii'): Uint8Array {
  const limit = to === 'ascii' ? 0x80 : 0x100
  const out = new Uint8Array(capacity)
  let count = 0
  for (const codePoint of codePoints) {
    const byte = narrowByte(codePoint, limit)
    if (byte >= 0) out[count++] = byte
  }
  return written(out, count)
}

/** A string as UTF-16LE bytes. */
function utf16Bytes (text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index)
    out[index * 2] = unit & 0xff
    out[index * 2 + 1] = unit >> 8
  }
  return out
}

/** From `latin1` or `ascii`: one byte is one character, and an `ascii` byte above 0x7f is not one. */
function fromSingleByte (source: Uint8Array, from: 'latin1' | 'ascii', to: Encoding): Uint8Array {
  const characterOf = (byte: number): number => from === 'ascii' && byte >= 0x80 ? REPLACEMENT : byte
  switch (to) {
    case 'ucs2': {
      const out = new Uint8Array(source.length * 2)
      for (let index = 0; index < source.length; index++) out[index * 2] = source[index]!
      return out
    }
    case 'utf8': {
      const out = new Uint8Array(source.length * 3)
      let at = 0
      for (let index = 0; index < source.length; index++) at = putUtf8(out, at, characterOf(source[index]!))
      return written(out, at)
    }
    default: {
      const characters = (function * () { for (let index = 0; index < source.length; index++) yield characterOf(source[index]!) })()
      return narrowTarget(characters, source.length, to)
    }
  }
}

/** From `utf8`. Into `ucs2` the bytes must be well formed; into every other target a bad sequence is U+FFFD. */
function fromUtf8 (source: Uint8Array, to: Encoding): Uint8Array {
  const bytes = readable(source)
  if (to === 'ucs2') {
    try {
      return utf16Bytes(strictUtf8.decode(bytes))
    } catch {
      throw new IcuFailure(INVALID_CHAR.code, INVALID_CHAR.errno)
    }
  }
  const text = lenientUtf8.decode(bytes)
  if (to === 'utf8') return utf8Encoder.encode(text)
  return narrowTarget(codePointsOf(text), text.length, to)
}

/** The unit at `index` of UTF-16LE bytes. */
const unitAt = (source: Uint8Array, index: number): number => source[index * 2]! | (source[index * 2 + 1]! << 8)
const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff

/**
 * The code points of UTF-16LE bytes, a lone surrogate as `null`. A last odd byte is not a unit and is left to the
 * caller.
 */
function* unitsOf (source: Uint8Array): Generator<number | null> {
  const units = source.length >> 1
  for (let index = 0; index < units; index++) {
    const unit = unitAt(source, index)
    if (isHighSurrogate(unit) && index + 1 < units && isLowSurrogate(unitAt(source, index + 1))) {
      yield 0x10000 + ((unit - 0xd800) << 10) + (unitAt(source, index + 1) - 0xdc00)
      index++
    } else {
      yield unit >= 0xd800 && unit <= 0xdfff ? null : unit
    }
  }
}

/** From `ucs2`. Into `utf8` a lone surrogate is refused; into `ucs2` it is U+FFFD, as a stray last byte is; a single-byte target writes `?`. */
function fromUcs2 (source: Uint8Array, to: Encoding): Uint8Array {
  const units = source.length >> 1
  const stray = (source.length & 1) === 1
  switch (to) {
    case 'ucs2': {
      const out = new Uint8Array(units * 2 + (stray ? 2 : 0))
      let at = 0
      for (const codePoint of unitsOf(source)) {
        const characters = codePoint === null ? [REPLACEMENT] : codePoint > 0xffff ? [0xd800 + ((codePoint - 0x10000) >> 10), 0xdc00 + ((codePoint - 0x10000) & 0x3ff)] : [codePoint]
        for (const unit of characters) {
          out[at++] = unit & 0xff
          out[at++] = unit >> 8
        }
      }
      // A last odd byte is one more bad character, unless it follows a high surrogate: the two are one bad sequence.
      if (stray && !(units > 0 && isHighSurrogate(unitAt(source, units - 1)))) {
        out[at++] = REPLACEMENT & 0xff
        out[at++] = REPLACEMENT >> 8
      }
      return written(out, at)
    }
    case 'utf8': {
      if (units === 0) throw new IcuFailure(INVALID_CHAR.code, INVALID_CHAR.errno)
      const out = new Uint8Array(units * 3)
      let at = 0
      for (const codePoint of unitsOf(source)) {
        if (codePoint === null) throw new IcuFailure(INVALID_CHAR.code, INVALID_CHAR.errno)
        at = putUtf8(out, at, codePoint)
      }
      return written(out, at)
    }
    default: {
      const characters = (function * () { for (const codePoint of unitsOf(source)) yield codePoint ?? REPLACEMENT })()
      return narrowTarget(characters, units, to)
    }
  }
}

/** Node's `buffer.transcode`, answering with instances of `BufferClass`. */
export function createTranscode (BufferClass: { alloc: (size: number) => Uint8Array, from: (buffer: ArrayBuffer, byteOffset: number, length: number) => Uint8Array }) {
  return function transcode (source: Uint8Array, fromEncoding: unknown, toEncoding: unknown): Uint8Array {
    if (!isUint8Array(source)) throw invalidArgType('source', 'an instance of Buffer or Uint8Array', source)
    if (source.length === 0) return BufferClass.alloc(0)

    const from = converterEncoding(normalizeEncoding(fromEncoding) ?? fromEncoding)
    const to = converterEncoding(normalizeEncoding(toEncoding) ?? toEncoding)
    try {
      if (from === undefined || to === undefined) throw new IcuFailure(ILLEGAL_ARGUMENT.code, ILLEGAL_ARGUMENT.errno)
      const out = from === 'utf8' ? fromUtf8(source, to) : from === 'ucs2' ? fromUcs2(source, to) : fromSingleByte(source, from, to)
      return BufferClass.from(out.buffer as ArrayBuffer, out.byteOffset, out.length)
    } catch (caught) {
      if (!(caught instanceof IcuFailure)) throw caught
      throw Object.assign(new Error(`Unable to transcode Buffer [${caught.code}]`), { code: caught.code, errno: caught.errno })
    }
  }
}
