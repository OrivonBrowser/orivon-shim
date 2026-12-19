// What `FileHandle#read` and `FileHandle#write` make of the arguments they are given, in Node 24's own order and words
// (lib/internal/fs/promises.js). They take the forms `fs.read` and `fs.write` take (io-arguments.ts holds those checks and this
// file shares them) but read them by what each argument is, not by how many there are: `read()`, `read(options)`,
// `read(buffer[, offset[, length[, position]]])`, `read(buffer, options)`, and `write(buffer[, offset[, length[, position]]])`,
// `write(buffer, options)` and `write(string[, position[, encoding]])`. The call itself is in handle.ts, so a handle cannot read
// its arguments differently from how its callback twin does.

import { Buffer } from 'buffer'
import { encode } from '../encoding.js'
import { invalidType, invalidValue, validateBuffer, validateEncodingOfData, validateInteger, validateObject, bytesOfView } from './arguments.js'
import { defaultBuffer, fieldsOf, readPosition, validateOffsetLengthRead, validateOffsetLengthWrite, type ReadPosition } from './io-arguments.js'

export interface HandleRead {
  /** The buffer as the caller gave it (or the one made for it): what the call answers. */
  readonly buffer: ArrayBufferView
  /** The bytes of `buffer`, to read into at `offset` for `length`. */
  readonly bytes: Uint8Array
  readonly offset: number
  /** 0 when there is nothing to read: the call answers 0 and asks nobody. */
  readonly length: number
  readonly position: ReadPosition
}

/** Node's `fh.read` arguments: `args` is what the call was given, in the order it was given it. */
export function handleReadArguments (args: readonly unknown[]): HandleRead {
  let buffer = args[0]
  let offset = args[1]
  let length = args[2]
  let position = args[3]
  if (!ArrayBuffer.isView(buffer)) {
    if (buffer !== undefined) validateObject(buffer, 'options', true)
    const given = fieldsOf(buffer) as { buffer?: unknown, offset?: unknown, length?: unknown, position?: unknown }
    buffer = given.buffer === undefined ? defaultBuffer() : given.buffer
    offset = given.offset === undefined ? 0 : given.offset
    length = given.length === undefined ? ((buffer as ArrayBufferView | null)?.byteLength as number) - (offset as number) : given.length
    position = given.position === undefined ? null : given.position
    validateBuffer(buffer)
  }
  const view = buffer as ArrayBufferView
  if (offset !== null && typeof offset === 'object') {
    const given = offset as { offset?: unknown, length?: unknown, position?: unknown }
    offset = given.offset === undefined ? 0 : given.offset
    length = given.length === undefined ? view.byteLength - (offset as number) : given.length
    position = given.position === undefined ? null : given.position
  }
  if (offset === undefined || offset === null) offset = 0
  else validateInteger(offset, 'offset', 0)
  length ??= view.byteLength - (offset as number)
  const bytes = bytesOfView(view)
  if (length === 0) return { buffer: view, bytes, offset: offset as number, length: 0, position: null }
  if (view.byteLength === 0) throw invalidValue('buffer', view, 'is empty and cannot be written')
  validateInteger(length, 'length')
  validateOffsetLengthRead(offset as number, length, view.byteLength)
  return { buffer: view, bytes, offset: offset as number, length, position: readPosition(position, length) }
}

export interface HandleWrite {
  /** What the caller gave: the buffer, or the string, which the call answers. */
  readonly given: ArrayBufferView | string
  readonly bytes: Uint8Array
  readonly offset: number
  readonly length: number
  /** A file position, or `null` for where the descriptor is. */
  readonly position: number | null
}

/** A position as Node's write takes it: a whole number from 0 is one, and anything else (a negative one, a fraction, a bigint, a string) means where the descriptor is. */
function writePosition (position: unknown): number | null {
  return typeof position === 'number' && Number.isInteger(position) && position >= 0 ? position : null
}

/** The encoding of a string write: the one named, `utf8` for anything Node's own table does not hold. */
function writeEncoding (encoding: unknown): string {
  if (typeof encoding !== 'string') return 'utf8'
  return Buffer.isEncoding(encoding) || encoding.toLowerCase() === 'base64url' ? encoding : 'utf8'
}

/** Node's `fh.write` arguments: `args` is what the call was given, in the order it was given it. */
export function handleWriteArguments (args: readonly unknown[]): HandleWrite {
  const given = args[0]
  let offset = args[1]
  let length = args[2]
  let position = args[3]
  if ((given as { byteLength?: unknown } | null | undefined)?.byteLength === 0) return { given: given as ArrayBufferView, bytes: new Uint8Array(0), offset: 0, length: 0, position: null }
  if (ArrayBuffer.isView(given)) {
    if (typeof offset === 'object') {
      const fields = fieldsOf(offset) as { offset?: unknown, length?: unknown, position?: unknown }
      offset = fields.offset === undefined ? 0 : fields.offset
      length = fields.length === undefined ? given.byteLength - (offset as number) : fields.length
      position = fields.position === undefined ? null : fields.position
    }
    if (offset === undefined || offset === null) offset = 0
    else validateInteger(offset, 'offset', 0)
    if (typeof length !== 'number') length = given.byteLength - (offset as number)
    validateOffsetLengthWrite(offset as number, length as number, given.byteLength)
    return { given, bytes: bytesOfView(given), offset: offset as number, length: length as number, position: writePosition(position) }
  }
  if (typeof given !== 'string') throw invalidType('buffer', 'of type string or an instance of Buffer, TypedArray, or DataView', given)
  validateEncodingOfData(given, length)
  const bytes = encode(given, writeEncoding(length))
  return { given, bytes, offset: 0, length: bytes.length, position: writePosition(offset) }
}
