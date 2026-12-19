// The writer half of V8's ValueSerializer, wire format version 15: what `v8.serialize` and `v8.Serializer` write.
// The bytes are the ones Node's own serializer writes for the same value (the tests hold the corpus to them), with
// the differences that no script can avoid, which README.md lists: a number or an array V8 keeps in a representation
// of its own, and a string it keeps in two bytes though every character fits in one.
//
// The delegate is what Node's native `Serializer` asks its JavaScript object: the error for a value that cannot be
// cloned, the payload of a host object and the id of a shared buffer.

import { classify, describeForClone, typedArrayName, type Kind } from './brands.js'
import { ErrorTag, Tag, ViewFlag, ViewTag, WIRE_VERSION, REGEXP_FLAG_BITS } from './wire.js'

export interface SerializerDelegate {
  /** Raises the error for a value that cannot be cloned; it never returns. */
  readonly throwDataCloneError: (message: string) => never
  /** Writes the payload of a host object, whose tag is written already. */
  readonly writeHostObject: (object: object) => void
  /** The id a SharedArrayBuffer is written under. */
  readonly getSharedArrayBufferId: (buffer: SharedArrayBuffer) => number
}

const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1
const INDEX_LIMIT = 2 ** 32 - 1
const hasOwn = Object.hasOwn
const propertyIsEnumerable = Object.prototype.propertyIsEnumerable

const dateGetTime = Date.prototype.getTime
const regExpSource = Object.getOwnPropertyDescriptor(RegExp.prototype, 'source')?.get as (this: RegExp) => string
const regExpFlags = Object.getOwnPropertyDescriptor(RegExp.prototype, 'flags')?.get as (this: RegExp) => string
const mapEntries = Map.prototype.entries
const setValues = Set.prototype.values
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')?.get as (this: ArrayBuffer) => number
const arrayBufferResizable = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'resizable')?.get as ((this: ArrayBuffer) => boolean) | undefined
const arrayBufferMaxByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'maxByteLength')?.get as ((this: ArrayBuffer) => number) | undefined
const arrayBufferDetached = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'detached')?.get as ((this: ArrayBuffer) => boolean) | undefined
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object
const typedArrayBuffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')?.get as (this: object) => ArrayBufferLike
const typedArrayByteOffset = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteOffset')?.get as (this: object) => number
const typedArrayByteLength = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'byteLength')?.get as (this: object) => number
const dataViewBuffer = Object.getOwnPropertyDescriptor(DataView.prototype, 'buffer')?.get as (this: DataView) => ArrayBufferLike
const dataViewByteOffset = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteOffset')?.get as (this: DataView) => number
const dataViewByteLength = Object.getOwnPropertyDescriptor(DataView.prototype, 'byteLength')?.get as (this: DataView) => number

/** A property name that is an array index (`'0'`, `'17'`, never `'01'` or `'4294967295'`), which V8 writes as a number. */
function arrayIndex (key: string): number | undefined {
  if (key.length === 0 || key.length > 10) return undefined
  const first = key.charCodeAt(0)
  if (first < 0x30 || first > 0x39 || (first === 0x30 && key.length > 1)) return undefined
  const index = Number(key)
  return Number.isInteger(index) && String(index) === key && index < INDEX_LIMIT ? index : undefined
}

function isDetached (buffer: ArrayBuffer): boolean {
  if (arrayBufferDetached !== undefined) return Reflect.apply(arrayBufferDetached, buffer, []) as boolean
  try { new Uint8Array(buffer); return false } catch { return true }
}

export class ValueSerializer {
  readonly #delegate: SerializerDelegate
  #bytes = new Uint8Array(256)
  #view = new DataView(this.#bytes.buffer)
  #size = 0
  readonly #ids = new Map<object, number>()
  #nextId = 0
  readonly #transfers = new Map<object, number>()
  #viewsAreHostObjects = false

  constructor (delegate: SerializerDelegate) {
    this.#delegate = delegate
  }

  setTreatArrayBufferViewsAsHostObjects (treat: boolean): void {
    this.#viewsAreHostObjects = treat
  }

  /** Registers `buffer` under `id`: a write of it is the tag `t` and the id, which the reader answers from its own table. */
  transferArrayBuffer (id: number, buffer: ArrayBuffer): void {
    this.#transfers.set(buffer, id >>> 0)
  }

  writeHeader (): void {
    this.#tag(Tag.version)
    this.writeVarint(WIRE_VERSION)
  }

  writeValue (value: unknown): boolean {
    this.#writeObject(value)
    return true
  }

