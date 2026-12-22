// The byte and encoding rules `crypto` calls share, as Node's internal/crypto/util states them: a key or a datum comes
// in as a string (read in an encoding) or as binary data, and goes out as a `Buffer` or as a string in an encoding.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'

/** `Unknown encoding: x`, as Node's `Buffer` words it for a name it has no codec for. */
export function unknownEncoding (encoding: unknown): TypeError & { code: string } {
  return codedError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${encoding as string}`)
}

type PackageEncoding = 'utf8' | 'utf16le' | 'latin1' | 'base64' | 'hex' | 'ascii'

/** The encoding names Node's `Buffer` takes, case blind, folded onto the page's `buffer` package's names; `base64url` stands as itself. */
function encodingName (encoding: unknown): PackageEncoding | 'base64url' | undefined {
  if (typeof encoding !== 'string') return undefined
  switch (encoding.toLowerCase()) {
    case 'utf8': case 'utf-8': return 'utf8'
    case 'ucs2': case 'ucs-2': case 'utf16le': case 'utf-16le': return 'utf16le'
    case 'latin1': case 'binary': return 'latin1'
    case 'base64': return 'base64'
    case 'base64url': return 'base64url'
    case 'hex': return 'hex'
    case 'ascii': return 'ascii'
    default: return undefined
  }
}

/** Whether Node's `Buffer` takes this name as an encoding, as `normalizeEncoding` of Node's util answers. */
export function isEncodingName (encoding: unknown): boolean {
  return encodingName(encoding) !== undefined
}

/** The page's `buffer` package has no base64url: it is base64 with the URL alphabet and without padding. */
function fromBase64Url (text: string): Buffer {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function toBase64Url (bytes: Buffer): string {
  return bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** What `Buffer.from(text, encoding)` makes: no encoding, or an empty one, is UTF-8, and a name with no codec is refused. */
function bufferFromText (text: string, encoding: unknown): Buffer {
  if (typeof encoding !== 'string' || encoding.length === 0) return Buffer.from(text, 'utf8')
  const name = encodingName(encoding)
  if (name === undefined) throw unknownEncoding(encoding)
  return name === 'base64url' ? fromBase64Url(text) : Buffer.from(text, name)
}

/** What `buffer.toString(encoding)` makes, a name with no codec refused as `Buffer` refuses it. */
function bufferToText (bytes: Buffer, encoding: unknown): string {
  const name = encodingName(encoding)
  if (name === undefined) throw unknownEncoding(encoding)
  return name === 'base64url' ? toBase64Url(bytes) : bytes.toString(name)
}

/** The bytes of a string (in `encoding`; `'buffer'` and no encoding are UTF-8), an `ArrayBuffer` or a view, and the argument error Node throws for anything else. */
export function bytesOf (value: unknown, name: string, encoding?: unknown): Uint8Array {
  if (typeof value === 'string') return bufferFromText(value, encoding === 'buffer' ? 'utf8' : encoding)
  // A view is asked for first: the ArrayBuffer check of the page answers no by throwing, which costs microseconds a call.
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (isAnyArrayBuffer(value)) return new Uint8Array(value as ArrayBufferLike)
  throw invalidArgType(name, 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView', value)
}

/** A `Buffer` of a copy of `bytes`, or its text in `encoding` when one is given: no encoding and `'buffer'` mean the `Buffer`. */
export function encodeBytes (bytes: Uint8Array, encoding?: unknown): Buffer | string {
  const buffer = Buffer.from(bytes)
  if (!encoding || encoding === 'buffer') return buffer
  return bufferToText(buffer, encoding)
}

/** `bytes` as text in a named encoding, which `crypto.hash` and `crypto.createHash` take in Node's own spelling (`BUFFER` among them). */
export function encodeKnown (bytes: Uint8Array, encoding: string): Buffer | string {
  const buffer = Buffer.from(bytes)
  return encoding === 'buffer' ? buffer : bufferToText(buffer, encoding)
}
