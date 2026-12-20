// `crypto.hash(algorithm, input[, options])`, Node 24's one-shot digest: its argument checks and errors, over the
// page's `createHash`, so it computes the digests `createHash` does, as slowly. An algorithm `createHash` lacks (the SHA-3
// family, the SHAKE functions, BLAKE2, `sha512-256`) is refused in the words Node uses for a name it does not know.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { inspectedString, invalidArgType, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { encodeKnown, isEncodingName } from './crypto-bytes.js'

const OUTPUT_LENGTH_MAX = 0xFFFF_FFFF

interface HashOptions { outputEncoding?: string | null, outputLength?: number }

/** `The argument 'outputEncoding' is invalid. Received 'x'`: the way Node words a string of a wrong value, cut at 128 characters. */
function invalidEncodingValue (value: string): TypeError & { code: string } {
  let shown = inspectedString(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'outputEncoding' is invalid. Received ${shown}`)
}

/** The encoding the digest comes out in: Node's names for a string encoding, case blind, and `buffer` for the bytes. */
function outputEncodingOf (given: unknown): string {
  if (given === undefined || given === null) return 'hex'
  if (given === 'hex') return 'hex'
  if (typeof given !== 'string') throw invalidArgType('outputEncoding', 'of type string', given)
  if (given === '') return 'utf8'
  if (isEncodingName(given)) return given
  if (given.toLowerCase() === 'buffer') return 'buffer'
  throw invalidEncodingValue(given)
}

/** Node's `validateUint32`: a number, an integer, within 0 to 2^32 - 1. */
function checkOutputLength (value: unknown): number {
  if (typeof value !== 'number') throw invalidArgType('outputLength', 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError('outputLength', 'an integer', value)
  if (value < 0 || value > OUTPUT_LENGTH_MAX) throw outOfRangeError('outputLength', `>= 0 && <= ${String(OUTPUT_LENGTH_MAX)}`, value)
  return value
}

export function hash (algorithm: string, input: string | ArrayBufferView, options?: string | HashOptions): string | Buffer {
  if (typeof algorithm !== 'string') throw invalidArgType('algorithm', 'of type string', algorithm)
  if (typeof input !== 'string' && !ArrayBuffer.isView(input)) {
    throw invalidArgType('input', 'of type string or an instance of Buffer, TypedArray, or DataView', input)
  }
  let encodingGiven: unknown = options
  let lengthGiven: unknown
  if (typeof options !== 'string' && options !== undefined) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
    encodingGiven = options.outputEncoding
    lengthGiven = options.outputLength
  }
  const encoding = outputEncodingOf(encodingGiven)
  const outputLength = lengthGiven === undefined ? undefined : checkOutputLength(lengthGiven)

  let hasher: ReturnType<typeof cryptoBrowserify.createHash>
  try {
    hasher = cryptoBrowserify.createHash(algorithm)
  } catch {
    throw new Error(`Digest method ${algorithm} is not supported`)
  }
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input.buffer as ArrayBuffer, input.byteOffset, input.byteLength)
  const digest = hasher.update(bytes).digest()
  // None of the algorithms createHash has takes a length of its own: the one it gives is the only one.
  if (outputLength !== undefined && outputLength !== digest.length) {
    throw new Error(`Output length ${String(outputLength)} is invalid for ${algorithm}, which does not support XOF`)
  }
  return encodeKnown(digest, encoding)
}
