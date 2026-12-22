// `v8` module target (module-map.ts): `serialize` and `deserialize` over a pure JavaScript reader and writer of the
// V8 value serializer's wire format (value-serializer.ts, value-deserializer.ts), the `Serializer` and `Deserializer`
// classes (serdes.ts), `DefaultSerializer` and `DefaultDeserializer` with Node's host-object table for typed arrays,
// and the heap and flag functions of heap.ts. What reads the engine's heap or hooks its promises refuses by name.

import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { Buffer } from '../polyfills/buffer.js'
import { registerBuiltin } from '../polyfills/cjs-builtins.js'
import { nodeModule } from '../polyfills/module-proxy.js'
import { inspect } from '../polyfills/util.js'
import {
  GCProfiler, cachedDataVersionTag, getCppHeapStatistics, getHeapCodeStatistics, getHeapSpaceStatistics, getHeapStatistics,
  isStringOneByteRepresentation, setFlagsFromString, setHeapSnapshotNearHeapLimit
} from './heap.js'
import { Deserializer, Serializer } from './serdes.js'
import { pinNames } from '../pin-names.js'

/** The index Node's host-object table gives each view kind; 10 is a `Buffer`. */
function viewTypeToIndex (view: ArrayBufferView): number {
  switch (Object.prototype.toString.call(view)) {
    case '[object Int8Array]': return 0
    case '[object Uint8Array]': return 1
    case '[object Uint8ClampedArray]': return 2
    case '[object Int16Array]': return 3
    case '[object Uint16Array]': return 4
    case '[object Int32Array]': return 5
    case '[object Uint32Array]': return 6
    case '[object Float32Array]': return 7
    case '[object Float64Array]': return 8
    case '[object DataView]': return 9
    case '[object BigInt64Array]': return 11
    case '[object BigUint64Array]': return 12
    case '[object Float16Array]': return 13
    default: return -1
  }
}

interface ViewConstructor {
  new (buffer: ArrayBufferLike, byteOffset: number, length: number): ArrayBufferView
  readonly BYTES_PER_ELEMENT?: number
}

function viewConstructor (index: number): ViewConstructor | undefined {
  switch (index) {
    case 0: return Int8Array
    case 1: return Uint8Array
    case 2: return Uint8ClampedArray
    case 3: return Int16Array
    case 4: return Uint16Array
    case 5: return Int32Array
    case 6: return Uint32Array
    case 7: return Float32Array
    case 8: return Float64Array
    case 9: return DataView as unknown as ViewConstructor
    case 10: return BufferView as unknown as ViewConstructor
    case 11: return BigInt64Array
    case 12: return BigUint64Array
    case 13: return (globalThis as { Float16Array?: ViewConstructor }).Float16Array
    default: return undefined
  }
}

/** A `Buffer` over a region of an ArrayBuffer, as `new FastBuffer(buffer, offset, length)` is in Node. */
class BufferView {
  static readonly BYTES_PER_ELEMENT = 1
  constructor (buffer: ArrayBufferLike, byteOffset: number, length: number) {
    return Buffer.from(buffer as ArrayBuffer, byteOffset, length) as unknown as BufferView
  }
}

/** True for the shim's `Buffer` and for the page's own global one, when an app brought it. */
function isBufferClass (constructor: unknown): boolean {
  return constructor === Buffer || (constructor !== undefined && constructor === (globalThis as { Buffer?: unknown }).Buffer)
}

export class DefaultSerializer extends Serializer {
  constructor () {
    super()
    this._setTreatArrayBufferViewsAsHostObjects(true)
  }

  /** Writes a view as its table index, its byte length and its bytes, so a `Buffer`'s pooled ArrayBuffer never reaches the output. */
  override _writeHostObject (view: ArrayBufferView): void {
    let index = 10
    if (!isBufferClass(view.constructor)) {
      index = viewTypeToIndex(view)
      if (index === -1) throw new this._getDataCloneError(`Unserializable host object: ${inspect(view)}`)
    }
    this.writeUint32(index)
    this.writeUint32(view.byteLength)
    this.writeRawBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
  }
}

export class DefaultDeserializer extends Deserializer {
  override _readHostObject (): unknown {
    const typeIndex = this.readUint32()
    const constructor = viewConstructor(typeIndex)
    const byteLength = this.readUint32()
    const byteOffset = this._readRawBytes(byteLength)
    if (constructor === undefined) throw new TypeError("Cannot read properties of undefined (reading 'BYTES_PER_ELEMENT')")
    const bytesPerElement = constructor.BYTES_PER_ELEMENT ?? 1
    const offset = this.buffer.byteOffset + byteOffset
    if (offset % bytesPerElement === 0) return new constructor(this.buffer.buffer, offset, byteLength / bytesPerElement)
    const copy = Buffer.allocUnsafe(byteLength)
    copy.set(new Uint8Array(this.buffer.buffer, offset, byteLength))
    return new constructor(copy.buffer, copy.byteOffset, byteLength / bytesPerElement)
  }
}

