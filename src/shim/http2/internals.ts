// The internals of Node that core.js, compat.js and util.js of lib/internal/http2 require (primordials, validators,
// timers, the write path of internal/stream_base_commons), each as much as those three files use.

import { Buffer } from 'buffer'
import { AbortError } from '../polyfills/abort-error.js'
import { codes } from './errors.js'
import { fromEventLoop } from '../uncaught.js'

type Method = (...args: any[]) => any
const uncurry = (method: Method) => (self: unknown, ...args: unknown[]): any => Reflect.apply(method, self, args)

export const primordials: Record<string, any> = {
  ArrayFrom: Array.from,
  ArrayIsArray: Array.isArray,
  ArrayPrototypeForEach: uncurry(Array.prototype.forEach),
  ArrayPrototypeIncludes: uncurry(Array.prototype.includes),
  ArrayPrototypeMap: uncurry(Array.prototype.map),
  ArrayPrototypePush: uncurry(Array.prototype.push),
  Boolean,
  Error,
  FunctionPrototypeBind: uncurry(Function.prototype.bind),
  MathMax: Math.max,
  MathMin: Math.min,
  Number,
  NumberIsNaN: Number.isNaN,
  ObjectAssign: Object.assign,
  ObjectDefineProperty: Object.defineProperty,
  ObjectEntries: Object.entries,
  ObjectHasOwn: Object.hasOwn,
  ObjectKeys: Object.keys,
  Promise,
  Proxy,
  ReflectApply: Reflect.apply,
  ReflectGet: Reflect.get,
  ReflectGetPrototypeOf: Reflect.getPrototypeOf,
  ReflectSet: Reflect.set,
  SafeMap: Map,
  SafeSet: Set,
  String,
  StringFromCharCode: String.fromCharCode,
  StringPrototypeIncludes: uncurry(String.prototype.includes),
  StringPrototypeSlice: uncurry(String.prototype.slice),
  StringPrototypeStartsWith: uncurry(String.prototype.startsWith),
  StringPrototypeToLowerCase: uncurry(String.prototype.toLowerCase),
  Symbol,
  SymbolAsyncDispose: (Symbol as any).asyncDispose ?? Symbol.for('nodejs.asyncDispose'),
  SymbolDispose: (Symbol as any).dispose ?? Symbol.for('nodejs.dispose'),
  Uint32Array,
  Uint8Array
}

export const kEmptyObject: Readonly<Record<string, never>> = Object.freeze({ __proto__: null }) as never

export const customInspectSymbol: unique symbol = Symbol.for('nodejs.util.inspect.custom') as never

export { AbortError }

export function assignFunctionName<T extends Method> (name: string, fn: T): T {
  Object.defineProperty(fn, 'name', { value: name, configurable: true })
  return fn
}

/** `hideStackFrames` of Node: the function itself, with `.withoutStackTrace` as the same function. */
export function hideStackFrames<T extends Method> (fn: T): T {
  ;(fn as any).withoutStackTrace = fn
  return fn
}

export function isUint32 (value: unknown): boolean { return value === (value as number) >>> 0 }
export function isArrayBufferView (value: unknown): boolean { return ArrayBuffer.isView(value) }

const fail = (name: string, expected: string | string[], value: unknown): never => { throw new codes.ERR_INVALID_ARG_TYPE(name, expected, value) }

export const validateString = hideStackFrames((value: unknown, name: string): void => { if (typeof value !== 'string') fail(name, 'string', value) })
export const validateBoolean = hideStackFrames((value: unknown, name: string): void => { if (typeof value !== 'boolean') fail(name, 'boolean', value) })
export const validateFunction = hideStackFrames((value: unknown, name: string): void => { if (typeof value !== 'function') fail(name, 'Function', value) })

export const validateObject = hideStackFrames((value: unknown, name: string): void => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(name, 'Object', value)
})

