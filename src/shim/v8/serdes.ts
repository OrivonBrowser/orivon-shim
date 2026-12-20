// `v8.Serializer` and `v8.Deserializer`: the two classes Node's native `serdes` binding gives `lib/v8.js`, over the
// writer and the reader of this folder. They are function constructors with the methods assigned to the prototype, as
// the native ones are: the methods are enumerable and own `constructor` comes after them, the instance has no own
// property (a `Deserializer` has `buffer`), and the three delegates are looked up on the object at the time they are
// asked, so `_writeHostObject`, `_readHostObject`, `_getDataCloneError` and `_getSharedArrayBufferId` are overridden
// by assigning or subclassing.

import { codedError } from '../node-errors.js'
import { isArrayBuffer, isSharedArrayBuffer } from '../polyfills/brand-checks.js'
import { Buffer } from '../polyfills/buffer.js'
import { describeForClone } from './brands.js'
import { ValueDeserializer } from './value-deserializer.js'
import { ValueSerializer } from './value-serializer.js'

/** The shim's `Buffer`, whose type the package declares apart from Node's. */
type ShimBuffer = ReturnType<typeof Buffer.from>

export interface SerializerInstance {
  writeHeader: () => void
  writeValue: (value: unknown) => boolean
  releaseBuffer: () => ShimBuffer
  transferArrayBuffer: (id: number, arrayBuffer: ArrayBuffer) => void
  writeUint32: (value: number) => void
  writeUint64: (high: number, low: number) => void
  writeDouble: (value: number) => void
  writeRawBytes: (source: ArrayBufferView) => void
  _setTreatArrayBufferViewsAsHostObjects: (treat: boolean) => void
  _getDataCloneError: ErrorConstructor
  _writeHostObject?(object: object): void
  _getSharedArrayBufferId?(buffer: SharedArrayBuffer): number
}

export interface DeserializerInstance {
  buffer: ArrayBufferView
  readHeader: () => boolean
  readValue: () => unknown
  getWireFormatVersion: () => number
  transferArrayBuffer: (id: number, arrayBuffer: ArrayBuffer | SharedArrayBuffer) => void
  readUint32: () => number
  readUint64: () => [number, number]
  readDouble: () => number
  _readRawBytes: (length: number) => number
  readRawBytes: (length: number) => ShimBuffer
  _readHostObject?(): unknown
}

export type SerializerConstructor = new () => SerializerInstance
export type DeserializerConstructor = new (buffer: ArrayBufferView) => DeserializerInstance

const serializers = new WeakMap<object, ValueSerializer>()
const deserializers = new WeakMap<object, ValueDeserializer>()

/** ToUint32 of an argument, as the native method takes it: a symbol or a bigint throws the `TypeError` ToNumber throws. */
const toUint32 = (value: unknown): number => +(value as number) >>> 0

function constructCallRequired (name: string): TypeError {
  return codedError(TypeError, 'ERR_CONSTRUCT_CALL_REQUIRED', `Class constructor ${name} cannot be invoked without 'new'`)
}

function writerOf (serializer: object): ValueSerializer {
  const writer = serializers.get(serializer)
  if (writer === undefined) throw new TypeError('Illegal invocation')
  return writer
}

function readerOf (deserializer: object): ValueDeserializer {
  const reader = deserializers.get(deserializer)
  if (reader === undefined) throw new TypeError('Illegal invocation')
  return reader
}

function Serializer (this: SerializerInstance): void {
  if (new.target === undefined) throw constructCallRequired('Serializer')
  const self = this
  serializers.set(this, new ValueSerializer({
    throwDataCloneError (message) {
      const make = self._getDataCloneError as unknown
      if (typeof make !== 'function') throw new TypeError('this._getDataCloneError is not a function')
      throw Reflect.apply(make, self, [message])
    },
    writeHostObject (object) {
      const write = self._writeHostObject as unknown
      if (typeof write !== 'function') throw new Error(`${describeForClone(object)} could not be cloned.`)
      Reflect.apply(write, self, [object])
    },
    getSharedArrayBufferId (buffer) {
      const get = self._getSharedArrayBufferId as unknown
      if (typeof get !== 'function') throw new Error(`${describeForClone(buffer)} could not be cloned.`)
      return toUint32(Reflect.apply(get, self, [buffer]))
    }
  }))
}