/** The value as the V8 serializer writes it, in a `Buffer`. */
export function serialize (value: unknown): ReturnType<typeof Buffer.from> {
  const serializer = new DefaultSerializer()
  serializer.writeHeader()
  serializer.writeValue(value)
  return serializer.releaseBuffer()
}

/** The value a `Buffer`, a typed array or a DataView holds as the V8 serializer wrote it. */
export function deserialize (buffer: ArrayBufferView): unknown {
  const deserializer = new DefaultDeserializer(buffer)
  deserializer.readHeader()
  return deserializer.readValue()
}

/** Code coverage is the engine's own; with none collecting there is nothing to write, which Node also answers with `undefined`. */
export function takeCoverage (): void {}

export function stopCoverage (): void {}

function notBuildingSnapshot (): never {
  throw codedError(Error, 'ERR_NOT_BUILDING_SNAPSHOT', 'Operation cannot be invoked when not building startup snapshot')
}

/** No page is ever building a startup snapshot, so the registration calls refuse as Node's do outside a snapshot build, and `isBuildingSnapshot` answers the 0 Node does (a number, not the boolean its documentation names). */
export const startupSnapshot = {
  addDeserializeCallback (callback: unknown, data?: unknown): never { return notBuildingSnapshot() },
  addSerializeCallback (callback: unknown, data?: unknown): never { return notBuildingSnapshot() },
  setDeserializeMainFunction (callback: unknown, data?: unknown): never { return notBuildingSnapshot() },
  isBuildingSnapshot (): number { return 0 }
}

function heapRefusal (api: string, what: string): Error {
  return refuseShim(`v8.${api}`, 'not-applicable', `v8.${api} ${what}, which a page cannot reach`)
}

export function getHeapSnapshot (options?: unknown): never {
  throw heapRefusal('getHeapSnapshot', "streams a snapshot of the engine's heap")
}

export function writeHeapSnapshot (filename?: unknown, options?: unknown): never {
  throw heapRefusal('writeHeapSnapshot', "writes a snapshot of the engine's heap")
}

export function queryObjects (constructor?: unknown): never {
  throw heapRefusal('queryObjects', "lists live objects by walking the engine's heap")
}

function promiseHooksRefusal (member: string): Error {
  return heapRefusal(`promiseHooks${member === '' ? '' : `.${member}`}`, "hooks the engine's promise lifecycle")
}

/** An object of hooks in Node; here a function that refuses, as the table gives every datum that refuses, with each hook refusing too. */
export const promiseHooks = Object.assign(function promiseHooks (): never { throw promiseHooksRefusal('') }, {
  createHook (): never { throw promiseHooksRefusal('createHook') },
  onInit (init: unknown): never { throw promiseHooksRefusal('onInit') },
  onBefore (before: unknown): never { throw promiseHooksRefusal('onBefore') },
  onAfter (after: unknown): never { throw promiseHooksRefusal('onAfter') },
  onSettled (settled: unknown): never { throw promiseHooksRefusal('onSettled') }
})

export {
  GCProfiler, cachedDataVersionTag, getCppHeapStatistics, getHeapCodeStatistics, getHeapSpaceStatistics, getHeapStatistics,
  isStringOneByteRepresentation, setFlagsFromString, setHeapSnapshotNearHeapLimit, Serializer, Deserializer
}

const v8 = nodeModule('v8', {
  cachedDataVersionTag,
  getHeapSnapshot,
  getHeapStatistics,
  getHeapSpaceStatistics,
  getHeapCodeStatistics,
  getCppHeapStatistics,
  setFlagsFromString,
  Serializer,
  Deserializer,
  DefaultSerializer,
  DefaultDeserializer,
  deserialize,
  takeCoverage,
  stopCoverage,
  serialize,
  writeHeapSnapshot,
  promiseHooks,
  queryObjects,
  startupSnapshot,
  setHeapSnapshotNearHeapLimit,
  GCProfiler,
  isStringOneByteRepresentation
})
registerBuiltin('v8', v8)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(v8, {
  DefaultDeserializer: 'DefaultDeserializer',
  DefaultSerializer: 'DefaultSerializer',
  Deserializer: 'Deserializer',
  GCProfiler: 'GCProfiler',
  Serializer: 'Serializer',
  cachedDataVersionTag: 'cachedDataVersionTag',
  deserialize: 'deserialize',
  getCppHeapStatistics: 'getCppHeapStatistics',
  getHeapCodeStatistics: 'getHeapCodeStatistics',
  getHeapSnapshot: 'getHeapSnapshot',
  getHeapSpaceStatistics: 'getHeapSpaceStatistics',
  getHeapStatistics: 'getHeapStatistics',
  isStringOneByteRepresentation: 'isStringOneByteRepresentation',
  queryObjects: 'queryObjects',
  serialize: 'serialize',
  setFlagsFromString: 'setFlagsFromString',
  setHeapSnapshotNearHeapLimit: 'setHeapSnapshotNearHeapLimit',
  stopCoverage: 'stopCoverage',
  takeCoverage: 'takeCoverage',
  writeHeapSnapshot: 'writeHeapSnapshot'
})