export const validateNumber = hideStackFrames((value: unknown, name: string, min?: number, max?: number): void => {
  if (typeof value !== 'number') fail(name, 'number', value)
  const number = value as number
  if ((min !== undefined && number < min) || (max !== undefined && number > max) || ((min !== undefined || max !== undefined) && Number.isNaN(number))) {
    throw new codes.ERR_OUT_OF_RANGE(name, `${min !== undefined ? `>= ${min}` : ''}${min !== undefined && max !== undefined ? ' && ' : ''}${max !== undefined ? `<= ${max}` : ''}`, number)
  }
})

export const validateInteger = hideStackFrames((value: unknown, name: string, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): void => {
  if (typeof value !== 'number') fail(name, 'number', value)
  const number = value as number
  if (!Number.isInteger(number)) throw new codes.ERR_OUT_OF_RANGE(name, 'an integer', number)
  if (number < min || number > max) throw new codes.ERR_OUT_OF_RANGE(name, `>= ${min} && <= ${max}`, number)
})

export const validateInt32 = hideStackFrames((value: unknown, name: string, min = -2147483648, max = 2147483647): void => {
  validateInteger(value, name, min, max)
})

export const validateUint32 = hideStackFrames((value: unknown, name: string, positive = false): void => {
  validateInteger(value, name, positive ? 1 : 0, 4294967295)
})

export const validateBuffer = hideStackFrames((value: unknown, name: string): void => {
  if (!ArrayBuffer.isView(value)) fail(name, ['Buffer', 'TypedArray', 'DataView'], value)
})

export const validateAbortSignal = hideStackFrames((signal: unknown, name: string): void => {
  if (signal !== undefined && (signal === null || typeof signal !== 'object' || !('aborted' in (signal as object)))) fail(name, 'AbortSignal', signal)
})