const serializerMethods = {
  writeHeader (this: SerializerInstance): void { writerOf(this).writeHeader() },
  writeValue (this: SerializerInstance, ...args: unknown[]): boolean { return writerOf(this).writeValue(args[0]) },
  releaseBuffer (this: SerializerInstance): ShimBuffer {
    const bytes = writerOf(this).release()
    return Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.length)
  },
  transferArrayBuffer (this: SerializerInstance, ...args: unknown[]): void {
    const id = toUint32(args[0])
    const buffer = args[1]
    if (typeof buffer !== 'object' || buffer === null || !isArrayBuffer(buffer)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'arrayBuffer must be an ArrayBuffer')
    writerOf(this).transferArrayBuffer(id, buffer as ArrayBuffer)
  },
  writeUint32 (this: SerializerInstance, ...args: unknown[]): void { writerOf(this).writeVarint(toUint32(args[0])) },
  writeUint64 (this: SerializerInstance, ...args: unknown[]): void { writerOf(this).writeUint64(toUint32(args[0]), toUint32(args[1])) },
  writeDouble (this: SerializerInstance, ...args: unknown[]): void { writerOf(this).writeDouble(+(args[0] as number)) },
  writeRawBytes (this: SerializerInstance, ...args: unknown[]): void {
    const source = args[0]
    if (!ArrayBuffer.isView(source)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'source must be a TypedArray or a DataView')
    writerOf(this).writeRawBytes(new Uint8Array(source.buffer, source.byteOffset, source.byteLength))
  },
  _setTreatArrayBufferViewsAsHostObjects (this: SerializerInstance, ...args: unknown[]): void { writerOf(this).setTreatArrayBufferViewsAsHostObjects(Boolean(args[0])) }
}

function Deserializer (this: DeserializerInstance, buffer: ArrayBufferView): void {
  if (new.target === undefined) throw constructCallRequired('Deserializer')
  if (!ArrayBuffer.isView(buffer)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'buffer must be a TypedArray or a DataView')
  const self = this
  deserializers.set(this, new ValueDeserializer(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), {
    readHostObject () {
      const read = self._readHostObject as unknown
      if (typeof read !== 'function') throw new Error('Unable to deserialize cloned data.')
      const object: unknown = Reflect.apply(read, self, [])
      if ((typeof object !== 'object' && typeof object !== 'function') || object === null) throw new TypeError('readHostObject must return an object')
      return object
    }
  }))
  this.buffer = buffer
}

/** The length argument of `_readRawBytes`, as an integer: a fraction is cut, anything that is not a number is 0. */
function toLength (value: unknown): number {
  const number = +(value as number)
  return Number.isNaN(number) ? 0 : Math.trunc(number)
}

const deserializerMethods = {
  readHeader (this: DeserializerInstance): boolean { return readerOf(this).readHeader() },
  readValue (this: DeserializerInstance): unknown { return readerOf(this).readValue() },
  getWireFormatVersion (this: DeserializerInstance): number { return readerOf(this).getWireFormatVersion() },
  transferArrayBuffer (this: DeserializerInstance, ...args: unknown[]): void {
    const id = toUint32(args[0])
    const buffer = args[1]
    if (typeof buffer !== 'object' || buffer === null || !(isArrayBuffer(buffer) || isSharedArrayBuffer(buffer))) {
      throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'arrayBuffer must be an ArrayBuffer or SharedArrayBuffer')
    }
    readerOf(this).transferArrayBuffer(id, buffer as ArrayBuffer)
  },
  readUint32 (this: DeserializerInstance): number { return readerOf(this).readUint32() },
  readUint64 (this: DeserializerInstance): [number, number] { return readerOf(this).readUint64() },
  readDouble (this: DeserializerInstance): number { return readerOf(this).readDouble() },
  _readRawBytes (this: DeserializerInstance, ...args: unknown[]): number { return readerOf(this).readRawBytes(toLength(args[0])) },
  readRawBytes (this: DeserializerInstance, length: number): ShimBuffer {
    const offset = this._readRawBytes(length)
    return Buffer.from(this.buffer.buffer as ArrayBuffer, this.buffer.byteOffset + offset, length)
  }
}

/** A prototype with the methods, then `constructor`, in the order the native classes list them. */
function prototypeOf<T extends object> (constructor: Function, methods: Record<string, unknown>, after: readonly string[]): T {
  const prototype = {} as Record<string, unknown>
  for (const name of Object.keys(methods)) if (!after.includes(name)) prototype[name] = methods[name]
  Object.defineProperty(prototype, 'constructor', { value: constructor, writable: true, enumerable: false, configurable: true })
  for (const name of after) prototype[name] = methods[name]
  return prototype as T
}

Serializer.prototype = prototypeOf(Serializer, { ...serializerMethods, _getDataCloneError: Error }, ['_getDataCloneError'])
Deserializer.prototype = prototypeOf(Deserializer, deserializerMethods, ['readRawBytes'])

const SerializerClass = Serializer as unknown as SerializerConstructor & { prototype: SerializerInstance }
const DeserializerClass = Deserializer as unknown as DeserializerConstructor & { prototype: DeserializerInstance }

export { SerializerClass as Serializer, DeserializerClass as Deserializer }
