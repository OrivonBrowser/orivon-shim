// The shim's Buffer beside Node's, call for call: the same argument (a number of every awkward kind, a string, an
// object, nothing) goes to both, and what each returns or throws (class, code and message) must be equal. One case is
// one comparison; the failures name the call and print both answers.

import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { Buffer as ShimBuffer } from '../buffer.js'

type Class = typeof Buffer

function show (value: unknown): string {
  if (value instanceof Uint8Array) return `${value.constructor.name}:${Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')}`
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'number' && Object.is(value, -0)) return '-0'
  if (Array.isArray(value)) return `[${value.map(show).join(',')}]`
  if (typeof value === 'object' && value !== null) return JSON.stringify(value)
  return JSON.stringify(value) ?? String(value)
}

function run (call: () => unknown): string {
  try {
    return `ok ${show(call())}`
  } catch (error) {
    const caught = error as { name: string, code?: string, message: string }
    return `throw ${caught.name} ${caught.code} ${caught.message}`
  }
}

/** A size that is a number past a million is a real allocation (and a real fill in `concat`): left out of the calls that make one. */
const huge = (value: unknown): boolean => typeof value === 'number' && value > 1e6

const ODD: unknown[] = [undefined, null, 0, 1, -1, 2, 3, 4, 7, 8, 9, 1.5, NaN, Infinity, -Infinity, '1', 'a', true, {}, [], 2 ** 32, 2 ** 31, -(2 ** 31), 2 ** 53, 10]
const sample = (B: Class): Buffer => B.from([1, 2, 3, 4, 5, 6, 7, 8, 250, 251])

const cases: Array<[string, (B: Class) => unknown]> = []
const add = (name: string, call: (B: Class) => unknown): void => { cases.push([name, call]) }

