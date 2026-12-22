// `crypto.randomFill` and `randomFillSync`, from Node 24.11.1's lib/internal/crypto/random.js (MIT): any view or
// `ArrayBuffer`, `offset` and `size` counted in the view's elements, filled from `getRandomValues` 64 KiB at a time.
// `randomfill`, which `crypto-browserify` carries, fills a `Uint8Array` only.

import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { validateFunction } from './crypto-kdf-args.js'
import { validateNumber } from './events-validate.js'

/** `kMaxPossibleLength` in Node: the smaller of the longest `Buffer` and the longest a signed 32-bit number counts. */
const MAX_LENGTH = 2 ** 31 - 1
/** The most `getRandomValues` fills in one call. */
const QUOTA = 65536

type Target = ArrayBufferView | ArrayBufferLike
type Callback = (error: Error | null, buffer: Target) => void

function checkTarget (buffer: unknown): asserts buffer is Target {
  if (!isAnyArrayBuffer(buffer) && !ArrayBuffer.isView(buffer)) throw invalidArgType('buf', 'an instance of ArrayBuffer or ArrayBufferView', buffer)
}

const byteLengthOf = (buffer: Target): number => (buffer as { byteLength: number }).byteLength
const elementSize = (buffer: Target): number => (buffer as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1

function checkOffset (offset: unknown, element: number, length: number): number {
  validateNumber(offset, 'offset')
  const bytes = (offset as number) * element
  const most = Math.min(length, MAX_LENGTH)
  if (Number.isNaN(bytes) || bytes > most || bytes < 0) throw outOfRangeError('offset', `>= 0 && <= ${String(most)}`, bytes)
  return bytes >>> 0
}

function checkSize (size: unknown, element: number, offset: number, length: number): number {
  validateNumber(size, 'size')
  const bytes = (size as number) * element
  if (Number.isNaN(bytes) || bytes > MAX_LENGTH || bytes < 0) throw outOfRangeError('size', `>= 0 && <= ${String(MAX_LENGTH)}`, bytes)
  if (bytes + offset > length) throw outOfRangeError('size + offset', `<= ${String(length)}`, bytes + offset)
  return bytes >>> 0
}

/** The bytes of `buffer` from `offset`, `size` of them, filled. A shared buffer is filled through a copy, which the platform requires. */
function fill (buffer: Target, offset: number, size: number): void {
  const view = ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset + offset, size) : new Uint8Array(buffer, offset, size)
  const shared = typeof SharedArrayBuffer === 'function' && view.buffer instanceof SharedArrayBuffer
  for (let at = 0; at < size; at += QUOTA) {
    const part = view.subarray(at, at + QUOTA)
    if (shared) part.set(globalThis.crypto.getRandomValues(new Uint8Array(part.length)))
    else globalThis.crypto.getRandomValues(part as Uint8Array<ArrayBuffer>)
  }
}

export function randomFillSync<T extends Target> (buffer: T, offset: unknown = 0, size?: unknown): T {
  checkTarget(buffer)
  const element = elementSize(buffer)
  const length = byteLengthOf(buffer)
  const start = checkOffset(offset, element, length)
  const count = size === undefined ? length - start : checkSize(size, element, start, length)
  if (count > 0) fill(buffer, start, count)
  return buffer
}

export function randomFill (buffer: Target, offset?: unknown, size?: unknown, callback?: unknown): void {
  checkTarget(buffer)
  const element = elementSize(buffer)
  let done = callback
  let from = offset
  let count = size
  // With no `offset` or `size`, Node reads the size from `buf.length`, which an `ArrayBuffer` and a `DataView` lack.
  if (typeof offset === 'function') {
    done = offset
    from = 0
    count = (buffer as { length?: number }).length
  } else if (typeof size === 'function') {
    done = size
    const elements = (buffer as { length?: number }).length
    count = elements === undefined ? undefined : elements - (offset as number)
  }
  validateFunction(done, 'callback')
  const length = byteLengthOf(buffer)
  const start = checkOffset(from, element, length)
  const bytes = count === undefined ? length - start : checkSize(count, element, start, length)
  if (bytes > 0) fill(buffer, start, bytes)
  queueFromEventLoop(() => { (done as Callback)(null, buffer) })
}