  /** The bytes written so far, in an array buffer of their own, and an empty writer; object ids and transfers are kept. */
  release (): Uint8Array {
    const written = this.#bytes.slice(0, this.#size)
    this.#size = 0
    return written
  }

  writeVarint (value: number): void {
    let rest = value >>> 0
    this.#reserve(5)
    while (rest >= 0x80) {
      this.#bytes[this.#size++] = (rest & 0x7f) | 0x80
      rest >>>= 7
    }
    this.#bytes[this.#size++] = rest
  }

  /** `(high << 32) | low` as a base-128 varint. */
  writeUint64 (high: number, low: number): void {
    let rest = (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0)
    this.#reserve(10)
    while (rest >= 0x80n) {
      this.#bytes[this.#size++] = Number(rest & 0x7fn) | 0x80
      rest >>= 7n
    }
    this.#bytes[this.#size++] = Number(rest)
  }

  writeDouble (value: number): void {
    this.#reserve(8)
    this.#view.setFloat64(this.#size, value, true)
    this.#size += 8
  }

  writeRawBytes (source: Uint8Array): void {
    this.#reserve(source.length)
    this.#bytes.set(source, this.#size)
    this.#size += source.length
  }

  // ---- primitives

  #reserve (extra: number): void {
    const needed = this.#size + extra
    if (needed <= this.#bytes.length) return
    let capacity = this.#bytes.length * 2
    while (capacity < needed) capacity *= 2
    const grown = new Uint8Array(capacity)
    grown.set(this.#bytes.subarray(0, this.#size))
    this.#bytes = grown
    this.#view = new DataView(grown.buffer)
  }

  #tag (tag: number): void {
    this.#reserve(1)
    this.#bytes[this.#size++] = tag
  }

