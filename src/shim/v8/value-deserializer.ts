// The reader half of V8's ValueSerializer: what `v8.deserialize` and `v8.Deserializer` read. It accepts what V8
// reads, versions 13 to 15 (the legacy tags `S` and `U` and the view tag without flags included), and refuses what V8
// refuses with Node's words: a malformed stream, an unknown tag, a reference to an object not read yet, a count that
// does not match what was read, a view that does not fit its buffer.

import { DESERIALIZE_ERROR, ErrorTag, OLDEST_VERSION, REGEXP_FLAG_BITS, Tag, VERSION_ERROR, ViewFlag, ViewTag, WIRE_VERSION } from './wire.js'
import { isArrayBuffer } from '../polyfills/brand-checks.js'

export interface DeserializerDelegate {
  /** Reads the payload of a host object, whose tag has been read; the object it makes. */
  readonly readHostObject: () => unknown
}

const REGEXP_KNOWN_BITS = REGEXP_FLAG_BITS.reduce((bits, [, bit]) => bits | bit, 0)
const DESCRIPTOR = { writable: true, enumerable: true, configurable: true } as const
const HIDDEN = { writable: true, enumerable: false, configurable: true } as const

const ERROR_CONSTRUCTORS: Readonly<Record<number, ErrorConstructor | undefined>> = {
  [ErrorTag.evalError]: EvalError,
  [ErrorTag.rangeError]: RangeError,
  [ErrorTag.referenceError]: ReferenceError,
  [ErrorTag.syntaxError]: SyntaxError,
  [ErrorTag.typeError]: TypeError,
  [ErrorTag.uriError]: URIError
}

type ViewConstructor = new (buffer: ArrayBufferLike, byteOffset?: number, length?: number) => ArrayBufferView

