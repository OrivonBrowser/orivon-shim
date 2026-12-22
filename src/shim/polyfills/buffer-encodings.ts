// The codecs behind Node's Buffer: what each of Node's seven encodings writes into bytes and reads back, so the
// `buffer` package's class answers `toString`, `write`, `fill`, `indexOf` and the `<encoding>Slice` and
// `<encoding>Write` methods as Node 24 does, `base64url` included. Plain functions over `Uint8Array`: the class
// methods that call them are in buffer-node.ts.

/** The canonical names of Node's encodings; `utf16le` and `ucs2` are one codec. */
export type Encoding = 'utf8' | 'ucs2' | 'latin1' | 'ascii' | 'base64' | 'base64url' | 'hex'

/**
 * The encoding a name stands for, as `toString`, `write` and `byteLength` read it: any case, any of Node's spellings,
 * `undefined` for a name Node does not know. The name goes through `String` first, as Node's does.
 */
export function encodingOf (name: unknown): Encoding | undefined {
  switch (`${name as string}`.toLowerCase()) {
    case 'utf8': case 'utf-8': return 'utf8'
    case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'ucs2'
    case 'latin1': case 'binary': return 'latin1'
    case 'ascii': return 'ascii'
    case 'base64': return 'base64'
    case 'base64url': return 'base64url'
    case 'hex': return 'hex'
    default: return undefined
  }
}

/** The typed array's own `subarray`: a Buffer's is replaced, and these codecs must not depend on it. */
const subarrayOf = (bytes: Uint8Array, start: number, end: number): Uint8Array => Uint8Array.prototype.subarray.call(bytes, start, end)

const textEncoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true })

/** `bytes`, copied where they are shared memory, which a page's TextDecoder refuses and Node's reads. */
export function unshared (bytes: Uint8Array): Uint8Array {
  return typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer ? new Uint8Array(bytes) : bytes
}

/** The characters of `bytes[start, end)` one code unit per byte, `mask`ed, built in pieces a call can take. */
function unitsToString (bytes: Uint8Array, start: number, end: number, mask: number): string {
  let out = ''
  for (let at = start; at < end; at += 8192) {
    const piece = Array.from(subarrayOf(bytes, at, Math.min(at + 8192, end)), (byte) => byte & mask)
    out += String.fromCharCode(...piece)
  }
  return out
}

/** The number of bytes Node writes for `text` in UTF-8: a lone surrogate is three, the replacement character. */
export function utf8ByteLength (text: string): number {
  let total = 0
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at)
    if (unit < 0x80) total += 1
    else if (unit < 0x800) total += 2
    else if (unit >= 0xd800 && unit < 0xdc00 && at + 1 < text.length && (text.charCodeAt(at + 1) & 0xfc00) === 0xdc00) { total += 4; at++ } else total += 3
  }
  return total
}

// ---- base64 and base64url ----

const STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const URL_SAFE = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

/** The six-bit value of each byte that is a letter of either alphabet, 255 for every other. */
const SIXTEEN = ((): Uint8Array => {
  const table = new Uint8Array(256).fill(255)
  for (let at = 0; at < 64; at++) {
    table[STANDARD.charCodeAt(at)] = at
    table[URL_SAFE.charCodeAt(at)] = at
  }
  return table
})()

/**
 * Node's lenient base64 reading, for either alphabet: a character that is no letter of either is skipped, a `=`
 * ends the data, a final partial group gives the bytes it completes, and the writing stops with the byte that fills
 * `capacity`. A character beyond one byte counts as its low byte, as Node reads a two-byte string.
 */
function base64Decode (text: string, into: Uint8Array, offset: number, capacity: number): number {
  let written = 0
  let group = 0
  let have = 0
  for (let at = 0; at < text.length && written < capacity; at++) {
    const code = text.charCodeAt(at) & 0xff
    if (code === 0x3d) break
    const value = SIXTEEN[code]!
    if (value === 255) continue
    group = ((group << 6) | value) & 0xffffff
    have++
    if (have === 1) continue
    // The second, third and fourth letter of a group each complete one more byte.
    const byte = have === 2 ? (group >> 4) & 0xff : have === 3 ? (group >> 2) & 0xff : group & 0xff
    into[offset + written++] = byte
    if (have === 4) { group = 0; have = 0 }
  }
  return written
}