  #zigZag (value: number): void {
    this.writeVarint((value << 1) ^ (value >> 31))
  }

  #writeNumber (value: number): void {
    if (Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX && !Object.is(value, -0)) {
      this.#tag(Tag.int32)
      this.#zigZag(value)
    } else {
      this.#tag(Tag.double)
      this.writeDouble(value)
    }
  }

  /** Characters up to U+00FF are one byte each; any other string is two bytes a character, little-endian, its data at an even offset. */
  #writeString (value: string): void {
    const length = value.length
    let oneByte = true
    for (let at = 0; at < length; at++) {
      if (value.charCodeAt(at) > 0xff) { oneByte = false; break }
    }
    if (oneByte) {
      this.#tag(Tag.oneByteString)
      this.writeVarint(length)
      this.#reserve(length)
      for (let at = 0; at < length; at++) this.#bytes[this.#size + at] = value.charCodeAt(at)
      this.#size += length
      return
    }
    const byteLength = length * 2
    if ((this.#size + 1 + varintLength(byteLength)) & 1) this.#tag(Tag.padding)
    this.#tag(Tag.twoByteString)
    this.writeVarint(byteLength)
    this.#reserve(byteLength)
    for (let at = 0; at < length; at++) {
      const unit = value.charCodeAt(at)
      this.#bytes[this.#size + at * 2] = unit & 0xff
      this.#bytes[this.#size + at * 2 + 1] = unit >>> 8
    }
    this.#size += byteLength
  }

  /** A bigint as its sign and its magnitude in 64-bit digits, little-endian: `(byteLength << 1) | sign`, then the bytes. */
  #writeBigIntContents (value: bigint): void {
    const negative = value < 0n
    const magnitude = negative ? -value : value
    const digits = magnitude === 0n ? '' : magnitude.toString(16)
    const byteLength = Math.ceil(digits.length / 16) * 8
    const padded = digits.padStart(byteLength * 2, '0')
    this.writeVarint((byteLength << 1) | (negative ? 1 : 0))
    this.#reserve(byteLength)
    for (let at = 0; at < byteLength; at++) {
      const pair = (byteLength - 1 - at) * 2
      this.#bytes[this.#size++] = Number.parseInt(padded.slice(pair, pair + 2), 16)
    }
  }

  // ---- values

  #cannotClone (value: unknown): never {
    return this.#delegate.throwDataCloneError(`${describeForClone(value)} could not be cloned.`)
  }

  #writeObject (value: unknown): void {
    switch (typeof value) {
      case 'undefined': return this.#tag(Tag.undefined)
      case 'boolean': return this.#tag(value ? Tag.true : Tag.false)
      case 'number': return this.#writeNumber(value)
      case 'bigint': this.#tag(Tag.bigInt); return this.#writeBigIntContents(value)
      case 'string': return this.#writeString(value)
      case 'symbol': return this.#cannotClone(value)
      case 'function': this.#ids.set(value, this.#nextId++); return this.#cannotClone(value)
      default: if (value === null) return this.#tag(Tag.null)
    }
    this.#writeReceiver(value as object)
  }

  #writeReceiver (object: object): void {
    const known = this.#ids.get(object)
    if (known !== undefined) {
      this.#tag(Tag.objectReference)
      this.writeVarint(known)
      return
    }
    const kind = classify(object)
    // A view's buffer is written, or referred to, before the view is given its id.
    if ((kind === 'typedarray' || kind === 'dataview') && !this.#viewsAreHostObjects) {
      this.#writeReceiver((kind === 'dataview' ? dataViewBuffer : typedArrayBuffer).call(object as never) as object)
      this.#ids.set(object, this.#nextId++)
      this.#writeView(object, kind)
      return
    }
    this.#ids.set(object, this.#nextId++)
    switch (kind) {
      case 'array': return this.#writeArray(object as unknown[])
      case 'object': return this.#writeObjectBody(object)
      case 'date': this.#tag(Tag.date); return this.writeDouble(Reflect.apply(dateGetTime, object, []) as number)
      case 'regexp': return this.#writeRegExp(object as RegExp)
      case 'map': return this.#writeMap(object as Map<unknown, unknown>)
      case 'set': return this.#writeSet(object as Set<unknown>)
      case 'arraybuffer': return this.#writeArrayBuffer(object as ArrayBuffer)
      case 'sharedarraybuffer': {
        const id = this.#delegate.getSharedArrayBufferId(object as SharedArrayBuffer)
        this.#tag(Tag.sharedArrayBuffer)
        return this.writeVarint(id)
      }
      case 'typedarray': case 'dataview': return this.#writeHostObject(object)
      case 'error': return this.#writeError(object as Error)
      case 'boolean': return this.#tag(Reflect.apply(Boolean.prototype.valueOf, object, []) === true ? Tag.trueObject : Tag.falseObject)
      case 'number': this.#tag(Tag.numberObject); return this.writeDouble(Reflect.apply(Number.prototype.valueOf, object, []) as number)
      case 'string': this.#tag(Tag.stringObject); return this.#writeString(Reflect.apply(String.prototype.valueOf, object, []) as string)
      case 'bigint': this.#tag(Tag.bigIntObject); return this.#writeBigIntContents(Reflect.apply(BigInt.prototype.valueOf, object, []) as bigint)
      case 'refused': return this.#cannotClone(object)
    }
  }

  #writeHostObject (object: object): void {
    this.#tag(Tag.hostObject)
    this.#delegate.writeHostObject(object)
  }

  /** The own enumerable properties of `object` named by `keys`, in that order; a key a getter deleted on the way is skipped. */
  #writeProperties (object: object, keys: readonly string[]): number {
    let written = 0
    for (const key of keys) {
      if (!hasOwn(object, key)) continue
      const value = (object as Record<string, unknown>)[key]
      const index = arrayIndex(key)
      if (index !== undefined) this.#writeNumber(index)
      else this.#writeString(key)
      this.#writeObject(value)
      written++
    }
    return written
  }

  #writeObjectBody (object: object): void {
    this.#tag(Tag.beginObject)
    const written = this.#writeProperties(object, Object.keys(object))
    this.#tag(Tag.endObject)
    this.writeVarint(written)
  }

  /** An array with no hole, no accessor to a getter and room to grow is written element by element; any other as its index keys. */
  #writeArray (array: unknown[]): void {
    const length = array.length
    let dense = Object.isExtensible(array)
    for (let at = 0; dense && at < length; at++) if (!propertyIsEnumerable.call(array, at)) dense = false
    if (!dense) {
      this.#tag(Tag.beginSparseArray)
      this.writeVarint(length)
      const written = this.#writeProperties(array, Object.keys(array))
      this.#tag(Tag.endSparseArray)
      this.writeVarint(written)
      this.writeVarint(length)
      return
    }
    this.#tag(Tag.beginDenseArray)
    this.writeVarint(length)
    for (let at = 0; at < length; at++) {
      if (!hasOwn(array, at)) { this.#tag(Tag.theHole); continue }
      this.#writeObject(array[at])
    }
    const written = this.#writeProperties(array, Object.keys(array).filter((key) => arrayIndex(key) === undefined))
    this.#tag(Tag.endDenseArray)
    this.writeVarint(written)
    this.writeVarint(length)
  }

  #writeRegExp (regExp: RegExp): void {
    this.#tag(Tag.regExp)
    this.#writeString(Reflect.apply(regExpSource, regExp, []))
    const flags = Reflect.apply(regExpFlags, regExp, []) as string
    let bits = 0
    for (const [letter, bit] of REGEXP_FLAG_BITS) if (flags.includes(letter)) bits |= bit
    this.writeVarint(bits)
  }

  #writeMap (map: Map<unknown, unknown>): void {
    this.#tag(Tag.beginMap)
    const entries = [...(Reflect.apply(mapEntries, map, []) as IterableIterator<[unknown, unknown]>)]
    for (const [key, value] of entries) {
      this.#writeObject(key)
      this.#writeObject(value)
    }
    this.#tag(Tag.endMap)
    this.writeVarint(entries.length * 2)
  }

  #writeSet (set: Set<unknown>): void {
    this.#tag(Tag.beginSet)
    const values = [...(Reflect.apply(setValues, set, []) as IterableIterator<unknown>)]
    for (const value of values) this.#writeObject(value)
    this.#tag(Tag.endSet)
    this.writeVarint(values.length)
  }

  #writeArrayBuffer (buffer: ArrayBuffer): void {
    const transferred = this.#transfers.get(buffer)
    if (transferred !== undefined) {
      this.#tag(Tag.arrayBufferTransfer)
      this.writeVarint(transferred)
      return
    }
    if (isDetached(buffer)) this.#delegate.throwDataCloneError('An ArrayBuffer is detached and could not be cloned.')
    const byteLength = Reflect.apply(arrayBufferByteLength, buffer, []) as number
    if (arrayBufferResizable !== undefined && arrayBufferMaxByteLength !== undefined && Reflect.apply(arrayBufferResizable, buffer, []) === true) {
      this.#tag(Tag.resizableArrayBuffer)
      this.writeVarint(byteLength)
      this.writeVarint(Reflect.apply(arrayBufferMaxByteLength, buffer, []) as number)
    } else {
      this.#tag(Tag.arrayBuffer)
      this.writeVarint(byteLength)
    }
    this.writeRawBytes(new Uint8Array(buffer, 0, byteLength))
  }

  /** The tag of a view: its kind, where it starts and how long it is in bytes, and whether its buffer is resizable. */
  #writeView (view: object, kind: Kind): void {
    const dataView = kind === 'dataview'
    const name = dataView ? 'DataView' : typedArrayName(view)
    const subtag = (ViewTag as Record<string, number | undefined>)[name ?? '']
    if (subtag === undefined) return this.#cannotClone(view)
    const buffer = (dataView ? dataViewBuffer : typedArrayBuffer).call(view as never)
    const resizable = arrayBufferResizable !== undefined && !isShared(buffer) && Reflect.apply(arrayBufferResizable, buffer, []) === true
    this.#tag(Tag.arrayBufferView)
    this.writeVarint(subtag)
    this.writeVarint(dataView ? dataViewByteOffset.call(view as DataView) : typedArrayByteOffset.call(view))
    this.writeVarint(dataView ? dataViewByteLength.call(view as DataView) : typedArrayByteLength.call(view))
    this.writeVarint(resizable ? ViewFlag.backedByResizableBuffer : 0)
  }

  /** The prototype by `name`, then `message` and `cause` when the error owns them as data, the stack when it is text. */
  #writeError (error: Error): void {
    this.#tag(Tag.error)
    const name = String(error.name)
    const prototype = ERROR_PROTOTYPES[name]
    if (prototype !== undefined) this.writeVarint(prototype)
    const message = Object.getOwnPropertyDescriptor(error, 'message')
    if (message !== undefined && 'value' in message) {
      this.writeVarint(ErrorTag.message)
      this.#writeString(String(message.value))
    }
    const stack: unknown = error.stack
    if (typeof stack === 'string') {
      this.writeVarint(ErrorTag.stack)
      this.#writeString(stack)
    }
    const cause = Object.getOwnPropertyDescriptor(error, 'cause')
    if (cause !== undefined && 'value' in cause) {
      this.writeVarint(ErrorTag.cause)
      this.#writeObject(cause.value)
    }
    this.writeVarint(ErrorTag.end)
  }
}

const ERROR_PROTOTYPES: Readonly<Record<string, number | undefined>> = {
  EvalError: ErrorTag.evalError,
  RangeError: ErrorTag.rangeError,
  ReferenceError: ErrorTag.referenceError,
  SyntaxError: ErrorTag.syntaxError,
  TypeError: ErrorTag.typeError,
  URIError: ErrorTag.uriError
}

function isShared (buffer: ArrayBufferLike): boolean {
  return typeof SharedArrayBuffer === 'function' && Object.prototype.toString.call(buffer) === '[object SharedArrayBuffer]'
}

/** How many bytes `value` takes as a varint. */
function varintLength (value: number): number {
  let length = 1
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) length++
  return length
}
