// Node's Buffer, put on the `buffer` package's class: every static and prototype method of Node 24's `lib/buffer.js`,
// with its argument checks, its error codes and messages, the 8 KiB allocation pool, the seven encodings (base64url
// among them) and the `<encoding>Slice` and `<encoding>Write` methods. The package keeps the parts that make it
// the class pages already hold (`_isBuffer`, `isBuffer`, `TYPED_ARRAY_SUPPORT`) and its prototype, so an instance made
// before this ran, in a page or a frame, is the same kind of object as one made after. The call form `Buffer(...)` is
// buffer-call.ts's.
//
// Portions follow Node.js's lib/buffer.js, MIT licence, Copyright Joyent, Inc. and other Node contributors. What Node
// takes from its native binding (the search, the compare, the fill, the copy) is plain JavaScript here.

import { decodeBytes, encodedLength, encodeString, encodingOf, utf8ByteLength, writeEncoded, type Encoding } from './buffer-encodings.js'
import {
  indexOutOfRange, inspectLite, invalidArgType, invalidArgValue, invalidBufferSize, notABuffer, notAString, outOfBounds, outOfRange,
  unknownEncoding, validateArray, validateBuffer, validateInteger, validateNumber, validateString
} from './buffer-errors.js'
import { installNumberMethods, named } from './buffer-numbers.js'
import { mirrorStatics, nodeBufferClass } from './buffer-call.js'
import { markAsUntransferable } from '../untransferable.js'
import { codedError } from '../node-errors.js'

/** What `buffer.constants.MAX_LENGTH` and `kMaxLength` read: 2^53 - 1, as Node 24's. */
export const K_MAX_LENGTH = 9007199254740991
/** What `buffer.constants.MAX_STRING_LENGTH` and `kStringMaxLength` read: V8's longest string on a 64-bit build. */
export const K_STRING_MAX_LENGTH = 536870888

/** The classes this has been done to. */
const installed = new WeakSet<object>()

/** The typed array's own `fill` and `subarray`, which the Buffer prototype replaces and its methods must not call back into. */
const typedFill = Uint8Array.prototype.fill
const typedSubarray = Uint8Array.prototype.subarray

type AnyFunction = (...args: any[]) => any
type BufferValue = Uint8Array & { [name: string]: any }

/** The class the package exports, as far as installing Node's members on it needs. */
export interface BufferClassLike {
  prototype: object
  poolSize: number
  [name: string]: any
}

/** `buffer.INSPECT_MAX_BYTES`: the byte count after which `<Buffer ...>` stops listing bytes, one value for every class installed here. */
let inspectMaxBytes = 50

export function getInspectMaxBytes (): number {
  return inspectMaxBytes
}

/** What `buffer.INSPECT_MAX_BYTES = value` does once the `buffer` module has checked `value`. Whichever install came first, the next `inspect` follows it. */
export function setInspectMaxBytes (value: number): void {
  inspectMaxBytes = value
}

// ---- brand checks that hold across realms ----

const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)!.get as () => string | undefined
const arrayBufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get as () => number
const sharedArrayBufferLength = typeof SharedArrayBuffer === 'undefined' ? undefined : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')!.get as () => number

function brand (getter: (() => unknown) | undefined, value: unknown): boolean {
  if (getter === undefined) return false
  try { getter.call(value); return true } catch { return false }
}

function isAnyArrayBuffer (value: unknown): value is ArrayBuffer | SharedArrayBuffer {
  // A view and an array are never an ArrayBuffer, and they are what nearly every call passes: the brand getter throws for
  // anything else, which costs microseconds, so only a value that could still be one is asked.
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value) || Array.isArray(value)) return false
  return brand(arrayBufferLength, value) || brand(sharedArrayBufferLength, value)
}

function isUint8Array (value: unknown): value is Uint8Array {
  return typeof value === 'object' && value !== null && typedArrayTag.call(value as object) === 'Uint8Array'
}

function isTypedArray (value: unknown): boolean {
  return typeof value === 'object' && value !== null && typedArrayTag.call(value as object) !== undefined
}

/** The bytes of any view, as a `Uint8Array` over the same memory. */
function bytesOf (view: ArrayBufferView): Uint8Array {
  return isUint8Array(view) ? view : new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
}

// ---- what the native binding answers ----

/** `ToInteger` the way V8's `IntegerValue` takes it: NaN is 0 and the infinities are the largest integers. */
function integerValue (value: unknown): number {
  const number = +(value as number)
  return Number.isNaN(number) ? 0 : Math.trunc(number)
}

/** `ParseArrayIndex`: the default for `undefined`, else the integer, refused below zero. */
function parseIndex (value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  const index = integerValue(value)
  if (index < 0) throw indexOutOfRange()
  return index
}