for (const o of ODD) {
  const tag = show(o)
  for (const m of ['readUInt8', 'readInt8', 'readUInt16LE', 'readUInt16BE', 'readInt16LE', 'readInt16BE', 'readUInt32LE', 'readUInt32BE', 'readInt32LE', 'readInt32BE', 'readFloatLE', 'readFloatBE', 'readDoubleLE', 'readDoubleBE', 'readBigUInt64LE', 'readBigInt64BE', 'readBigUint64BE']) {
    add(`${m}(${tag})`, (B) => (sample(B) as any)[m](o))
  }
  for (const m of ['readUIntLE', 'readUIntBE', 'readIntLE', 'readIntBE']) {
    for (const l of [undefined, 0, 1, 3, 5, 6, 7, '3']) add(`${m}(${tag},${show(l)})`, (B) => (sample(B) as any)[m](o, l))
  }
  for (const m of ['writeUInt8', 'writeInt8', 'writeUInt16LE', 'writeInt16BE', 'writeUInt32LE', 'writeInt32BE', 'writeFloatLE', 'writeDoubleBE']) {
    for (const off of [undefined, 0, 1, 9, -1, 1.5]) add(`${m}(${tag},${show(off)})`, (B) => { const x = B.alloc(10); const r = (x as any)[m](o, off); return [r, x] })
  }
  for (const m of ['writeUIntLE', 'writeUIntBE', 'writeIntLE', 'writeIntBE']) {
    for (const l of [1, 3, 5, 6, 7, undefined]) add(`${m}(${tag},0,${show(l)})`, (B) => { const x = B.alloc(10); const r = (x as any)[m](o, 0, l); return [r, x] })
  }
  add(`writeBigUInt64LE(${tag})`, (B) => { const x = B.alloc(10); return [x.writeBigUInt64LE(o as bigint), x] })
  add(`slice(${tag})`, (B) => sample(B).slice(o as number))
  add(`subarray(1,${tag})`, (B) => sample(B).subarray(1, o as number))
  if (!huge(o)) add(`alloc(${tag})`, (B) => B.alloc(o as number).length)
  if (!huge(o)) add(`allocUnsafe(${tag})`, (B) => B.allocUnsafe(o as number).length)
  if (!huge(o)) add(`allocUnsafeSlow(${tag})`, (B) => B.allocUnsafeSlow(o as number).length)
  add(`from(${tag})`, (B) => B.from(o as string))
  add(`from(ab,${tag},${tag})`, (B) => B.from(new ArrayBuffer(8), o as number, o as number))
  add(`from(str,${tag})`, (B) => B.from('abc', o as BufferEncoding))
  if (!huge(o)) add(`concat(list,${tag})`, (B) => B.concat([B.from('a'), B.from('b')], o as number))
  add(`concat(${tag})`, (B) => B.concat(o as Buffer[]))
  add(`compare(${tag})`, (B) => B.compare(sample(B), o as Buffer))
  add(`compare5(${tag})`, (B) => sample(B).compare(B.from([1, 2, 3]), o as number, o as number, o as number, o as number))
  add(`compare1(${tag})`, (B) => sample(B).compare(o as Buffer))
  add(`equals(${tag})`, (B) => sample(B).equals(o as Buffer))
  add(`copy(${tag})`, (B) => { const t = B.alloc(5); const n = sample(B).copy(t, o as number, o as number, o as number); return [n, t] })
  add(`copy(target ${tag})`, (B) => sample(B).copy(o as Buffer))
  add(`swap16`, (B) => B.from([1, 2, 3]).swap16())
  add(`swap32`, (B) => B.from([1, 2, 3]).swap32())
  add(`swap64`, (B) => B.from([1, 2, 3]).swap64())
  add(`swapok`, (B) => [B.from([1, 2, 3, 4, 5, 6, 7, 8]).swap16(), B.from([1, 2, 3, 4, 5, 6, 7, 8]).swap32(), B.from([1, 2, 3, 4, 5, 6, 7, 8]).swap64()])
  add(`fill(${tag})`, (B) => B.alloc(6).fill(o as number, 1, 5))
  add(`fill range(${tag})`, (B) => B.alloc(6).fill(1, o as number, o as number))
  add(`fill end(${tag})`, (B) => B.alloc(6).fill(1, 1, o as number))
  add(`fill buf(${tag})`, (B) => B.alloc(6).fill(B.from([1, 2]), o as number))
  add(`fill str(${tag})`, (B) => B.alloc(6).fill('ab', o as number))
  add(`fill enc(${tag})`, (B) => B.alloc(6).fill('6162', 0, 6, o as BufferEncoding))
  add(`alloc fill(${tag})`, (B) => B.alloc(6, o as number))
  add(`alloc fill enc(${tag})`, (B) => B.alloc(6, 'zz', o as BufferEncoding))
  add(`indexOf num(${tag})`, (B) => { const b = sample(B); return [b.indexOf(o as number), b.lastIndexOf(o as number), b.includes(o as number), b.indexOf(4, o as number), b.lastIndexOf(4, o as number)] })
  add(`indexOf buf(${tag})`, (B) => { const b = sample(B); return [b.indexOf(B.from([3, 4]), o as number), b.lastIndexOf(B.from([3, 4]), o as number), b.indexOf(B.alloc(0), o as number)] })
  add(`indexOf str(${tag})`, (B) => { const b = B.from('abcabc'); return [b.indexOf('bc', o as number), b.lastIndexOf('bc', o as number), b.indexOf('', o as number), b.lastIndexOf('', o as number), b.indexOf('bc', 0, o as BufferEncoding)] })
  add(`indexOf ucs2(${tag})`, (B) => { const b = B.from('abcabc', 'ucs2'); return [b.indexOf('bc', o as number, 'ucs2'), b.lastIndexOf('bc', o as number, 'ucs2'), b.indexOf(B.from('bc', 'ucs2'), o as number, 'ucs2')] })
  add(`indexOf value(${tag})`, (B) => sample(B).indexOf(o as number))
  add(`toString(${tag},${tag})`, (B) => sample(B).toString('hex', o as number, o as number))
  add(`toString enc(${tag})`, (B) => sample(B).toString(o as BufferEncoding))
  add(`toString start(${tag})`, (B) => sample(B).toString('utf8', o as number))
  add(`write(${tag})`, (B) => { const x = B.alloc(6); const n = x.write('abcdef', o as number, o as number); return [n, x] })
  add(`write off(${tag})`, (B) => { const x = B.alloc(6); const n = x.write('abcdef', o as number); return [n, x] })
  add(`write val(${tag})`, (B) => { const x = B.alloc(6); const n = x.write(o as string); return [n, x] })
  add(`write enc(${tag})`, (B) => { const x = B.alloc(6); const n = x.write('abcdef', 0, 4, o as BufferEncoding); return [n, x] })
  add(`write enc2(${tag})`, (B) => { const x = B.alloc(6); const n = x.write('abcdef', o as BufferEncoding); return [n, x] })
  add(`byteLength(${tag})`, (B) => B.byteLength(o as string))
  add(`byteLength enc(${tag})`, (B) => B.byteLength('abcdef', o as BufferEncoding))
  add(`isEncoding(${tag})`, (B) => B.isEncoding(o as string))
  add(`copyBytesFrom(${tag})`, (B) => B.copyBytesFrom(o as Uint8Array))
  add(`copyBytesFrom off(${tag})`, (B) => B.copyBytesFrom(new Uint16Array([1, 2, 3]), o as number, o as number))
  add(`slice native(${tag})`, (B) => [(sample(B) as any).hexSlice(o, o), (sample(B) as any).utf8Slice(o), (sample(B) as any).base64Slice(1, o)])
  add(`write native(${tag})`, (B) => { const x = B.alloc(6); return [(x as any).hexWrite('6162', o, o), (x as any).utf8Write('abc', o, o), (x as any).ucs2Write('a', o), (x as any).base64Write('YWJj', o), x] })
  add(`toJSON`, (B) => sample(B).toJSON())
  add(`of(${tag})`, (B) => B.of(o as number, 2, 3))
}