const LINK_HEADER = /^(?:<[^>]*>)(?:\s*;\s*[^;"\s]+(?:=(")?[^;"\s]*\1)?)*$/

export const validateLinkHeaderValue = hideStackFrames((hints: unknown): string => {
  const format = 'must be an array or string of format "</styles.css>; rel=preload; as=style"'
  const check = (value: unknown): void => {
    if (value === undefined || !LINK_HEADER.test(value as string)) throw new codes.ERR_INVALID_ARG_VALUE('hints', value, format)
  }
  if (typeof hints === 'string') { check(hints); return hints }
  if (Array.isArray(hints)) {
    hints.forEach(check)
    return hints.join(', ')
  }
  throw new codes.ERR_INVALID_ARG_VALUE('hints', hints, format)
})

const TOKEN = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/
export function checkIsHttpToken (value: string): boolean { return TOKEN.test(value) }

export function utcDate (): string { return new Date().toUTCString() }

export function getURLOrigin (input: unknown): string { return new URL(input as string).origin }

export function assert (value: unknown, message?: string): void {
  if (!value) throw new Error(message ?? 'internal assertion failed')
}
assert.ifError = (error: unknown): void => { if (error !== null && error !== undefined) throw error }
assert.fail = (message?: string): never => { throw new Error(message ?? 'internal assertion failed') }

export function aggregateTwoErrors (outer: any, inner: any): any {
  if (outer && inner && outer !== inner) {
    if (Array.isArray(inner.errors)) { inner.errors.push(outer); return inner }
    const error: any = new AggregateError([inner, outer], inner.message)
    error.code = inner.code
    return error
  }
  return outer || inner
}

/** A Node timer: `refresh()` restarts it, `unref()` does nothing in a page. */
export class Timer {
  private id: ReturnType<typeof globalThis.setTimeout> | undefined
  constructor (private readonly run: () => void, private readonly msecs: number) { this.start() }
  private start (): void {
    this.id = globalThis.setTimeout(() => { fromEventLoop(this.run) }, this.msecs)
    ;(this.id as { unref?: () => void } | undefined)?.unref?.()
  }

  refresh (): this { this.clear(); this.start(); return this }
  clear (): void { if (this.id !== undefined) globalThis.clearTimeout(this.id); this.id = undefined }
  unref (): this { return this }
  ref (): this { return this }
}

export const kTimeout = Symbol('timeout')
export const kUpdateTimer = Symbol('kUpdateTimer')
export const kHandle = Symbol('kHandle')
export const kSession = Symbol('kSession')
export const kBoundSession = Symbol('kBoundSession')
export const kAfterAsyncWrite = Symbol('kAfterAsyncWrite')
export const kMaybeDestroy = Symbol('kMaybeDestroy')
export const ownerSymbol = Symbol('owner_symbol')
export const asyncIdSymbol = Symbol('async_id_symbol')

const TIMEOUT_MAX = 2 ** 31 - 1

/** internal/stream_base_commons `setStreamTimeout`, over `this._onTimeout`. */
export function setStreamTimeout (this: any, msecs: number, callback?: () => void): any {
  if (this.destroyed) return this
  this.timeout = msecs
  if (typeof msecs !== 'number') fail('msecs', 'number', msecs)
  if (!Number.isFinite(msecs) || msecs < 0) throw new codes.ERR_OUT_OF_RANGE('msecs', 'a non-negative finite number', msecs)
  const duration = Math.min(msecs, TIMEOUT_MAX)
  ;(this[kTimeout] as Timer | null | undefined)?.clear()
  if (duration === 0) {
    if (callback !== undefined) {
      validateFunction(callback, 'callback')
      this.removeListener('timeout', callback)
    }
  } else {
    this[kTimeout] = new Timer(() => { this._onTimeout() }, duration)
    if (this[kSession]) this[kSession][kUpdateTimer]()
    if (callback !== undefined) {
      validateFunction(callback, 'callback')
      this.once('timeout', callback)
    }
  }
  return this
}

const ERRNO_NAMES: Record<number, string> = { [-32]: 'EPIPE', [-125]: 'ECANCELED', [-4095]: 'EOF', [-104]: 'ECONNRESET' }

export function errnoException (status: number, syscall: string): Error {
  const code = ERRNO_NAMES[status] ?? 'UNKNOWN'
  return Object.assign(new Error(`${syscall} ${code}`), { errno: status, code, syscall })
}

function writeTo (stream: any, chunks: Uint8Array[], callback: (error?: Error | null) => void): { bytes: number } {
  const bytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const error = stream[kHandle].write(chunks, (status: number) => {
    if (status < 0) { callback(errnoException(status, 'write')); return }
    stream[kAfterAsyncWrite]({ bytes })
    callback()
  })
  if (error !== 0) callback(errnoException(error, 'write'))
  return { bytes }
}

const asBytes = (chunk: any, encoding: any): Uint8Array => typeof chunk === 'string' ? Buffer.from(chunk, encoding || 'utf8') : chunk

export function writeGeneric (stream: any, data: unknown, encoding: string, callback: (error?: Error | null) => void): { bytes: number } {
  return writeTo(stream, [asBytes(data, encoding)], callback)
}

export function writevGeneric (stream: any, data: Array<{ chunk: unknown, encoding: string }>, callback: (error?: Error | null) => void): { bytes: number } {
  return writeTo(stream, data.map((entry) => asBytes(entry.chunk, entry.encoding)), callback)
}

const kEOF = Symbol('kEOF')
const UV_EOF = -4095

/** internal/stream_base_commons `onStreamRead`, taking the chunk itself where Node reads it from a shared buffer. */
export function onStreamRead (this: any, nread: number, buffer?: Uint8Array): void {
  const stream = this[ownerSymbol]
  stream[kUpdateTimer]()
  if (nread > 0 && !stream.destroyed) {
    if (!stream.push(buffer)) {
      this.readStop()
    }
    return
  }
  if (nread === 0) return
  if (nread !== UV_EOF) { stream.destroy(errnoException(nread, 'read')); return }
  if (stream[kEOF]) return
  stream[kEOF] = true
  stream.push(null)
  stream.read(0)
}

export function readUInt16BE (this: Uint8Array, offset: number): number { return (this[offset]! << 8) | this[offset + 1]! }
export function readUInt32BE (this: Uint8Array, offset: number): number {
  return this[offset]! * 0x1000000 + ((this[offset + 1]! << 16) | (this[offset + 2]! << 8) | this[offset + 3]!)
}