function compareBytes (a: Uint8Array, b: Uint8Array): number {
  const common = Math.min(a.length, b.length)
  for (let at = 0; at < common; at++) {
    if (a[at] !== b[at]) return a[at]! < b[at]! ? -1 : 1
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1
}

/** Node's `IndexOfOffset`: where a search of `length` bytes for a needle of `needleLength` starts, or -1 for no place. */
function searchStart (length: number, offset: number, needleLength: number, forward: boolean): number {
  if (offset < 0) {
    if (offset + length >= 0) return length + offset
    return forward || needleLength === 0 ? 0 : -1
  }
  if (offset + needleLength <= length) return offset
  if (needleLength === 0) return length
  return forward ? -1 : length - 1
}

/** The first (forward) or last (backward) index in `units` where `needle` starts at or after (before) `start`, or `length` for none. */
function searchUnits (read: (index: number) => number, length: number, needle: (index: number) => number, needleLength: number, start: number, forward: boolean): number {
  if (length < needleLength) return length
  const last = length - needleLength
  const matches = (at: number): boolean => {
    for (let k = 0; k < needleLength; k++) if (read(at + k) !== needle(k)) return false
    return true
  }
  if (forward) {
    for (let at = start; at <= last; at++) if (matches(at)) return at
  } else {
    for (let at = Math.min(start, last); at >= 0; at--) if (matches(at)) return at
  }
  return length
}

/**
 * `IndexOfString` and `IndexOfBuffer` of Node's binding. A search of UTF-16 text for a string sees only the whole
 * units of the buffer (`wholeUnits`); a search for a buffer sees every byte, so a miss there answers the unit boundary
 * below an odd length where a match would be -1.
 */
function searchBytes (hay: Uint8Array, needle: Uint8Array, offset: number, encoding: Encoding | undefined, forward: boolean, wholeUnits: boolean): number {
  const length = encoding === 'ucs2' && wholeUnits ? hay.length & ~1 : hay.length
  const start = searchStart(length, offset, needle.length, forward)
  if (needle.length === 0) return start
  if (length === 0 || start <= -1) return -1
  if ((forward && needle.length + start > length) || needle.length > length) return -1
  if (encoding === 'ucs2') {
    if (length < 2 || needle.length < 2) return -1
    const found = searchUnits((at) => hay[at * 2]! | (hay[at * 2 + 1]! << 8), length >> 1, (at) => needle[at * 2]! | (needle[at * 2 + 1]! << 8), needle.length >> 1, start >> 1, forward) * 2
    return found === length ? -1 : found
  }
  const found = searchUnits((at) => hay[at]!, length, (at) => needle[at]!, needle.length, start, forward)
  return found === length ? -1 : found
}

function searchNumber (hay: Uint8Array, needle: number, offset: number, forward: boolean): number {
  const start = searchStart(hay.length, offset, 1, forward)
  if (start <= -1 || hay.length === 0) return -1
  const byte = needle & 255
  if (forward) {
    for (let at = start; at < hay.length; at++) if (hay[at] === byte) return at
  } else {
    for (let at = start; at >= 0; at--) if (hay[at] === byte) return at
  }
  return -1
}

/** What the native `fill` answers: 0 for filled, -1 when the value has no bytes, -2 for a range outside the buffer. */
function nativeFill (buf: Uint8Array, value: unknown, start: number, end: number, encoding: unknown): number {
  const fillLength = end - start
  if (start > end || fillLength + start > buf.length) return -2
  let pattern: Uint8Array
  if (ArrayBuffer.isView(value)) {
    pattern = bytesOf(value)
  } else if (typeof value !== 'string') {
    typedFill.call(buf, (+(value as number) >>> 0) & 255, start, end)
    return 0
  } else {
    const enc = encoding === undefined ? 'utf8' : encodingOf(encoding) ?? 'utf8'
    pattern = encodeString(value, enc)
  }
  const used = Math.min(pattern.length, fillLength)
  if (used === 0 && pattern.length === 0) return -1
  buf.set(typedSubarray.call(pattern, 0, used), start)
  if (used >= fillLength) return 0
  // Repeat what is written until the range is full, doubling the copy each time.
  let filled = used
  while (filled < fillLength) {
    const piece = Math.min(filled, fillLength - filled)
    buf.copyWithin(start + filled, start, start + piece)
    filled += piece
  }
  return 0
}

// ---- the encodings by name ----

const SLICE_NAMES: Record<Encoding, string> = {
  utf8: 'utf8Slice', ucs2: 'ucs2Slice', latin1: 'latin1Slice', ascii: 'asciiSlice', base64: 'base64Slice', base64url: 'base64urlSlice', hex: 'hexSlice'
}
const WRITE_NAMES: Record<Encoding, string> = {
  utf8: 'utf8Write', ucs2: 'ucs2Write', latin1: 'latin1Write', ascii: 'asciiWrite', base64: 'base64Write', base64url: 'base64urlWrite', hex: 'hexWrite'
}

/** `normalizeEncoding` of internal/util: `undefined` and `null` and the empty string are UTF-8, anything not a name is `undefined`. */
function normalizeEncoding (value: unknown): Encoding | undefined {
  if (value == null || value === '') return 'utf8'
  return typeof value === 'string' ? encodingOf(value) : undefined
}

/** The length of the string `count` bytes read as under `encoding`, where the bytes settle it: UTF-8's is at most `count`. */
function textLength (count: number, encoding: Encoding): number {
  switch (encoding) {
    case 'ucs2': return count >> 1
    case 'hex': return count * 2
    case 'base64': return Math.ceil(count / 3) * 4
    case 'base64url': return Math.ceil(count * 4 / 3)
    default: return count
  }
}

const stringTooLong = (): Error => codedError(Error, 'ERR_STRING_TOO_LONG', `Cannot create a string longer than 0x${K_STRING_MAX_LENGTH.toString(16)} characters`)

function decodeString (bytes: Uint8Array, encoding: Encoding, start: number, end: number): string {
  const length = textLength(end - start, encoding)
  if (length <= K_STRING_MAX_LENGTH) return decodeBytes(bytes, encoding, start, end)
  if (encoding !== 'utf8') throw stringTooLong()
  // More bytes than the longest string may still decode to a string that fits.
  try {
    return decodeBytes(bytes, encoding, start, end)
  } catch {
    throw stringTooLong()
  }
}

function sliceMethod (encoding: Encoding): AnyFunction {
  return named(function (this: unknown, ...[start, end]: unknown[]): string {
    if (!ArrayBuffer.isView(this)) throw notABuffer()
    const bytes = bytesOf(this)
    if (bytes.length === 0) return ''
    const from = parseIndex(start, 0)
    let to = parseIndex(end, bytes.length)
    if (to < from) to = from
    if (to > bytes.length) throw indexOutOfRange()
    return decodeString(bytes, encoding, from, to)
  }, SLICE_NAMES[encoding])
}

function writeMethod (encoding: Encoding): AnyFunction {
  // Like the native function it stands for, it declares no parameter: its `length` is 0.
  const native = function (this: unknown, ...[string, offset, length]: unknown[]): number {
    if (!ArrayBuffer.isView(this)) throw notABuffer()
    const bytes = bytesOf(this)
    if (typeof string !== 'string') throw notAString()
    const at = parseIndex(offset, 0)
    if (at > bytes.length) throw outOfBounds('offset')
    const room = Math.min(bytes.length - at, parseIndex(length, bytes.length - at))
    return room === 0 ? 0 : writeEncoded(bytes, encoding, string, at, room)
  }
  if (encoding !== 'utf8' && encoding !== 'ascii' && encoding !== 'latin1') return named(native, WRITE_NAMES[encoding])
  // These three are wrapped in JavaScript that checks the offset and length against the buffer first.
  return named(function (this: ArrayBufferView, string: unknown, offset: any = 0, length: any = this.byteLength - offset): number {
    if (offset < 0 || offset > this.byteLength) throw outOfBounds('offset')
    if (length < 0 || length > this.byteLength - offset) throw outOfBounds('length')
    return native.call(this, string, offset, length)
  }, WRITE_NAMES[encoding])
}

/** Puts Node's Buffer on `BufferClass` and its prototype. Once for each class: a second call does nothing. */
export function installNodeBuffer (PackageClass: BufferClassLike): BufferClassLike {
  const BufferClass = nodeBufferClass(PackageClass)
  if (installed.has(BufferClass)) return BufferClass
  installed.add(BufferClass)
  const proto = BufferClass.prototype as Record<string | symbol, any>

  // A bundler renames the package's `function Buffer` (`Buffer2`, or a short name when it minifies), and the class prints, and names
  // itself in an error, by that name: Node's is `Buffer`, a function name's descriptor (read-only, configurable).
  Object.defineProperty(BufferClass, 'name', { value: 'Buffer', configurable: true })

  /** The class instances are made by: `Buffer.prototype` on a `Uint8Array`, as Node's `FastBuffer` is. */
  const FastBuffer = function FastBuffer (...args: unknown[]): Uint8Array {
    return Reflect.construct(Uint8Array, args, new.target ?? FastBuffer)
  } as unknown as { new (...args: unknown[]): BufferValue, prototype: object }
  FastBuffer.prototype = BufferClass.prototype

  // A species of a Buffer (what `map`, `filter` and the typed-array `slice` make) is a Buffer too.
  // orivon:locked-global -- `BufferClass` is the class `require('buffer').Buffer` hands an app, never a page global; Node defines `Buffer[Symbol.species]` as a getter that is configurable and not enumerable
  Object.defineProperty(BufferClass, Symbol.species, { enumerable: false, configurable: true, get () { return FastBuffer } })

  BufferClass.poolSize = 8 * 1024
  let poolSize: number
  let poolOffset: number
  let allocPool: ArrayBuffer
  let allocBuffer: Uint8Array

  function createUnsafeBuffer (size: number): BufferValue {
    return new FastBuffer(size)
  }

  function createPool (): void {
    poolSize = BufferClass.poolSize
    allocBuffer = createUnsafeBuffer(poolSize)
    allocPool = allocBuffer.buffer as ArrayBuffer
    // Every Buffer cut from the pool shares its memory, so a transfer of one would empty them all.
    markAsUntransferable(allocPool)
    poolOffset = 0
  }
  createPool()

  /** True when `length` more bytes do not fit the pool, or something the shim cannot see (the page's own `postMessage`, a byte stream) has detached it. */
  function poolNeeded (length: number): boolean {
    return length > (poolSize - poolOffset) || allocPool.byteLength === 0
  }

  function alignPool (): void {
    // Ensure aligned slices.
    if ((poolOffset & 0x7) !== 0) {
      poolOffset |= 0x7
      poolOffset++
    }
  }

  function validateOffset (value: unknown, name: string, min = 0, max = K_MAX_LENGTH): asserts value is number {
    validateInteger(value, name, min, max)
  }

  // ---- making buffers ----

  function allocate (size: number): BufferValue {
    if (size <= 0) return new FastBuffer()
    if (size < (BufferClass.poolSize >>> 1)) {
      if (poolNeeded(size)) createPool()
      const buffer = new FastBuffer(allocPool, poolOffset, size)
      poolOffset += size
      alignPool()
      return buffer
    }
    return createUnsafeBuffer(size)
  }

  function createFromString (string: string, encoding: Encoding, length = encodedLength(string, encoding)): BufferValue {
    const buffer = createUnsafeBuffer(length)
    const actual = writeEncoded(buffer, encoding, string, 0, length)
    return actual < length ? new FastBuffer(buffer.buffer, 0, actual) : buffer
  }

  function fromStringFast (string: string, encoding: Encoding): BufferValue {
    const maxLength = BufferClass.poolSize >>> 1
    let length = string.length // Min length
    if (length >= maxLength) return createFromString(string, encoding)
    length *= 4 // Max length (4 bytes per character)
    if (length >= maxLength) length = encodedLength(string, encoding) // Actual length
    if (length >= maxLength) return createFromString(string, encoding, length)
    if (poolNeeded(length)) createPool()
    const actual = writeEncoded(allocBuffer, encoding, string, poolOffset, length)
    const buffer = new FastBuffer(allocPool, poolOffset, actual)
    poolOffset += actual
    alignPool()
    return buffer
  }

  function fromString (string: string, encoding: unknown): BufferValue {
    let resolved: Encoding | undefined
    if (!encoding || encoding === 'utf8' || typeof encoding !== 'string') {
      resolved = 'utf8'
    } else {
      resolved = encodingOf(encoding)
      if (resolved === undefined) throw unknownEncoding(encoding)
    }
    return string.length === 0 ? new FastBuffer() : fromStringFast(string, resolved)
  }

  function fromArrayBuffer (buffer: ArrayBuffer | SharedArrayBuffer, byteOffset: unknown, length: unknown): BufferValue {
    // Convert byteOffset to integer.
    let offset: number
    if (byteOffset === undefined) {
      offset = 0
    } else {
      offset = +(byteOffset as number)
      if (Number.isNaN(offset)) offset = 0
    }
    const maxLength = buffer.byteLength - offset
    if (maxLength < 0) throw outOfBounds('offset')
    let size: number | undefined
    if (length !== undefined) {
      // Convert length to non-negative integer.
      size = +(length as number)
      if (size > 0) {
        if (size > maxLength) throw outOfBounds('length')
      } else {
        size = 0
      }
    }
    return new FastBuffer(buffer, offset, size)
  }

  function fromArrayLike (source: ArrayLike<number>): BufferValue {
    if (source.length <= 0) return new FastBuffer()
    if (source.length < (BufferClass.poolSize >>> 1)) {
      if (poolNeeded(source.length)) createPool()
      const buffer = new FastBuffer(allocPool, poolOffset, source.length)
      buffer.set(source, 0)
      poolOffset += source.length
      alignPool()
      return buffer
    }
    return new FastBuffer(source)
  }

  function fromObject (object: any): BufferValue | undefined {
    if (object.length !== undefined || isAnyArrayBuffer(object.buffer)) {
      if (typeof object.length !== 'number') return new FastBuffer()
      return fromArrayLike(object)
    }
    if (object.type === 'Buffer' && Array.isArray(object.data)) return fromArrayLike(object.data)
    return undefined
  }

  BufferClass.from = function from (value: any, encodingOrOffset?: unknown, length?: unknown): BufferValue {
    if (typeof value === 'string') return fromString(value, encodingOrOffset)
    if (typeof value === 'object' && value !== null) {
      if (isAnyArrayBuffer(value)) return fromArrayBuffer(value, encodingOrOffset, length)
      const valueOf = value.valueOf && value.valueOf()
      if (valueOf != null && valueOf !== value && (typeof valueOf === 'string' || typeof valueOf === 'object')) {
        return from(valueOf, encodingOrOffset, length)
      }
      const made = fromObject(value)
      if (made !== undefined) return made
      if (typeof value[Symbol.toPrimitive] === 'function') {
        const primitive = value[Symbol.toPrimitive]('string')
        if (typeof primitive === 'string') return fromString(primitive, encodingOrOffset)
      }
    }
    throw invalidArgType('first argument', ['string', 'Buffer', 'ArrayBuffer', 'Array', 'Array-like Object'], value)
  }

  BufferClass.copyBytesFrom = function copyBytesFrom (view: any, offset?: unknown, length?: unknown): BufferValue {
    if (!isTypedArray(view)) throw invalidArgType('view', ['TypedArray'], view)
    const viewLength: number = view.length
    if (viewLength === 0) return BufferClass.alloc(0)
    if (offset !== undefined || length !== undefined) {
      let start = 0
      if (offset !== undefined) {
        validateInteger(offset, 'offset', 0)
        if (offset >= viewLength) return BufferClass.alloc(0)
        start = offset
      }
      let end: number
      if (length !== undefined) {
        validateInteger(length, 'length', 0)
        end = start + length
      } else {
        end = viewLength
      }
      view = view.slice(start, end)
    }
    return fromArrayLike(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  }

  // Identical to the built-in %TypedArray%.of(), without the deprecated Buffer() constructor; an arrow function so
  // that it has no `prototype` and is no constructor.
  BufferClass.of = (...items: number[]): BufferValue => {
    const made = createUnsafeBuffer(items.length)
    for (let k = 0; k < items.length; k++) made[k] = items[k]!
    return made
  }
  named(BufferClass.of, 'of')

  BufferClass.alloc = function alloc (size: unknown, fill?: unknown, encoding?: unknown): BufferValue {
    validateNumber(size, 'size', 0, K_MAX_LENGTH)
    if (fill !== undefined && fill !== 0 && size > 0) {
      const buffer = createUnsafeBuffer(size)
      return underscoreFill(buffer, fill, 0, buffer.length, encoding)
    }
    return new FastBuffer(size)
  }

  BufferClass.allocUnsafe = function allocUnsafe (size: unknown): BufferValue {
    validateNumber(size, 'size', 0, K_MAX_LENGTH)
    return allocate(size)
  }

  BufferClass.allocUnsafeSlow = function allocUnsafeSlow (size: unknown): BufferValue {
    validateNumber(size, 'size', 0, K_MAX_LENGTH)
    return createUnsafeBuffer(size)
  }

  // ---- static methods ----

  BufferClass.compare = function compare (buf1: unknown, buf2: unknown): number {
    if (!isUint8Array(buf1)) throw invalidArgType('buf1', ['Buffer', 'Uint8Array'], buf1)
    if (!isUint8Array(buf2)) throw invalidArgType('buf2', ['Buffer', 'Uint8Array'], buf2)
    if (buf1 === buf2) return 0
    return compareBytes(buf1, buf2)
  }

  BufferClass.isEncoding = function isEncoding (encoding: unknown): boolean {
    return typeof encoding === 'string' && encoding.length !== 0 && normalizeEncoding(encoding) !== undefined
  }

  /** The bytes of `source[sourceStart, sourceStart + count)` copied over `target` from `targetStart`, as many as fit. */
  function copyActual (source: ArrayBufferView, target: ArrayBufferView, targetStart: number, sourceStart: number, sourceEnd: number): number {
    if (sourceEnd - sourceStart > target.byteLength - targetStart) sourceEnd = sourceStart + target.byteLength - targetStart
    let count = sourceEnd - sourceStart
    const sourceLength = source.byteLength - sourceStart
    if (count > sourceLength) count = sourceLength
    if (count <= 0) return 0
    bytesOf(target).set(typedSubarray.call(bytesOf(source), sourceStart, sourceStart + count), targetStart)
    return count
  }

  BufferClass.concat = function concat (list: unknown, length?: unknown): BufferValue {
    validateArray(list, 'list')
    if (list.length === 0) return new FastBuffer()
    if (length === undefined) {
      length = 0
      for (let i = 0; i < list.length; i++) {
        const item = list[i] as { length?: number }
        if (item.length) length = (length as number) + item.length
      }
    } else {
      validateOffset(length, 'length')
    }
    const buffer = BufferClass.allocUnsafe(length as number)
    let pos = 0
    for (let i = 0; i < list.length; i++) {
      const buf = list[i]
      if (!isUint8Array(buf)) throw invalidArgType(`list[${i}]`, ['Buffer', 'Uint8Array'], list[i])
      pos += copyActual(buf, buffer, pos, 0, buf.length)
    }
    // Zero-fill what the given `length` leaves after the bytes copied.
    if (pos < (length as number)) typedFill.call(buffer, 0, pos, length as number)
    return buffer
  }

  BufferClass.byteLength = function byteLength (string: unknown, encoding?: unknown): number {
    if (typeof string !== 'string') {
      if (ArrayBuffer.isView(string) || isAnyArrayBuffer(string)) return string.byteLength
      throw invalidArgType('string', ['string', 'Buffer', 'ArrayBuffer'], string)
    }
    const length = string.length
    if (length === 0) return 0
    if (!encoding || encoding === 'utf8') return utf8ByteLength(string)
    if (encoding === 'ascii') return length
    const resolved = encodingOf(encoding)
    if (resolved === undefined) return utf8ByteLength(string)
    return encodedLength(string, resolved)
  }

  // ---- the native slice and write methods ----

  for (const encoding of Object.keys(SLICE_NAMES) as Encoding[]) {
    proto[SLICE_NAMES[encoding]] = sliceMethod(encoding)
    proto[WRITE_NAMES[encoding]] = writeMethod(encoding)
  }

  // ---- prototype methods ----

  proto.copy = function copy (this: ArrayBufferView, target: unknown, targetStart?: unknown, sourceStart?: unknown, sourceEnd?: unknown): number {
    if (!ArrayBuffer.isView(this)) throw invalidArgType('source', ['Buffer', 'Uint8Array'], this)
    if (!ArrayBuffer.isView(target)) throw invalidArgType('target', ['Buffer', 'Uint8Array'], target)
    const toInteger = (value: unknown, fallback: number): number => {
      const number = +(value as number)
      return !Number.isNaN(number) && number >= Number.MIN_SAFE_INTEGER && number <= Number.MAX_SAFE_INTEGER ? (number % 1 === 0 ? number : Math.floor(number)) : fallback
    }
    let tStart: number
    let sStart: number
    let sEnd: number
    if (targetStart === undefined) {
      tStart = 0
    } else {
      tStart = Number.isInteger(targetStart) ? targetStart as number : toInteger(targetStart, 0)
      if (tStart < 0) throw outOfRange('targetStart', '>= 0', tStart)
    }
    if (sourceStart === undefined) {
      sStart = 0
    } else {
      sStart = Number.isInteger(sourceStart) ? sourceStart as number : toInteger(sourceStart, 0)
      if (sStart < 0 || sStart > this.byteLength) throw outOfRange('sourceStart', `>= 0 && <= ${this.byteLength}`, sStart)
    }
    if (sourceEnd === undefined) {
      sEnd = this.byteLength
    } else {
      sEnd = Number.isInteger(sourceEnd) ? sourceEnd as number : toInteger(sourceEnd, 0)
      if (sEnd < 0) throw outOfRange('sourceEnd', '>= 0', sEnd)
    }
    if (tStart >= target.byteLength || sStart >= sEnd) return 0
    return copyActual(this, target, tStart, sStart, sEnd)
  }

  // This behaves neither like String nor Uint8Array in that start and end are set to their bounds when out of range.
  proto.toString = function toString (this: BufferValue, encoding?: unknown, start?: any, end?: any): string {
    if (arguments.length === 0) return this.utf8Slice(0, this.length)
    const length = this.length
    if (start <= 0) start = 0
    else if (start >= length) return ''
    else start = Math.trunc(start) || 0
    if (end === undefined || end > length) end = length
    else end = Math.trunc(end) || 0
    if (end <= start) return ''
    if (encoding === undefined) return this.utf8Slice(start, end)
    const resolved = encodingOf(encoding)
    if (resolved === undefined) throw unknownEncoding(encoding)
    return this[SLICE_NAMES[resolved]](start, end)
  }

  proto.toLocaleString = proto.toString

  proto.equals = function equals (this: Uint8Array, otherBuffer: unknown): boolean {
    if (!isUint8Array(otherBuffer)) throw invalidArgType('otherBuffer', ['Buffer', 'Uint8Array'], otherBuffer)
    if (this === otherBuffer) return true
    const length = this.byteLength
    if (length !== otherBuffer.byteLength) return false
    return length === 0 || compareBytes(this, otherBuffer) === 0
  }

  /** The own properties of `buffer` that are not indexes, shown after its bytes, as Node lists them. */
  function extraKeys (buffer: object, showHidden: boolean): Array<string | symbol> {
    return Reflect.ownKeys(buffer).filter((key) => {
      if (typeof key === 'string' && /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 2 ** 32 - 1) return false
      return showHidden || Object.prototype.propertyIsEnumerable.call(buffer, key)
    })
  }

  const inspectSymbol = Symbol.for('nodejs.util.inspect.custom')
  const customInspect = function inspect (this: BufferValue, _depth?: unknown, ctx?: any, inspector?: AnyFunction): string {
    const max = inspectMaxBytes
    const actualMax = Math.min(max, this.length)
    const remaining = this.length - max
    let text = this.hexSlice(0, actualMax).replace(/(.{2})/g, '$1 ').trim()
    if (remaining > 0) text += ` ... ${remaining} more byte${remaining > 1 ? 's' : ''}`
    // Inspect special properties as well, if possible.
    if (ctx) {
      const keys = extraKeys(this, ctx.showHidden === true)
      if (keys.length > 0) {
        if (this.length !== 0) text += ', '
        if (typeof inspector === 'function') {
          const extras: Record<string | symbol, unknown> = { __proto__: null as never }
          for (const key of keys) extras[key] = this[key as string]
          // '[Object: null prototype] {'.length === 26
          text += (inspector(extras, { ...ctx, breakLength: Infinity, compact: true }) as string).slice(27, -2)
        } else {
          text += keys.map((key) => `${typeof key === 'symbol' ? `[${key.toString()}]` : key}: ${inspectLite(this[key as string])}`).join(', ')
        }
      }
    }
    let constructorName = 'Buffer'
    try {
      const { constructor } = this
      if (typeof constructor === 'function' && Object.prototype.hasOwnProperty.call(constructor, 'name')) constructorName = constructor.name
    } catch { /* Ignore the error and use the default name */ }
    return `<${constructorName} ${text}>`
  }
  proto[inspectSymbol] = customInspect
  proto.inspect = customInspect

  proto.compare = function compare (this: Uint8Array, target: unknown, targetStart?: unknown, targetEnd?: unknown, sourceStart?: unknown, sourceEnd?: unknown): number {
    if (!isUint8Array(target)) throw invalidArgType('target', ['Buffer', 'Uint8Array'], target)
    if (arguments.length === 1) return compareBytes(this, target)
    let tStart: number
    let tEnd: number
    let sStart: number
    let sEnd: number
    if (targetStart === undefined) { tStart = 0 } else { validateOffset(targetStart, 'targetStart'); tStart = targetStart }
    if (targetEnd === undefined) { tEnd = target.length } else { validateOffset(targetEnd, 'targetEnd', 0, target.length); tEnd = targetEnd }
    if (sourceStart === undefined) { sStart = 0 } else { validateOffset(sourceStart, 'sourceStart'); sStart = sourceStart }
    if (sourceEnd === undefined) { sEnd = this.length } else { validateOffset(sourceEnd, 'sourceEnd', 0, this.length); sEnd = sourceEnd }
    if (sStart >= sEnd) return tStart >= tEnd ? 0 : -1
    if (tStart >= tEnd) return 1
    const count = Math.min(Math.min(sEnd - sStart, tEnd - tStart), this.length - sStart)
    const order = count > 0 ? compareBytes(typedSubarray.call(this, sStart, sStart + count), typedSubarray.call(target, tStart, tStart + count)) : 0
    if (order !== 0) return order
    const a = sEnd - sStart
    const b = tEnd - tStart
    return a > b ? 1 : a < b ? -1 : 0
  }

  // Finds either the first index of `val` in `buffer` at offset >= `byteOffset`, or the last index of `val` in
  // `buffer` at offset <= `byteOffset`.
  function bidirectionalIndexOf (buffer: ArrayBufferView, val: unknown, byteOffset: any, encoding: unknown, dir: boolean): number {
    validateBuffer(buffer)
    if (typeof byteOffset === 'string') {
      encoding = byteOffset
      byteOffset = undefined
    } else if (byteOffset > 0x7fffffff) {
      byteOffset = 0x7fffffff
    } else if (byteOffset < -0x80000000) {
      byteOffset = -0x80000000
    }
    // Coerce to Number. Values like null and [] become 0.
    byteOffset = +byteOffset
    // If the offset is undefined, "foo", {}, coerces to NaN, search whole buffer.
    if (Number.isNaN(byteOffset)) byteOffset = dir ? 0 : ((buffer as Uint8Array).length || buffer.byteLength)
    dir = !!dir
    const hay = bytesOf(buffer)
    const offset = Math.trunc(byteOffset)
    if (typeof val === 'number') return searchNumber(hay, val >>> 0, offset, dir)
    const resolved = encoding === undefined ? 'utf8' : encodingOf(encoding)
    if (typeof val === 'string') {
      if (resolved === undefined) throw unknownEncoding(encoding)
      if (resolved === 'utf8' || resolved === 'ucs2' || resolved === 'latin1') {
        const needle = resolved === 'utf8' ? encodeString(val, 'utf8') : resolved === 'ucs2' ? encodeString(val, 'ucs2') : encodeString(val, 'latin1')
        return searchBytes(hay, needle, offset, resolved, dir, true)
      }
      return searchBytes(hay, fromStringFast(val, resolved), offset, resolved, dir, true)
    }
    if (isUint8Array(val)) return searchBytes(hay, val, offset, resolved ?? 'utf8', dir, false)
    throw invalidArgType('value', ['number', 'string', 'Buffer', 'Uint8Array'], val)
  }

  proto.indexOf = function indexOf (this: ArrayBufferView, val: unknown, byteOffset?: unknown, encoding?: unknown): number {
    return bidirectionalIndexOf(this, val, byteOffset, encoding, true)
  }

  proto.lastIndexOf = function lastIndexOf (this: ArrayBufferView, val: unknown, byteOffset?: unknown, encoding?: unknown): number {
    return bidirectionalIndexOf(this, val, byteOffset, encoding, false)
  }

  proto.includes = function includes (this: BufferValue, val: unknown, byteOffset?: unknown, encoding?: unknown): boolean {
    return (this as Record<string, AnyFunction>).indexOf!(val, byteOffset, encoding) !== -1
  }

  // Usage:
  //    buffer.fill(number[, offset[, end]])
  //    buffer.fill(buffer[, offset[, end]])
  //    buffer.fill(string[, offset[, end]][, encoding])
  proto.fill = function fill (this: Uint8Array, value: unknown, offset?: unknown, end?: unknown, encoding?: unknown): Uint8Array {
    return underscoreFill(this, value, offset, end, encoding)
  }

  function underscoreFill (buf: Uint8Array, value: any, offset: any, end: any, encoding: any): any {
    if (typeof value === 'string') {
      if (offset === undefined || typeof offset === 'string') {
        encoding = offset
        offset = 0
        end = buf.length
      } else if (typeof end === 'string') {
        encoding = end
        end = buf.length
      }
      const normalized = normalizeEncoding(encoding)
      if (normalized === undefined) {
        validateString(encoding, 'encoding')
        throw unknownEncoding(encoding)
      }
      if (value.length === 0) {
        // If value === '' default to zero.
        value = 0
      } else if (value.length === 1) {
        // Fast path: if `value` fits into a single byte, use that numeric value.
        if (normalized === 'utf8') {
          const code = value.charCodeAt(0)
          if (code < 128) value = code
        } else if (normalized === 'latin1') {
          value = value.charCodeAt(0)
        }
      }
    } else {
      encoding = undefined
    }
    if (offset === undefined) {
      offset = 0
      end = buf.length
    } else {
      validateOffset(offset, 'offset')
      // Invalid ranges are not set to a default, so they can be range checked early.
      if (end === undefined) end = buf.length
      else validateOffset(end, 'end', 0, buf.length)
      if (offset >= end) return buf
    }
    if (typeof value === 'number') {
      // OOB check
      const fillLength = end - offset
      if (offset > end || fillLength + offset > buf.byteLength) throw outOfBounds()
      typedFill.call(buf, value, offset, end)
    } else {
      const result = nativeFill(buf, value, offset, end, encoding)
      if (result < 0) {
        if (result === -1) throw invalidArgValue('value', value)
        throw outOfBounds()
      }
    }
    return buf
  }

  proto.write = function write (this: BufferValue, string: unknown, offset?: any, length?: any, encoding?: any): number {
    // Buffer#write(string);
    if (offset === undefined) return this.utf8Write(string, 0, this.length)
    // Buffer#write(string, encoding)
    if (length === undefined && typeof offset === 'string') {
      encoding = offset
      length = this.length
      offset = 0
    // Buffer#write(string, offset[, length][, encoding])
    } else {
      validateOffset(offset, 'offset', 0, this.length)
      const remaining = this.length - offset
      if (length === undefined) {
        length = remaining
      } else if (typeof length === 'string') {
        encoding = length
        length = remaining
      } else {
        validateOffset(length, 'length', 0, this.length)
        if (length > remaining) length = remaining
      }
    }
    if (!encoding || encoding === 'utf8') return this.utf8Write(string, offset, length)
    if (encoding === 'ascii') return this.asciiWrite(string, offset, length)
    const resolved = encodingOf(encoding)
    if (resolved === undefined) throw unknownEncoding(encoding)
    return this[WRITE_NAMES[resolved]](string, offset, length)
  }

  proto.toJSON = function toJSON (this: Uint8Array): { type: 'Buffer', data: number[] } {
    if (this.length > 0) {
      const data = new Array<number>(this.length)
      for (let i = 0; i < this.length; ++i) data[i] = this[i]!
      return { type: 'Buffer', data }
    }
    return { type: 'Buffer', data: [] }
  }

  function adjustOffset (offset: number, length: number): number {
    // Use Math.trunc() to convert offset to an integer value that can be larger than an Int32.
    offset = Math.trunc(offset)
    if (offset === 0) return 0
    if (offset < 0) {
      offset += length
      return offset > 0 ? offset : 0
    }
    if (offset < length) return offset
    return Number.isNaN(offset) ? 0 : length
  }

  proto.subarray = function subarray (this: Uint8Array, start?: any, end?: any): BufferValue {
    const sourceLength = this.length
    start = adjustOffset(start, sourceLength)
    end = end !== undefined ? adjustOffset(end, sourceLength) : sourceLength
    const newLength = end > start ? end - start : 0
    return new FastBuffer(this.buffer, this.byteOffset + start, newLength)
  }

  proto.slice = function slice (this: BufferValue, start?: unknown, end?: unknown): BufferValue {
    return (this as Record<string, AnyFunction>).subarray!(start, end)
  }

  function swap (buf: Uint8Array, n: number, m: number): void {
    const held = buf[n]!
    buf[n] = buf[m]!
    buf[m] = held
  }

  proto.swap16 = function swap16 (this: Uint8Array): Uint8Array {
    const length = this.length
    if (length % 2 !== 0) throw invalidBufferSize('16-bits')
    for (let i = 0; i < length; i += 2) swap(this, i, i + 1)
    return this
  }

  proto.swap32 = function swap32 (this: Uint8Array): Uint8Array {
    const length = this.length
    if (length % 4 !== 0) throw invalidBufferSize('32-bits')
    for (let i = 0; i < length; i += 4) {
      swap(this, i, i + 3)
      swap(this, i + 1, i + 2)
    }
    return this
  }

  proto.swap64 = function swap64 (this: Uint8Array): Uint8Array {
    const length = this.length
    if (length % 8 !== 0) throw invalidBufferSize('64-bits')
    for (let i = 0; i < length; i += 8) {
      swap(this, i, i + 7)
      swap(this, i + 1, i + 6)
      swap(this, i + 2, i + 5)
      swap(this, i + 3, i + 4)
    }
    return this
  }

  installNumberMethods(proto)
  if (BufferClass !== PackageClass) mirrorStatics(BufferClass, PackageClass)
  return BufferClass
}