const objects: unknown[] = [[1, 2, 3], { length: 2, 0: 5, 1: 6 }, { type: 'Buffer', data: [1, 2] }, { type: 'Buffer', data: 5 }, new Uint16Array([1, 258]), new Float32Array([1.5]), new DataView(new ArrayBuffer(4)), new String('abc'), { valueOf () { return 'xyz' } }, { [Symbol.toPrimitive] () { return 'qq' } }, new Uint8Array([3, 4]), Symbol('x'), function () {}, 5n, new SharedArrayBuffer(4), Buffer.from('hi')]
for (const o of objects) add(`from object(${typeof o} ${Object.prototype.toString.call(o)})`, (B) => B.from(o as string))

add('poolSize', (B) => B.poolSize)
add('pool', (B) => { const x = B.from('abc'); return [x.buffer.byteLength, x.byteOffset % 8, B.allocUnsafe(10).buffer.byteLength, B.alloc(10).buffer.byteLength, B.allocUnsafeSlow(10).buffer.byteLength, B.from([1, 2, 3]).buffer.byteLength, B.from('x'.repeat(5000)).buffer.byteLength] })
add('pool offsets', (B) => { const a = B.from('abc'); const b = B.from('de'); const c = B.allocUnsafe(3); return [b.byteOffset - a.byteOffset, c.byteOffset - b.byteOffset] })
add('inspect', (B) => inspect(B.from([1, 2, 3])))
add('inspect long', (B) => inspect(B.alloc(70, 1)))
add('inspect extra', (B) => { const x = B.from([1, 2, 3]); (x as any).foo = 1; return inspect(x) })
add('inspect nested', (B) => inspect({ a: B.from('hi') }))
add('parent', (B) => { const x = B.from([1, 2, 3]); return [(x as any).parent === x.buffer, (x as any).offset === x.byteOffset] })
add('prototype', (B) => [Object.getPrototypeOf(B.alloc(1)) === B.prototype, B.alloc(1) instanceof Uint8Array, B.alloc(1).constructor === B, B.name, B.length])
add('aliases', (B) => [B.prototype.readBigUint64LE === B.prototype.readBigUInt64LE, B.prototype.readUint8 === B.prototype.readUInt8, B.prototype.writeUint32BE === B.prototype.writeUInt32BE])
add('spread', (B) => [...B.from('ab')])
add('map', (B) => B.from('ab').map((x) => x + 1))
add('filter', (B) => B.from('ab').filter((x) => x > 97))
add('toReversed', (B) => B.from('abc').toReversed())
add('species', (B) => B.from('abc').filter(() => true).constructor === B)
add('slice constructor', (B) => B.from('abc').slice().constructor === B)
add('static lengths', (B) => ['from', 'copyBytesFrom', 'of', 'alloc', 'allocUnsafe', 'allocUnsafeSlow', 'byteLength', 'concat', 'compare', 'isEncoding'].map((k) => [k, (B as any)[k].name, (B as any)[k].length]))
add('proto lengths', (B) => ['write', 'toString', 'fill', 'indexOf', 'lastIndexOf', 'includes', 'copy', 'equals', 'compare', 'readUInt8', 'readUIntLE', 'writeUInt8', 'writeUIntLE', 'readBigInt64LE', 'writeDoubleBE', 'hexSlice', 'utf8Write', 'hexWrite', 'swap16', 'subarray', 'slice', 'toJSON'].map((k) => [k, (B.prototype as any)[k].name, (B.prototype as any)[k].length]))
add('static names', (B) => Object.getOwnPropertyNames(B).filter((name) => name !== 'TYPED_ARRAY_SUPPORT').sort())
add('prototype names', (B) => Object.getOwnPropertyNames(B.prototype).filter((name) => name !== '_isBuffer').sort())
add('unsigned alias names', (B) => ['readUInt8', 'readUint8', 'readUIntLE', 'readUintLE', 'readBigUInt64LE', 'readBigUint64LE', 'writeUint32BE'].map((k) => (B.prototype as any)[k].name))
add('numbers', (B) => {
  const x = B.alloc(16)
  const out: unknown[] = []
  for (const [m, v] of [['UInt8', 200], ['Int8', -100], ['UInt16LE', 51234], ['UInt16BE', 51234], ['Int16LE', -12345], ['Int16BE', -12345], ['UInt32LE', 4000000000], ['UInt32BE', 4000000000], ['Int32LE', -2000000000], ['Int32BE', -2000000000], ['FloatLE', 1.5], ['FloatBE', -0.1], ['DoubleLE', Math.PI], ['DoubleBE', -1e300], ['FloatLE', NaN], ['DoubleBE', NaN], ['FloatLE', Infinity]] as const) {
    out.push((x as any)[`write${m}`](v, 2), (x as any)[`read${m}`](2), Buffer.from(x).toString('hex'))
  }
  for (const w of [1, 2, 3, 4, 5, 6]) {
    for (const m of ['UIntLE', 'UIntBE', 'IntLE', 'IntBE']) {
      const v = m.startsWith('U') ? 2 ** (w * 8) - 3 : -(2 ** (w * 8 - 1)) + 5
      out.push((x as any)[`write${m}`](v, 1, w), (x as any)[`read${m}`](1, w), x.toString('hex'))
    }
  }
  for (const m of ['BigUInt64LE', 'BigUInt64BE', 'BigInt64LE', 'BigInt64BE']) {
    const v = m.includes('Un') || m.includes('UInt') ? 0xfedcba9876543210n : -0x123456789abcdefn
    out.push((x as any)[`write${m}`](v, 3), (x as any)[`read${m}`](3), x.toString('hex'))
  }
  return out
})
add('number limits', (B) => {
  const x = B.alloc(8)
  const out: unknown[] = []
  for (const [m, vals] of [['UInt8', [-1, 256, 255, 0]], ['Int8', [-129, 128, -128, 127]], ['UInt16LE', [-1, 65536]], ['Int32BE', [-(2 ** 31) - 1, 2 ** 31]], ['UIntLE', [2 ** 48, -1]], ['IntBE', [2 ** 47, -(2 ** 47) - 1]], ['BigInt64LE', [2n ** 63n, -(2n ** 63n) - 1n]], ['BigUInt64BE', [-1n, 2n ** 64n]]] as const) {
    for (const v of vals) out.push(run(() => (x as any)[`write${m}`](v, 0, 6)))
  }
  return out
})

