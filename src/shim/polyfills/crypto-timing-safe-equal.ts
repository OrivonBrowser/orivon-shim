// `crypto.timingSafeEqual(a, b)`: Node's argument checks and errors, and a comparison that reads every byte of both
// whatever they hold. A page has no constant-time guarantee (the engine may compile the loop to anything), so this is the
// comparison with no early exit and no branch on a byte, which is the best JavaScript can do.

import { codedError } from '../node-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'

const KINDS = 'must be an instance of ArrayBuffer, Buffer, TypedArray, or DataView.'

/** The bytes of an `ArrayBuffer` or a view over one, or the TypeError Node throws, which has no `Received` part. */
function bytesOfArgument (value: unknown, name: 'buf1' | 'buf2'): Uint8Array {
  if (isAnyArrayBuffer(value)) return new Uint8Array(value as ArrayBufferLike)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" argument ${KINDS}`)
}

// Rest parameters: Node's function takes its arguments from the binding, so `length` is 0.
export function timingSafeEqual (...[buf1, buf2]: [buf1: ArrayBuffer | ArrayBufferView, buf2: ArrayBuffer | ArrayBufferView]): boolean {
  const left = bytesOfArgument(buf1, 'buf1')
  const right = bytesOfArgument(buf2, 'buf2')
  if (left.length !== right.length) {
    throw codedError(RangeError, 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH', 'Input buffers must have the same byte length')
  }
  let difference = 0
  for (let at = 0; at < left.length; at++) difference |= (left[at] as number) ^ (right[at] as number)
  return difference === 0
}
