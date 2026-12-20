// Things a program does with `v8.Serializer`, `v8.Deserializer` and the Default classes, each run against the shim and
// against `node:v8` and reduced to a string both must produce alike (serdes.test.ts).

import { inspect } from 'node:util'

interface Api {
  Serializer: new (...args: any[]) => any
  Deserializer: new (...args: any[]) => any
  DefaultSerializer: new (...args: any[]) => any
  DefaultDeserializer: new (...args: any[]) => any
  serialize: (value: unknown) => ArrayBufferView
  deserialize: (buffer: ArrayBufferView) => unknown
  Buffer: { from: (value: string | ArrayBufferLike, encoding?: any, length?: number) => Uint8Array, alloc: (size: number) => Uint8Array }
}

const hex = (view: ArrayBufferView): string => Array.from(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), (byte) => byte.toString(16).padStart(2, '0')).join('')

function show (value: unknown): string {
  if (ArrayBuffer.isView(value)) return `${value.constructor.name === 'Buffer' ? 'Buffer' : value.constructor.name}:${hex(value)}`
  if (value instanceof Error) return `${value.constructor.name}[${String((value as { code?: unknown }).code)}]: ${value.message}`
  return inspect(value, { depth: 4, breakLength: Infinity })
}

function attempt (run: () => unknown): string {
  try { return show(run()) } catch (thrown) { return `threw ${show(thrown)}` }
}

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)

