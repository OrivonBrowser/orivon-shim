// `zlib.crc32(data, value = 0)`: the CRC-32 of the UTF-8 bytes of a string or of the bytes a view covers, continued
// from `value` as Node's is (`crc32(b, crc32(a)) === crc32(a + b)`), with the checks Node makes first and its
// messages. Sliced eight bytes at a time over tables made on first use.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'

/** Eight tables of 256 entries: the byte table of the reflected polynomial 0xEDB88320, then the table of a byte followed by one to seven zero bytes. */
let tables: Uint32Array | undefined

function crcTables (): Uint32Array {
  if (tables !== undefined) return tables
  const made = new Uint32Array(8 * 256)
  for (let byte = 0; byte < 256; byte++) {
    let crc = byte
    for (let bit = 0; bit < 8; bit++) crc = (crc & 1) === 1 ? 0xEDB88320 ^ (crc >>> 1) : crc >>> 1
    made[byte] = crc
  }
  for (let byte = 0; byte < 256; byte++) {
    let crc = made[byte]!
    for (let table = 1; table < 8; table++) {
      crc = made[crc & 0xff]! ^ (crc >>> 8)
      made[table * 256 + byte] = crc
    }
  }
  tables = made
  return made
}

/** The CRC-32 of `bytes`, continued from the CRC-32 `value` of the bytes before them. */
function update (value: number, bytes: Uint8Array): number {
  const t = crcTables()
  let crc = ~value
  let at = 0
  for (const end = bytes.length - 7; at < end; at += 8) {
    const low = crc ^ (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24))
    crc = t[7 * 256 + (low & 0xff)]! ^ t[6 * 256 + ((low >>> 8) & 0xff)]! ^ t[5 * 256 + ((low >>> 16) & 0xff)]! ^ t[4 * 256 + (low >>> 24)]! ^
      t[3 * 256 + bytes[at + 4]!]! ^ t[2 * 256 + bytes[at + 5]!]! ^ t[256 + bytes[at + 6]!]! ^ t[bytes[at + 7]!]!
  }
  for (; at < bytes.length; at++) crc = t[(crc ^ bytes[at]!) & 0xff]! ^ (crc >>> 8)
  return ~crc >>> 0
}

const NO_BYTES = new Uint8Array(0)

/**
 * The bytes a view covers now, as Node reads them: a view over a resizable buffer that has shrunk past its end, and
 * a DataView that does so (its `byteLength` throws), cover none. Undefined for a view whose buffer is detached.
 */
function bytesOf (view: ArrayBufferView): Uint8Array | undefined {
  const buffer = view.buffer as ArrayBufferLike & { detached?: boolean }
  if (buffer.detached === true) return undefined
  let length = 0
  try {
    length = view.byteLength
  } catch {
    // An out-of-bounds DataView.
  }
  return length === 0 ? NO_BYTES : new Uint8Array(buffer, view.byteOffset, length)
}

/** Node's `validateUint32(value, 'value')`: a number, an integer, in 0 to 2^32 - 1. */
function checkedValue (value: unknown): number {
  if (typeof value !== 'number') throw invalidArgType('value', 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError('value', 'an integer', value)
  if (value < 0 || value > 0xFFFFFFFF) throw outOfRangeError('value', '>= 0 && <= 4294967295', value)
  return value
}

export function crc32 (data: unknown, value: unknown = 0): number {
  if (typeof data !== 'string' && !ArrayBuffer.isView(data)) {
    throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  }
  const start = checkedValue(value)
  // A detached buffer has no memory to read: Node answers 0, not `value`, as it does for no bytes at all.
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : bytesOf(data)
  // `-0` is an integer in range: Node's own check lets it through to a native assertion that ends the process, so it is 0 here.
  return bytes === undefined ? 0 : update(start >>> 0, bytes)
}
// A bundle renames a function that shares its name with another module's: Node's keeps `crc32`.
Object.defineProperty(crc32, 'name', { value: 'crc32', configurable: true })