/** The class of each view tag, and its element size; a kind this engine lacks (`Float16Array` before it shipped) is absent. */
const VIEWS = new Map<number, { readonly make: ViewConstructor, readonly size: number, readonly dataView: boolean }>()
for (const [name, tag] of Object.entries(ViewTag)) {
  const make = (globalThis as unknown as Record<string, ViewConstructor | undefined>)[name]
  if (make === undefined) continue
  const size = name === 'DataView' ? 1 : (make as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT
  VIEWS.set(tag, { make, size, dataView: name === 'DataView' })
}

/** The errors `fail` threw: a stream that is not a value, as against an exception from a delegate or the engine. */
const dataFailures = new WeakSet<object>()

function fail (): never {
  const error = new Error(DESERIALIZE_ERROR)
  dataFailures.add(error)
  throw error
}

/** `new ArrayBuffer(length, { maxByteLength })`, which the language level of this package's types does not list. */
const ResizableArrayBuffer = ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer

export class ValueDeserializer {
  readonly #delegate: DeserializerDelegate
  readonly #bytes: Uint8Array
  readonly #view: DataView
  #position = 0
  #version = 0
  #nextId = 0
  /** Set once a version-13 stream needed the second reading (view flags, which V8's version-13 writer wrote by mistake); it stays set. */
  #flagsInVersion13 = false
  readonly #ids = new Map<number, unknown>()
  readonly #transfers = new Map<number, ArrayBuffer | SharedArrayBuffer>()

  constructor (bytes: Uint8Array, delegate: DeserializerDelegate) {
    this.#bytes = bytes
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    this.#delegate = delegate
  }

  getWireFormatVersion (): number {
    return this.#version
  }

  /** Where the next byte is, from the start of the bytes: what `_readRawBytes` answers. */
  get position (): number {
    return this.#position
  }

  /** A version before 13 is the legacy format, which Node's `Deserializer` does not read. */
  readHeader (): boolean {
    if (this.#position < this.#bytes.length && this.#bytes[this.#position] === Tag.version) {
      this.#position++
      const version = this.#tryVarint32()
      if (version === undefined || version > WIRE_VERSION) throw new Error(VERSION_ERROR)
      this.#version = version
    }
    if (this.#version < OLDEST_VERSION) throw new Error(VERSION_ERROR)
    return true
  }

  /**
   * A value. V8 once wrote view flags into version-13 streams, so when a version-13 value is refused as data, it is read
   * again from its start with the flags read. The ids the first reading took stay taken, and the second reading stays on
   * for the later values. An exception of a delegate or the engine is not retried.
   */
  readValue (): unknown {
    const start = this.#position
    try {
      try {
        return this.#readObject()
      } catch (thrown) {
        if (this.#version !== 13 || !isDataFailure(thrown)) throw thrown
      }
      this.#position = start
      this.#flagsInVersion13 = true
      return this.#readObject()
    } catch (thrown) {
      // Past the outermost read, a refused stream is an exception like any other: a value a delegate reads inside is not read again.
      if (isDataFailure(thrown)) throw new Error(DESERIALIZE_ERROR)
      throw thrown
    }
  }

  transferArrayBuffer (id: number, buffer: ArrayBuffer | SharedArrayBuffer): void {
    this.#transfers.set(id >>> 0, buffer)
  }

  /** A varint, the low 32 bits of it: what `readUint32` answers. */
  readUint32 (): number {
    const value = this.#tryVarint32()
    if (value === undefined) throw new Error('ReadUint32() failed')
    return value
  }

  /** A varint, the low 64 bits of it, as its two halves. */
  readUint64 (): [number, number] {
    const value = this.#tryVarint64()
    if (value === undefined) throw new Error('ReadUint64() failed')
    return [Number(value >> 32n), Number(value & 0xffffffffn)]
  }

  readDouble (): number {
    const value = this.#tryDouble()
    if (value === undefined) throw new Error('ReadDouble() failed')
    return value
  }

  /** Skips `length` bytes and answers where they start. */
  readRawBytes (length: number): number {
    if (!(length >= 0 && length <= this.#bytes.length - this.#position)) throw new Error('ReadRawBytes() failed')
    const start = this.#position
    this.#position += length
    return start
  }

  // ---- primitives

  /** Skips padding, then takes a tag; false at the end of the bytes. */
  #readTag (): number {
    while (this.#position < this.#bytes.length) {
      const tag = this.#bytes[this.#position++] as number
      if (tag !== Tag.padding) return tag
    }
    return fail()
  }

  /** The next tag past any padding, left in place; undefined at the end of the bytes. */
  #peekTag (): number | undefined {
    for (let at = this.#position; at < this.#bytes.length; at++) {
      const tag = this.#bytes[at] as number
      if (tag !== Tag.padding) return tag
    }
    return undefined
  }

  #tryVarint32 (): number | undefined {
    let value = 0
    let shift = 0
    for (;;) {
      if (this.#position >= this.#bytes.length) return undefined
      const byte = this.#bytes[this.#position++] as number
      if (shift < 32) value |= (byte & 0x7f) << shift
      shift += 7
      if ((byte & 0x80) === 0) return value >>> 0
    }
  }

  #readVarint32 (): number {
    return this.#tryVarint32() ?? fail()
  }

  #tryVarint64 (): bigint | undefined {
    let value = 0n
    let shift = 0n
    for (;;) {
      if (this.#position >= this.#bytes.length) return undefined
      const byte = this.#bytes[this.#position++] as number
      if (shift < 64n) value |= BigInt(byte & 0x7f) << shift
      shift += 7n
      if ((byte & 0x80) === 0) return value & 0xffffffffffffffffn
    }
  }

  #tryDouble (): number | undefined {
    if (this.#bytes.length - this.#position < 8) return undefined
    const value = this.#view.getFloat64(this.#position, true)
    this.#position += 8
    return value
  }

  #readZigZag (): number {
    const value = this.#readVarint32()
    return (value >>> 1) ^ -(value & 1)
  }

  #readBytes (length: number): number {
    if (length > this.#bytes.length - this.#position) fail()
    const start = this.#position
    this.#position += length
    return start
  }

  #readBigIntContents (): bigint {
    const bitfield = this.#readVarint32()
    const byteLength = bitfield >>> 1
    const start = this.#readBytes(byteLength)
    if (byteLength === 0) return (bitfield & 1) === 1 ? fail() : 0n
    let digits = ''
    for (let at = byteLength - 1; at >= 0; at--) digits += (this.#bytes[start + at] as number).toString(16).padStart(2, '0')
    const magnitude = BigInt(`0x${digits}`)
    return (bitfield & 1) === 1 ? -magnitude : magnitude
  }

  #readStringBody (tag: number): string {
    switch (tag) {
      case Tag.oneByteString: {
        const start = this.#readBytes(this.#readVarint32())
        return latin1(this.#bytes, start, this.#position)
      }
      case Tag.twoByteString: {
        const byteLength = this.#readVarint32()
        if ((byteLength & 1) !== 0) fail()
        const start = this.#readBytes(byteLength)
        return utf16(this.#bytes, start, this.#position)
      }
      case Tag.utf8String: {
        const start = this.#readBytes(this.#readVarint32())
        // A byte-order mark at the start of the text is a character of it, as V8 reads it.
        return new TextDecoder('utf-8', { ignoreBOM: true }).decode(this.#bytes.subarray(start, this.#position))
      }
      default: return fail()
    }
  }

  /** A string where V8 reads a string: any value is read (a count tag may come first), and it must be a string. */
  #readString (): string {
    const value = this.#readObject()
    if (typeof value !== 'string') fail()
    return value
  }

  #newId (value: unknown): number {
    const id = this.#nextId++
    this.#ids.set(id, value)
    return id
  }

  // ---- values

  /** A value, and when it is an array buffer, the view that follows it. */
  #readObject (): unknown {
    const value = this.#readObjectInternal()
    if (this.#peekTag() === Tag.arrayBufferView && typeof value === 'object' && value !== null && isArrayBuffer(value)) {
      this.#readTag()
      return this.#readView(value as ArrayBuffer)
    }
    return value
  }

  #readObjectInternal (): unknown {
    const tag = this.#readTag()
    switch (tag) {
      case Tag.verifyObjectCount: this.#readVarint32(); return this.#readObject()
      case Tag.undefined: return undefined
      case Tag.null: return null
      case Tag.true: return true
      case Tag.false: return false
      case Tag.int32: return this.#readZigZag()
      case Tag.uint32: return this.#readVarint32()
      case Tag.double: return this.#tryDouble() ?? fail()
      case Tag.bigInt: return this.#readBigIntContents()
      case Tag.utf8String: case Tag.oneByteString: case Tag.twoByteString: return this.#readStringBody(tag)
      case Tag.objectReference: {
        const id = this.#readVarint32()
        if (!this.#ids.has(id)) fail()
        return this.#ids.get(id)
      }
      case Tag.beginObject: return this.#readPlainObject()
      case Tag.beginDenseArray: return this.#readDenseArray()
      case Tag.beginSparseArray: return this.#readSparseArray()
      case Tag.date: { const date = new Date(this.#tryDouble() ?? fail()); this.#newId(date); return date }
      case Tag.trueObject: { const wrapper = Object(true) as boolean; this.#newId(wrapper); return wrapper }
      case Tag.falseObject: { const wrapper = Object(false) as boolean; this.#newId(wrapper); return wrapper }
      case Tag.numberObject: { const wrapper = Object(this.#tryDouble() ?? fail()) as number; this.#newId(wrapper); return wrapper }
      case Tag.bigIntObject: { const wrapper = Object(this.#readBigIntContents()) as bigint; this.#newId(wrapper); return wrapper }
      case Tag.stringObject: { const wrapper = Object(this.#readString()) as string; this.#newId(wrapper); return wrapper }
      case Tag.regExp: return this.#readRegExp()
      case Tag.beginMap: return this.#readMap()
      case Tag.beginSet: return this.#readSet()
      case Tag.arrayBuffer: return this.#readArrayBuffer(false)
      case Tag.resizableArrayBuffer: return this.#readArrayBuffer(true)
      case Tag.arrayBufferTransfer: {
        const id = this.#readVarint32()
        const buffer = this.#transfers.get(id)
        if (buffer === undefined) fail()
        this.#newId(buffer)
        return buffer
      }
      case Tag.hostObject: return this.#readHostObject()
      case Tag.error: return this.#readError()
      default: this.#position--; return fail()
    }
  }

  /** Every key and value up to the closing tag, as own data properties (`__proto__` among them), each key once; how many there were. */
  #readProperties (holder: object, endTag: number): number {
    let count = 0
    for (;;) {
      const next = this.#peekTag()
      if (next === undefined) fail()
      if (next === endTag) {
        this.#readTag()
        return count
      }
      const key = this.#readObject()
      if (typeof key !== 'string' && typeof key !== 'number') fail()
      const value = this.#readObject()
      // V8 defines a property only when an own lookup finds nothing: a repeated key, an index over an element already
      // read and an array's `length` all refuse the stream.
      if (Object.hasOwn(holder, key)) fail()
      // orivon:locked-global -- defines an own property of the value being read, never of a page global
      Object.defineProperty(holder, key, { value, ...DESCRIPTOR })
      count++
    }
  }

  #readPlainObject (): object {
    const object = {}
    this.#newId(object)
    const count = this.#readProperties(object, Tag.endObject)
    if (this.#readVarint32() !== count) fail()
    return object
  }

  #readDenseArray (): unknown[] {
    const length = this.#readVarint32()
    if (length > this.#bytes.length - this.#position) fail()
    const array = new Array<unknown>(length)
    this.#newId(array)
    for (let at = 0; at < length; at++) {
      if (this.#peekTag() === Tag.theHole) {
        this.#readTag()
        continue
      }
      const element = this.#readObject()
      if (this.#version < 11 && element === undefined) continue
      array[at] = element
    }
    const count = this.#readProperties(array, Tag.endDenseArray)
    if (this.#readVarint32() !== count || this.#readVarint32() !== length) fail()
    return array
  }

  #readSparseArray (): unknown[] {
    const length = this.#readVarint32()
    const array = new Array<unknown>(length)
    this.#newId(array)
    const count = this.#readProperties(array, Tag.endSparseArray)
    if (this.#readVarint32() !== count || this.#readVarint32() !== length) fail()
    return array
  }

  #readRegExp (): RegExp {
    const id = this.#nextId++
    const source = this.#readString()
    const bits = this.#readVarint32()
    if ((bits & ~REGEXP_KNOWN_BITS) !== 0 || ((bits & 16) !== 0 && (bits & 256) !== 0)) fail()
    let flags = ''
    for (const [letter, bit] of REGEXP_FLAG_BITS) if ((bits & bit) !== 0) flags += letter
    const regExp = new RegExp(source, flags)
    this.#ids.set(id, regExp)
    return regExp
  }

  #readMap (): Map<unknown, unknown> {
    const map = new Map<unknown, unknown>()
    this.#newId(map)
    let read = 0
    while (this.#peekTag() !== Tag.endMap) {
      if (this.#peekTag() === undefined) fail()
      const key = this.#readObject()
      map.set(key, this.#readObject())
      read += 2
    }
    this.#readTag()
    if (this.#readVarint32() !== read) fail()
    return map
  }

  #readSet (): Set<unknown> {
    const set = new Set<unknown>()
    this.#newId(set)
    let read = 0
    while (this.#peekTag() !== Tag.endSet) {
      if (this.#peekTag() === undefined) fail()
      set.add(this.#readObject())
      read++
    }
    this.#readTag()
    if (this.#readVarint32() !== read) fail()
    return set
  }

  #readArrayBuffer (resizable: boolean): ArrayBuffer {
    const id = this.#nextId++
    const byteLength = this.#readVarint32()
    const maxByteLength = resizable ? this.#readVarint32() : byteLength
    if (byteLength > maxByteLength) fail()
    const start = this.#readBytes(byteLength)
    let buffer: ArrayBuffer
    try { buffer = resizable ? new ResizableArrayBuffer(byteLength, { maxByteLength }) : new ArrayBuffer(byteLength) } catch { return fail() }
    new Uint8Array(buffer).set(this.#bytes.subarray(start, start + byteLength))
    this.#ids.set(id, buffer)
    return buffer
  }

  /** The view tag that follows a buffer: its kind (a byte, as V8 reads it), offset and length in bytes, and, from version 14 (or in the second reading of a version-13 value), its flags. */
  #readView (buffer: ArrayBuffer): ArrayBufferView {
    const id = this.#nextId++
    const kind = VIEWS.get(this.#readVarint32() & 0xff)
    const byteOffset = this.#readVarint32()
    const byteLength = this.#readVarint32()
    const flags = this.#version >= 14 || this.#flagsInVersion13 ? this.#readVarint32() : 0
    if (kind === undefined || byteOffset % kind.size !== 0 || byteLength % kind.size !== 0) fail()
    if (byteOffset > buffer.byteLength || byteLength > buffer.byteLength - byteOffset) fail()
    const tracking = (flags & ViewFlag.lengthTracking) !== 0
    const resizable = (buffer as { resizable?: boolean }).resizable === true
    const backed = (flags & ViewFlag.backedByResizableBuffer) !== 0
    if (backed !== resizable || (tracking && !backed)) fail()
    const view = tracking ? new kind.make(buffer, byteOffset) : new kind.make(buffer, byteOffset, kind.dataView ? byteLength : byteLength / kind.size)
    this.#ids.set(id, view)
    return view
  }

  #readHostObject (): object {
    const id = this.#nextId++
    const object = this.#delegate.readHostObject()
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null) fail()
    this.#ids.set(id, object)
    return object as object
  }

  /** The prototype, message, stack and cause, each at most once and in that order, then the end (each tag a byte, as V8 reads it); the error exists from its first field on, so a cause may be the error itself. */
  #readError (): Error {
    const id = this.#nextId++
    let make: ErrorConstructor = Error
    let error: Error | undefined
    let stack: string | undefined
    let last = 0
    const create = (): Error => {
      if (error === undefined) {
        error = new make()
        this.#ids.set(id, error)
      }
      return error
    }
    /** Takes the field of this rank: one that is not past the last field read refuses the stream. */
    const field = (rank: number): void => {
      if (rank <= last) fail()
      last = rank
    }
    for (;;) {
      const tag = this.#readVarint32() & 0xff
      if (tag === ErrorTag.end) break
      const prototype = ERROR_CONSTRUCTORS[tag]
      if (prototype !== undefined) {
        field(1)
        make = prototype
      } else if (tag === ErrorTag.message) {
        field(2)
        const holder = create()
        Object.defineProperty(holder, 'message', { value: this.#readString(), ...HIDDEN })
      } else if (tag === ErrorTag.stack) {
        field(3)
        stack = this.#readString()
        create().stack = stack
      } else if (tag === ErrorTag.cause) {
        field(4)
        const holder = create()
        Object.defineProperty(holder, 'cause', { value: this.#readObject(), ...HIDDEN })
      } else {
        fail()
      }
    }
    const result = create()
    if (stack === undefined) result.stack = undefined as unknown as string
    return result
  }
}

function isDataFailure (thrown: unknown): boolean {
  return typeof thrown === 'object' && thrown !== null && dataFailures.has(thrown)
}

/** Latin-1 text from bytes: each byte is the code unit of the same number. */
function latin1 (bytes: Uint8Array, start: number, end: number): string {
  let text = ''
  for (let at = start; at < end; at += 8192) text += String.fromCharCode(...bytes.subarray(at, Math.min(at + 8192, end)))
  return text
}

/** UTF-16 text from little-endian bytes, lone surrogates kept. */
function utf16 (bytes: Uint8Array, start: number, end: number): string {
  let text = ''
  const units: number[] = []
  for (let at = start; at < end; at += 2) {
    units.push((bytes[at] as number) | ((bytes[at + 1] as number) << 8))
    if (units.length === 8192) { text += String.fromCharCode(...units); units.length = 0 }
  }
  return text + String.fromCharCode(...units)
}