for (const text of ['', 'a', 'abc', 'é€😀', 'a\ud800b', '\udc00', 'aGVsbG8=', 'aGVs bG8', 'a-_b', 'zz', '0123456789abcdefg', 'ABCDEF', '=', 'a=b']) {
  for (const encoding of ['utf8', 'utf-8', 'UTF8', 'ucs2', 'ucs-2', 'utf16le', 'UTF-16LE', 'latin1', 'binary', 'ascii', 'base64', 'base64url', 'hex', 'HEX', 'nope']) {
    const tag = `${JSON.stringify(text)},${encoding}`
    add(`from(${tag})`, (B) => B.from(text, encoding as BufferEncoding))
    add(`byteLength(${tag})`, (B) => B.byteLength(text, encoding as BufferEncoding))
    add(`alloc fill(${tag})`, (B) => B.alloc(7, text, encoding as BufferEncoding))
    add(`write(${tag})`, (B) => { const x = B.alloc(9, 0x7a); return [x.write(text, 1, 6, encoding as BufferEncoding), x] })
    add(`toString(${tag})`, (B) => B.from(text, 'latin1').toString(encoding as BufferEncoding))
    // A lone surrogate in a needle makes Node 24.11.1 abort its process, so no such needle is searched for.
    if (!/[\ud800-\udfff]/.test(text.replace(/[\ud800-\udbff][\udc00-\udfff]/g, ''))) add(`indexOf(${tag})`, (B) => { const b = B.from('aé€+/=aGVsbG8 12ab', 'utf8'); return [b.indexOf(text, 0, encoding as BufferEncoding), b.lastIndexOf(text, undefined, encoding as BufferEncoding)] })
  }
}

describe('the shim Buffer beside Node\'s', () => {
  it('answers and throws as Node does for every awkward argument', () => {
    const different: string[] = []
    for (const [name, call] of cases) {
      const want = run(() => call(Buffer))
      const got = run(() => call(ShimBuffer as unknown as Class))
      if (want !== got) different.push(`${name}\n   node: ${want}\n   shim: ${got}`)
    }
    expect(different.slice(0, 40).join('\n')).toBe('')
    expect(cases.length).toBeGreaterThan(2000)
  })
})