export const SCENARIOS: ReadonlyArray<readonly [string, (api: Api) => string]> = [
  ['the shape of Serializer', ({ Serializer }) => {
    const ser = new Serializer()
    return JSON.stringify([
      Object.getOwnPropertyNames(ser), Object.getOwnPropertyNames(Serializer.prototype),
      Object.getOwnPropertyNames(Serializer.prototype).map((name) => [Object.getOwnPropertyDescriptor(Serializer.prototype, name)!.enumerable, typeof ser[name] === 'function' ? ser[name].length : -1]),
      Serializer.length, Serializer.name, ser._getDataCloneError === Error, Object.getPrototypeOf(ser) === Serializer.prototype
    ])
  }],
  ['the shape of Deserializer', ({ Deserializer }) => {
    const buffer = bytes(0xff, 0x0f, 0x5f)
    const der = new Deserializer(buffer)
    return JSON.stringify([
      Object.getOwnPropertyNames(der), Object.getOwnPropertyNames(Deserializer.prototype),
      Object.getOwnPropertyNames(Deserializer.prototype).map((name) => [Object.getOwnPropertyDescriptor(Deserializer.prototype, name)!.enumerable, der[name]?.length]),
      Deserializer.length, Deserializer.name, der.buffer === buffer
    ])
  }],
  ['the shape of the Default classes', ({ DefaultSerializer, DefaultDeserializer, Serializer, Deserializer }) => JSON.stringify([
    Object.getOwnPropertyNames(DefaultSerializer.prototype), Object.getOwnPropertyNames(DefaultDeserializer.prototype),
    Object.getPrototypeOf(DefaultSerializer) === Serializer, Object.getPrototypeOf(DefaultDeserializer) === Deserializer,
    DefaultSerializer.length, DefaultDeserializer.length, /^class\b/.test(Function.prototype.toString.call(DefaultSerializer))
  ])],
  ['a class called without new', ({ Serializer, Deserializer, DefaultSerializer }) => [
    attempt(() => (Serializer as unknown as () => unknown)()), attempt(() => (Deserializer as unknown as (b: unknown) => unknown)(bytes(1))),
    attempt(() => (DefaultSerializer as unknown as () => unknown)())
  ].join('\n')],
  ['a method on the wrong object', ({ Serializer, Deserializer }) => [
    attempt(() => Serializer.prototype.writeHeader.call({})), attempt(() => Deserializer.prototype.readHeader.call({})),
    attempt(() => Serializer.prototype.writeUint32.call(new Deserializer(bytes(0xff, 0x0f)), 1))
  ].join('\n')],
  ['the arguments of the Serializer', ({ Serializer, Buffer }) => {
    const ser = new Serializer()
    return [
      attempt(() => ser.writeUint32('7')), attempt(() => ser.writeUint32(-1)), attempt(() => ser.writeUint32(2 ** 32 + 5)), attempt(() => ser.writeUint32(1.9)),
      attempt(() => ser.writeUint32(Symbol('s'))), attempt(() => ser.writeUint32(1n)), attempt(() => ser.writeDouble('1.5')), attempt(() => ser.writeUint64(1, 2)),
      attempt(() => ser.writeUint64('3', -1)), attempt(() => ser.writeRawBytes(5)), attempt(() => ser.writeRawBytes([1, 2])), attempt(() => ser.writeRawBytes(new DataView(new ArrayBuffer(2)))),
      attempt(() => ser.writeRawBytes(new Uint16Array([0x0102]))), attempt(() => ser.writeRawBytes(Buffer.from('hi'))),
      attempt(() => ser.transferArrayBuffer(1, {})), attempt(() => ser.transferArrayBuffer(1, new SharedArrayBuffer(1))), attempt(() => ser.transferArrayBuffer(1)),
      attempt(() => ser._setTreatArrayBufferViewsAsHostObjects('yes')), attempt(() => ser.releaseBuffer()), attempt(() => ser.releaseBuffer())
    ].join('\n')
  }],
  ['the arguments of the Deserializer', ({ Deserializer }) => {
    const der = new Deserializer(bytes(0xff, 0x0f, 0x01, 0x02, 0x03, 0x04, 0x05))
    return [
      attempt(() => new Deserializer(5)), attempt(() => new Deserializer([1, 2])), attempt(() => new Deserializer(new ArrayBuffer(4))), attempt(() => new Deserializer()),
      attempt(() => der.getWireFormatVersion()), attempt(() => der.readHeader()), attempt(() => der.getWireFormatVersion()), attempt(() => der.readUint32()),
      attempt(() => der._readRawBytes('2')), attempt(() => der._readRawBytes(-1)), attempt(() => der._readRawBytes(1.9)), attempt(() => der.readRawBytes(1)),
      attempt(() => der.readRawBytes(100)), attempt(() => der.readUint32()), attempt(() => der.readUint32()), attempt(() => der.readDouble()), attempt(() => der.readUint64()),
      attempt(() => der.transferArrayBuffer(1, {})), attempt(() => der.transferArrayBuffer(1, new ArrayBuffer(1))), attempt(() => der.transferArrayBuffer('1', new SharedArrayBuffer(1)))
    ].join('\n')
  }],
  ['raw values written and read back', ({ Serializer, Deserializer, Buffer }) => {
    const ser = new Serializer()
    ser.writeHeader()
    ser.writeUint32(300); ser.writeUint32(0xffffffff); ser.writeUint64(0x12345678, 0x9abcdef0); ser.writeUint64(0, 0); ser.writeDouble(-1.5); ser.writeDouble(NaN)
    ser.writeRawBytes(Buffer.from('xyz')); ser.writeRawBytes(new Uint8Array(0))
    const out = ser.releaseBuffer()
    const der = new Deserializer(out)
    return [
      hex(out), String(der.readHeader()), String(der.readUint32()), String(der.readUint32()), JSON.stringify(der.readUint64()), JSON.stringify(der.readUint64()),
      String(der.readDouble()), String(der.readDouble()), show(der.readRawBytes(3)), show(der.readRawBytes(0)), attempt(() => der.readRawBytes(1))
    ].join('\n')
  }],
  ['a value written and read on the base classes', ({ Serializer, Deserializer }) => {
    const ser = new Serializer()
    ser.writeHeader()
    const results = [ser.writeValue({ a: [1, 'x', new Map([[1, 2]])] }), ser.writeValue(new Uint8Array([1, 2]))]
    const out = ser.releaseBuffer()
    const der = new Deserializer(out)
    return [String(results), hex(out), String(der.readHeader()), show(der.readValue()), show(der.readValue()), attempt(() => der.readValue())].join('\n')
  }],
  ['views as host objects with no delegate', ({ Serializer }) => {
    const ser = new Serializer()
    ser._setTreatArrayBufferViewsAsHostObjects(true)
    ser.writeHeader()
    return [attempt(() => ser.writeValue(new Uint8Array(2))), attempt(() => ser.writeValue([new Float64Array(1)])), hex(ser.releaseBuffer())].join('\n')
  }],
  ['host objects through the delegates', ({ Serializer, Deserializer }) => {
    class Writer extends Serializer {
      constructor () { super(); this._setTreatArrayBufferViewsAsHostObjects(true) }
      _writeHostObject (view: ArrayBufferView): void {
        this.writeUint32(view.byteLength); this.writeDouble(0.25); this.writeUint64(7, 9)
        this.writeRawBytes(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      }
    }
    class Reader extends Deserializer {
      _readHostObject (): unknown {
        const length = this.readUint32()
        const double = this.readDouble()
        const wide = this.readUint64()
        return { length, double, wide, raw: show(this.readRawBytes(length)) }
      }
    }
    const ser = new Writer()
    ser.writeHeader()
    ser.writeValue({ list: [new Uint8Array([1, 2, 3]), new Int16Array([5])] })
    const out = ser.releaseBuffer()
    const der = new Reader(out)
    der.readHeader()
    return [hex(out), show(der.readValue())].join('\n')
  }],
  ['host objects the delegate gets wrong', ({ Serializer, Deserializer }) => {
    const makeReader = (read: (this: any) => unknown): any => {
      const der = new Deserializer(bytes(0xff, 0x0f, 0x5c, 0x00, 0x5c, 0x00))
      der._readHostObject = read
      der.readHeader()
      return der
    }
    const ser = new Serializer()
    ser._setTreatArrayBufferViewsAsHostObjects(true)
    ser._writeHostObject = function () { throw new RangeError('no host') }
    return [
      attempt(() => ser.writeValue(new Uint8Array(1))),
      attempt(() => makeReader(() => 5).readValue()), attempt(() => makeReader(() => null).readValue()), attempt(() => makeReader(() => undefined).readValue()),
      attempt(() => makeReader(() => ({ ok: true })).readValue()), attempt(() => makeReader(() => () => 1).readValue()),
      attempt(() => makeReader(() => { throw new SyntaxError('mine') }).readValue()), attempt(() => makeReader(function (this: any) { return this.getWireFormatVersion() as object }).readValue())
    ].join('\n')
  }],
  ['_getDataCloneError', ({ Serializer }) => {
    class Mine extends Serializer {
      _getDataCloneError = class DataCloneFail extends Error { override name = 'DataCloneFail' }
    }
    const seen: unknown[] = []
    const ser = new Serializer()
    ser._getDataCloneError = function (this: unknown, message: string) { seen.push(this === ser, message); return new RangeError(`custom ${message}`) }
    const plain = new Serializer()
    plain._getDataCloneError = (message: string) => `a string: ${message}`
    return [
      attempt(() => new Mine().writeValue(() => 1)), attempt(() => ser.writeValue(Symbol('s'))), JSON.stringify(seen), attempt(() => new Serializer().writeValue(() => 1)),
      (() => { try { plain.writeValue(Promise.resolve()) } catch (thrown) { return `thrown ${typeof thrown} ${String(thrown)}` } return 'no throw' })()
    ].join('\n')
  }],
  ['shared array buffers', ({ Serializer, Deserializer }) => {
    const shared = new SharedArrayBuffer(4)
    const ser = new Serializer()
    ser.writeHeader()
    const first = attempt(() => ser.writeValue(shared))
    ser._getSharedArrayBufferId = (buffer: unknown) => { void buffer; return 3 }
    const second = attempt(() => ser.writeValue(shared))
    const third = attempt(() => ser.writeValue({ nested: shared }))
    ser._getSharedArrayBufferId = () => 2 ** 32 + 1
    const fourth = attempt(() => ser.writeValue(shared))
    const out = ser.releaseBuffer()
    const der = new Deserializer(out)
    der.readHeader()
    const read = attempt(() => der.readValue())
    const der2 = new Deserializer(out)
    der2.readHeader()
    der2.transferArrayBuffer(3, shared)
    return [first, second, third, fourth, hex(out), read, attempt(() => der2.readValue()), attempt(() => der2.readValue() === shared)].join('\n')
  }],
  ['transferred array buffers', ({ Serializer, Deserializer }) => {
    const first = new ArrayBuffer(2)
    const second = new ArrayBuffer(3)
    const ser = new Serializer()
    ser.writeHeader()
    ser.transferArrayBuffer(4, first)
    ser.transferArrayBuffer(0xffffffff, second)
    ser.writeValue([first, second, first, new Uint8Array(first)])
    const out = ser.releaseBuffer()
    const der = new Deserializer(out)
    der.readHeader()
    const replacement = new ArrayBuffer(2)
    der.transferArrayBuffer(4, replacement)
    der.transferArrayBuffer(0xffffffff, second)
    const value = der.readValue() as unknown[]
    return [hex(out), String(value[0] === replacement), String(value[1] === second), String(value[2] === replacement), show(value[3]), String(value.length)].join('\n')
  }],
  ['reading what is not there', ({ Deserializer }) => {
    const der = new Deserializer(bytes(0xff, 0x0f))
    return [attempt(() => der.readValue()), attempt(() => der.readHeader()), attempt(() => der.readHeader()), attempt(() => der.readValue())].join('\n')
  }],
  ['the header read twice and the version', ({ Deserializer }) => {
    const der = new Deserializer(bytes(0xff, 0x0e, 0xff, 0x0f, 0x5f))
    return [attempt(() => der.readHeader()), attempt(() => der.getWireFormatVersion()), attempt(() => der.readHeader()), attempt(() => der.getWireFormatVersion()), attempt(() => der.readValue())].join('\n')
  }],
  ['serialize and deserialize of views', ({ serialize, deserialize, Buffer }) => {
    const value = [new Uint8Array([1, 2]), Buffer.from('ab'), new Int16Array([-1, 2]), new DataView(new ArrayBuffer(3), 1, 2), new Float64Array([0.5]), new BigInt64Array([5n])]
    const out = serialize(value)
    return [hex(out), show(out.constructor.name === 'Buffer'), show(deserialize(out) as unknown[])].join('\n')
  }],
  ['deserialize of an unaligned view', ({ serialize, deserialize, Buffer }) => {
    const out = serialize([new Int32Array([7, 8]), new Uint16Array([9])])
    const padded = Buffer.alloc(out.byteLength + 1)
    padded.set(new Uint8Array(out.buffer, out.byteOffset, out.byteLength), 1)
    const view = new Uint8Array(padded.buffer, padded.byteOffset + 1, out.byteLength)
    const read = deserialize(view) as ArrayBufferView[]
    return [show(read), String(read.every((item) => item.byteOffset % (item as Int32Array).BYTES_PER_ELEMENT === 0))].join('\n')
  }],
  ['deserialize of other containers', ({ serialize, deserialize, Buffer }) => {
    const out = serialize({ a: 1 })
    const asView = new Uint8Array(out.buffer, out.byteOffset, out.byteLength)
    const asData = new DataView(out.buffer, out.byteOffset, out.byteLength)
    return [show(deserialize(asView)), show(deserialize(asData)), attempt(() => deserialize(out.buffer as unknown as ArrayBufferView)), attempt(() => deserialize('x' as unknown as ArrayBufferView)), attempt(() => deserialize(undefined as unknown as ArrayBufferView)), attempt(() => deserialize(Buffer.alloc(0)))].join('\n')
  }],
  ['the default host-object table', ({ DefaultSerializer, DefaultDeserializer, Buffer }) => {
    const ser = new DefaultSerializer()
    ser.writeHeader()
    class Odd extends Uint8Array {}
    const results = [attempt(() => ser.writeValue(new Odd(2))), attempt(() => ser.writeValue(Buffer.from('z'))), attempt(() => ser.writeValue(new Uint8Array(0)))]
    const out = ser.releaseBuffer()
    const der = new DefaultDeserializer(out)
    der.readHeader()
    return [...results, hex(out), show(der.readValue()), show(der.readValue()), show(der.readValue())].join('\n')
  }],
  ['the default table read with a bad index', ({ DefaultDeserializer }) => {
    return [14, 99, 0, 9, 10].map((index) => {
      const der = new DefaultDeserializer(bytes(0xff, 0x0f, 0x5c, index, 0x02, 0x01, 0x02))
      der.readHeader()
      return attempt(() => der.readValue())
    }).join('\n')
  }],
  ['the default table read with a length that is no whole element', ({ DefaultDeserializer }) => {
    const der = new DefaultDeserializer(bytes(0xff, 0x0f, 0x5c, 0x05, 0x03, 0x01, 0x02, 0x03))
    der.readHeader()
    return attempt(() => der.readValue())
  }],
  ['a version 13 value refused as data is read again with its view flags', ({ Deserializer }) => {
    const reads = (text: string, count: number, delegate?: (der: InstanceType<typeof Deserializer>, log: string[]) => unknown): string => {
      const log: string[] = []
      class Reading extends Deserializer { _readHostObject (): unknown { return delegate?.(this, log) } }
      const der = new Reading(bytes(...(text.replace(/\s+/g, '').match(/../g) ?? []).map((pair) => parseInt(pair, 16))))
      der.readHeader()
      for (let at = 0; at < count; at++) log.push(attempt(() => layout(der.readValue())))
      return log.join(' | ')
    }
    const flagged = 'ff0d 7e 04 08 01020304 56 42 00 04 02'
    const plain = '42 02 0102 56 42 00 02'
    const lines = [reads(flagged, 1), reads(`${flagged} ${plain} 7b`, 3), reads(`ff0d ${plain} 7e 04 08 01020304 56 42 00 04 02`, 3)]
    for (const id of [0, 1, 2, 3, 4, 5]) lines.push(reads(`ff0d 41 02 7e 04 08 01020304 56 42 00 04 02 5e 0${id} 24 00 02`, 1))
    lines.push(reads('ff0d 5c 00', 2, (der, log) => { log.push('delegate'); throw new RangeError('delegate') }))
    lines.push(reads('ff0d 41 02 7e 04 08 01020304 56 42 00 04 02 5c 00 24 00 02', 1, (der, log) => { log.push('delegate'); throw new RangeError('delegate') }))
    lines.push(reads('ff0d 5c 00 58', 2, (der, log) => { log.push('delegate'); return der.readValue() }))
    lines.push(reads('ff0d 41 02 5c 00 7e 04 08 01020304 56 42 00 04 02 24 00 02', 1, (der, log) => { log.push('delegate'); return der.readValue() }))
    return lines.join('\n')
  }]
]

/** A value as its layout: what it holds, and for a view whether its buffer resizes; a value that holds itself says so. */
function layout (value: unknown, holder?: unknown): string {
  if (value === holder) return 'the holder'
  if (ArrayBuffer.isView(value)) return `${show(value)}${(value.buffer as { resizable?: boolean }).resizable === true ? ' of a resizable buffer' : ''}`
  if (value instanceof ArrayBuffer) return `ArrayBuffer ${value.byteLength} of ${(value as { maxByteLength?: number }).maxByteLength}`
  if (Array.isArray(value)) return `[${Array.from({ length: value.length }, (_, at) => at in value ? layout(value[at], value) : 'a hole').join(', ')}]`
  return show(value)
}