function base64Encode (bytes: Uint8Array, start: number, end: number, alphabet: string, pad: boolean): string {
  let out = ''
  let at = start
  for (; at + 2 < end; at += 3) {
    const triple = (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!
    out += alphabet[triple >> 18]! + alphabet[(triple >> 12) & 63]! + alphabet[(triple >> 6) & 63]! + alphabet[triple & 63]!
  }
  if (end - at === 1) {
    const triple = bytes[at]! << 16
    out += alphabet[triple >> 18]! + alphabet[(triple >> 12) & 63]! + (pad ? '==' : '')
  } else if (end - at === 2) {
    const triple = (bytes[at]! << 16) | (bytes[at + 1]! << 8)
    out += alphabet[triple >> 18]! + alphabet[(triple >> 12) & 63]! + alphabet[(triple >> 6) & 63]! + (pad ? '=' : '')
  }
  return out
}

// ---- hex ----

/** The value of a hexadecimal digit by its low byte, -1 for any other character. */
const HEX_VALUE = ((): Int8Array => {
  const table = new Int8Array(256).fill(-1)
  for (let at = 0; at < 10; at++) table[0x30 + at] = at
  for (let at = 0; at < 6; at++) { table[0x61 + at] = 10 + at; table[0x41 + at] = 10 + at }
  return table
})()

const HEX_DIGITS = '0123456789abcdef'

// ---- writing ----

/**
 * Writes `text` into `bytes[offset, offset + capacity)` in `encoding` and answers how many bytes it wrote: a UTF-8
 * character or a UTF-16 unit that does not fit whole is left out, and hex stops at the first pair that is no hex.
 */
export function writeEncoded (bytes: Uint8Array, encoding: Encoding, text: string, offset: number, capacity: number): number {
  switch (encoding) {
    case 'utf8':
      return textEncoder.encodeInto(text, subarrayOf(bytes, offset, offset + capacity)).written
    case 'ucs2': {
      const units = Math.min(text.length, capacity >> 1)
      for (let at = 0; at < units; at++) {
        const unit = text.charCodeAt(at)
        bytes[offset + at * 2] = unit & 0xff
        bytes[offset + at * 2 + 1] = unit >> 8
      }
      return units * 2
    }
    case 'latin1':
    case 'ascii': {
      const count = Math.min(text.length, capacity)
      for (let at = 0; at < count; at++) bytes[offset + at] = text.charCodeAt(at) & 0xff
      return count
    }
    case 'hex': {
      const pairs = Math.min(text.length >> 1, capacity)
      for (let at = 0; at < pairs; at++) {
        const high = HEX_VALUE[text.charCodeAt(at * 2) & 0xff]!
        const low = HEX_VALUE[text.charCodeAt(at * 2 + 1) & 0xff]!
        if (high < 0 || low < 0) return at
        bytes[offset + at] = (high << 4) | low
      }
      return pairs
    }
    case 'base64':
    case 'base64url':
      return base64Decode(text, bytes, offset, capacity)
  }
}

/** The bytes Node makes of `text` in `encoding`: what `Buffer.from(text, encoding)` holds. */
export function encodeString (text: string, encoding: Encoding): Uint8Array {
  if (encoding === 'utf8') return textEncoder.encode(text)
  const room = encoding === 'ucs2' ? text.length * 2 : encoding === 'hex' ? text.length >> 1 : encoding === 'base64' || encoding === 'base64url' ? Math.ceil(text.length * 3 / 4) + 3 : text.length
  const bytes = new Uint8Array(room)
  return subarrayOf(bytes, 0, writeEncoded(bytes, encoding, text, 0, room))
}

/** `Buffer.byteLength` for a string: Node's estimate, which for base64 reads the padding and not the characters between. */
export function encodedLength (text: string, encoding: Encoding): number {
  switch (encoding) {
    case 'utf8': return utf8ByteLength(text)
    case 'ucs2': return text.length * 2
    case 'latin1':
    case 'ascii': return text.length
    case 'hex': return text.length >>> 1
    case 'base64':
    case 'base64url': {
      let count = text.length
      if (text.charCodeAt(count - 1) === 0x3d) count--
      if (count > 1 && text.charCodeAt(count - 1) === 0x3d) count--
      return (count * 3) >>> 2
    }
  }
}

// ---- reading ----

/** The text of `bytes[start, end)` in `encoding`, as Node's `<encoding>Slice` reads it. */
export function decodeBytes (bytes: Uint8Array, encoding: Encoding, start: number, end: number): string {
  switch (encoding) {
    case 'utf8': return utf8Decoder.decode(unshared(subarrayOf(bytes, start, end)))
    case 'ucs2': {
      const units = (end - start) >> 1
      let out = ''
      for (let at = 0; at < units; at += 4096) {
        const piece: number[] = []
        for (let unit = at; unit < Math.min(at + 4096, units); unit++) piece.push(bytes[start + unit * 2]! | (bytes[start + unit * 2 + 1]! << 8))
        out += String.fromCharCode(...piece)
      }
      return out
    }
    case 'latin1': return unitsToString(bytes, start, end, 0xff)
    case 'ascii': return unitsToString(bytes, start, end, 0x7f)
    case 'hex': {
      let out = ''
      for (let at = start; at < end; at++) out += HEX_DIGITS[bytes[at]! >> 4]! + HEX_DIGITS[bytes[at]! & 15]!
      return out
    }
    case 'base64': return base64Encode(bytes, start, end, STANDARD, true)
    case 'base64url': return base64Encode(bytes, start, end, URL_SAFE, false)
  }
}
