// The values serialize-corpus.test.ts writes with the shim and with `node:v8`, and reads back. A case is a name and a
// function that builds the value, so the shim and Node each get a fresh one; `kit` holds the `Buffer` of whichever
// side is running, since a `Buffer` is what Node's serializer tells apart from a plain Uint8Array.

export interface Kit {
  Buffer: { from: (value: string | ArrayBuffer, offsetOrEncoding?: number, length?: number) => Uint8Array, alloc: (size: number) => Uint8Array }
}

export interface Case {
  readonly name: string
  readonly make: (kit: Kit) => unknown
  /** What reading the bytes gives, when it is not the value itself (a getter is read, an own property of an error dropped). */
  readonly read?: (kit: Kit) => unknown
}

function error<E extends Error> (made: E, mutate?: (error: E) => void): E {
  made.stack = 'STACK'
  mutate?.(made)
  return made
}

function num (value: number): Case {
  return { name: `number ${Object.is(value, -0) ? '-0' : String(value)}`, make: () => value }
}

/** An ArrayBuffer that can be resized, which the language level of this package's types does not list. */
function resizable (length: number, maxByteLength: number): ArrayBuffer {
  return new (ArrayBuffer as unknown as new (length: number, options: { maxByteLength: number }) => ArrayBuffer)(length, { maxByteLength })
}

function sparse (length: number, index: number): unknown[] {
  const array = new Array<unknown>(length)
  array[index] = 1
  return array
}

class Plain { x = 1 }

const float16 = (globalThis as { Float16Array?: new (values: number[]) => ArrayBufferView }).Float16Array

export const CASES: readonly Case[] = [
  { name: 'undefined', make: () => undefined },
  { name: 'null', make: () => null },
  { name: 'true', make: () => true },
  { name: 'false', make: () => false },
  // Each a literal at its own call, never an element of an array of doubles: V8 writes a number it holds as a double with the double tag.
  num(0), num(1), num(-1), num(63), num(64), num(-64), num(-65), num(1073741823), num(1073741824), num(2147483647), num(-2147483648),
  num(2147483648), num(-2147483649), num(4294967296), num(-0), num(0.5), num(NaN), num(Infinity), num(-Infinity), num(1e300), num(5e-324), num(9007199254740991),
  ...[0n, 1n, -1n, 2n ** 64n, 2n ** 64n - 1n, -(2n ** 64n), 2n ** 128n + 5n, 2n ** 63n, (1n << 200n) - 1n]
    .map((value): Case => ({ name: `bigint ${String(value)}`, make: () => value })),
  ...['', 'a', 'abc', '\xff', 'Ā', 'aĀ', 'abĀ', 'abcĀ', '\ud800', '\u{1F600}', '\0', '\u{e9}abc', 'a'.repeat(200) + 'Ā', 'Ā'.repeat(70)]
    .map((value): Case => ({ name: `string ${JSON.stringify(value).slice(0, 24)}`, make: () => value })),
  { name: 'object {}', make: () => ({}) },
  { name: 'object {a:1}', make: () => ({ a: 1 }) },
  { name: 'object {a:1,b:x}', make: () => ({ a: 1, b: 'x' }) },
  { name: 'object {1:1}', make: () => ({ 1: 1 }) },
  { name: 'object {1:1,a:2}', make: () => ({ 1: 1, a: 2 }) },
  { name: 'object {a:2,1:1}', make: () => ({ a: 2, 1: 1 }) },
  { name: 'object {-1:1}', make: () => ({ '-1': 1 }) },
  { name: 'object {4294967294:1}', make: () => ({ 4294967294: 1 }) },
  { name: 'object {4294967295:1}', make: () => ({ 4294967295: 1 }) },
  { name: 'object {1.5:1}', make: () => ({ '1.5': 1 }) },
  { name: 'object own __proto__', make: () => JSON.parse('{"__proto__": 1}') as unknown },
  { name: 'object with getter', make: () => ({ get a () { return 5 } }), read: () => ({ a: 5 }) },
  { name: 'object inherited property', make: () => Object.create({ inherited: 1 }) as unknown, read: () => ({}) },
  { name: 'object class instance', make: () => new Plain(), read: () => ({ x: 1 }) },
  { name: 'object null prototype', make: () => Object.assign(Object.create(null) as object, { a: 1 }), read: () => ({ a: 1 }) },
  { name: 'object non-enumerable', make: () => { const holder = {}; Object.defineProperty(holder, 'h', { value: 1, enumerable: false }); return holder }, read: () => ({}) },
  { name: 'object frozen', make: () => Object.freeze({ a: 1 }), read: () => ({ a: 1 }) },
  { name: 'object symbol key', make: () => ({ a: 1, [Symbol('s')]: 2 }), read: () => ({ a: 1 }) },
  { name: 'object getter deletes next', make: () => ({ get a () { delete (this as { b?: number }).b; return 1 }, b: 2, c: 3 }), read: () => ({ a: 1, c: 3 }) },
  { name: 'object getter adds', make: () => ({ get a () { (this as { z?: number }).z = 9; return 1 }, b: 2 }), read: () => ({ a: 1, b: 2 }) },
  { name: 'array []', make: () => [] },
  { name: 'array [1]', make: () => [1] },
  { name: 'array [1,2,3]', make: () => [1, 2, 3] },
  { name: 'array [,]', make: () => [,] },
  { name: 'array [1,,3]', make: () => [1, , 3] },
  { name: 'array new Array(5)', make: () => new Array(5) },
  { name: 'array [1,undefined]', make: () => [1, undefined] },
  { name: 'array [1,2] with property', make: () => Object.assign([1, 2], { x: 1 }) },
  { name: 'array index 1000', make: () => sparse(0, 1000) },
  { name: 'array holes 100', make: () => sparse(100, 5) },
  { name: 'array holes 5 last', make: () => sparse(5, 4) },
  { name: 'array index 2^20', make: () => sparse(0, 2 ** 20) },
  { name: 'array filled new Array(3)', make: () => new Array(3).fill(0) },
  { name: 'array trailing hole', make: () => [1, 2, ,] },
  { name: 'array element deleted', make: () => { const array = [1, 2, 3]; delete array[1]; return array } },
  { name: 'array length shrunk', make: () => { const array = [1, 2, 3]; array.length = 1; return array } },
  { name: 'array length grown', make: () => { const array = [1]; array.length = 3; return array } },
  { name: 'array [1.5,,2.5]', make: () => [1.5, , 2.5] },
  { name: 'array frozen', make: () => Object.freeze([1, 2]), read: () => [1, 2] },
  { name: 'array sealed', make: () => Object.seal([1, 2]), read: () => [1, 2] },
  { name: 'array non-extensible', make: () => Object.preventExtensions([1, 2]), read: () => [1, 2] },
  { name: 'array frozen empty', make: () => Object.freeze([]), read: () => [] },
  { name: 'array non-enumerable element', make: () => { const holder = [1, 2, 3]; Object.defineProperty(holder, '1', { value: 2, enumerable: false }); return holder }, read: () => [1, , 3] },
  { name: 'array named and negative', make: () => Object.assign([1], { '-1': 5, foo: 6 }) },
  { name: 'date 0', make: () => new Date(0) },
  { name: 'date 1700000000000', make: () => new Date(1700000000000) },
  { name: 'date invalid', make: () => new Date(NaN) },
  { name: 'date fractional', make: () => new Date(1.7), read: () => new Date(1) },
  { name: 'regexp /a/', make: () => /a/ },
  { name: 'regexp /a/dgimsuy', make: () => /a/dgimsuy },
  { name: 'regexp /a/v', make: () => new RegExp('a', 'v') },
  { name: 'regexp two-byte source', make: () => /Ā/ },
  { name: 'regexp named group', make: () => /(?<n>x)/ },
  { name: 'map', make: () => new Map<unknown, unknown>([[1, 2], ['a', 'b']]) },
  { name: 'set', make: () => new Set<unknown>([1, 'a']) },
  { name: 'map empty', make: () => new Map() },
  { name: 'set empty', make: () => new Set() },
  { name: 'map nested', make: () => new Map<unknown, unknown>([[new Map(), new Set()]]) },
  { name: 'map shared key and value', make: () => { const shared = {}; return new Map([[shared, shared]]) } },
  { name: 'set shared in array', make: () => { const shared = {}; return new Set<unknown>([shared, [shared]]) } },
  { name: 'wrapper Boolean true', make: () => new Boolean(true) },
  { name: 'wrapper Boolean false', make: () => new Boolean(false) },
  { name: 'wrapper Number 1', make: () => new Number(1) },
  { name: 'wrapper Number -0', make: () => new Number(-0) },
  { name: 'wrapper Number NaN', make: () => new Number(NaN) },
  { name: 'wrapper String ab', make: () => new String('ab') },
  { name: 'wrapper String two-byte', make: () => new String('Ā') },
  { name: 'wrapper String empty', make: () => new String('') },
  { name: 'wrapper BigInt 5', make: () => Object(5n) as unknown },
  { name: 'wrapper BigInt -5', make: () => Object(-5n) as unknown },
  { name: 'arraybuffer empty', make: () => new ArrayBuffer(0) },
  { name: 'arraybuffer 3', make: () => new Uint8Array([1, 2, 3]).buffer },
  { name: 'arraybuffer resizable', make: () => resizable(2, 8) },
  { name: 'arraybuffer resizable empty', make: () => resizable(0, 4) },
  { name: 'view Uint8Array', make: () => new Uint8Array([1, 2, 3]) },
  { name: 'view Int8Array', make: () => new Int8Array([1, -2]) },
  { name: 'view Uint8ClampedArray', make: () => new Uint8ClampedArray([1]) },
  { name: 'view Int16Array', make: () => new Int16Array([1, -2]) },
  { name: 'view Uint16Array', make: () => new Uint16Array([1]) },
  { name: 'view Int32Array', make: () => new Int32Array([1]) },
  { name: 'view Uint32Array', make: () => new Uint32Array([1]) },
  { name: 'view Float32Array', make: () => new Float32Array([1.5]) },
  { name: 'view Float64Array', make: () => new Float64Array([1.5]) },
  { name: 'view BigInt64Array', make: () => new BigInt64Array([1n]) },
  { name: 'view BigUint64Array', make: () => new BigUint64Array([1n]) },
  ...(float16 === undefined ? [] : [{ name: 'view Float16Array', make: () => new float16([1.5]) } satisfies Case]),
  { name: 'view DataView', make: () => new DataView(new ArrayBuffer(4), 1, 2) },
  { name: 'view Buffer', make: ({ Buffer }) => Buffer.from('ab') },
  { name: 'view Buffer zeros', make: ({ Buffer }) => Buffer.alloc(3) },
  { name: 'view Buffer subarray', make: ({ Buffer }) => Buffer.from('abcd').subarray(1, 3) },
  { name: 'view Uint8Array offset', make: () => new Uint8Array(new Uint8Array([1, 2, 3, 4, 5]).buffer, 1, 3) },
  { name: 'view Uint16Array offset', make: () => new Uint16Array(new Uint16Array([1, 2, 3, 4]).buffer, 2, 2) },
  { name: 'view empty', make: () => new Uint8Array(0) },
  { name: 'view odd offset Uint16Array', make: () => new Uint16Array(new ArrayBuffer(8), 2, 2) },
  { name: 'error Error', make: () => error(new Error('m')) },
  { name: 'error RangeError', make: () => error(new RangeError('m')) },
  { name: 'error TypeError', make: () => error(new TypeError('m')) },
  { name: 'error EvalError', make: () => error(new EvalError('m')) },
  { name: 'error URIError', make: () => error(new URIError('m')) },
  { name: 'error SyntaxError', make: () => error(new SyntaxError('m')) },
  { name: 'error ReferenceError', make: () => error(new ReferenceError('m')) },
  { name: 'error AggregateError', make: () => error(new AggregateError([1], 'm')), read: () => error(new Error('m')) },
  { name: 'error without message', make: () => error(new Error()) },
  { name: 'error with cause', make: () => error(new Error('m', { cause: 5 })) },
  { name: 'error cause is an error', make: () => error(new Error('x', { cause: error(new TypeError('y')) })) },
  { name: 'error without stack', make: () => { const made = new Error('m'); Object.defineProperty(made, 'stack', { value: undefined, configurable: true, writable: true }); return made } },
  { name: 'error extra property', make: () => error(new Error('m'), (made) => Object.assign(made, { code: 'X' })), read: () => error(new Error('m')) },
  { name: 'error custom name', make: () => error(new Error('m'), (made) => { made.name = 'Custom' }), read: () => error(new Error('m')) },
  { name: 'error name RangeError by assignment', make: () => error(new Error('m'), (made) => { made.name = 'RangeError' }), read: () => error(new RangeError('m')) },
  { name: 'error subclass', make: () => { class MyError extends Error {} return error(new MyError('m')) }, read: () => error(new Error('m')) },
  { name: 'error two-byte message', make: () => { const made = new Error('mĀ'); made.stack = 'STĀACK'; return made } },
  { name: 'error self cause', make: () => { const made = error(new Error('x')); made.cause = made; return made }, read: () => { const made = error(new Error('x')); Object.defineProperty(made, 'cause', { value: made, writable: true, configurable: true }); return made } },
  { name: 'error shared twice', make: () => { const made = error(new Error('x')); return [made, made] } },
  { name: 'error message accessor', make: () => error(new Error('q'), (made) => Object.defineProperty(made, 'message', { get () { return 'G' }, configurable: true })), read: () => error(new Error()) },
  { name: 'error cause accessor', make: () => error(new Error('q'), (made) => Object.defineProperty(made, 'cause', { get () { return 7 }, configurable: true })), read: () => error(new Error('q')) },
  { name: 'error stack accessor', make: () => { const made = new Error('m'); Object.defineProperty(made, 'stack', { get () { return 'GS' }, configurable: true }); return made }, read: () => { const made = new Error('m'); made.stack = 'GS'; return made } },
  { name: 'error-like plain object', make: () => ({ name: 'Error', message: 'm', stack: 'S' }) },
  { name: 'error prototype instance', make: () => Object.create(Error.prototype) as unknown, read: () => ({}) },
  { name: 'shared reference', make: () => { const shared = {}; return [shared, shared] } },
  { name: 'cyclic object', make: () => { const cycle: Record<string, unknown> = {}; cycle.self = cycle; return cycle } },
  { name: 'cyclic array', make: () => { const cycle: unknown[] = []; cycle.push(cycle); return cycle } },
  { name: 'shared string', make: () => { const text = 'x'; return [text, text] } },
  { name: 'shared map', make: () => { const map = new Map(); return [map, map] } },
  { name: 'shared view buffer', make: () => { const buffer = new ArrayBuffer(8); return [new Uint8Array(buffer, 0, 4), new Uint8Array(buffer, 4, 4)] } },
  { name: 'view then its buffer', make: () => { const buffer = new ArrayBuffer(8); return [new Uint8Array(buffer, 0, 4), buffer] } },
  { name: 'buffer then its view', make: () => { const buffer = new ArrayBuffer(8); return [buffer, new Uint8Array(buffer, 0, 4)] } },
  { name: 'same view twice', make: () => { const view = new Uint8Array(new ArrayBuffer(8)); return [view, view] } },
  { name: 'two-byte string padding in array', make: () => ['a', 'Ā'] },
  { name: 'two-byte string padding as key', make: () => ({ 'Ā': 1 }) },
  { name: 'two-byte string padding in map', make: () => new Map([['Ā', 'Ā']]) },
  { name: 'prototype Object.prototype', make: () => Object.prototype, read: () => ({}) },
  { name: 'prototype Number.prototype', make: () => Number.prototype, read: () => new Number(0) },
  { name: 'prototype String.prototype', make: () => String.prototype, read: () => new String('') },
  { name: 'prototype Boolean.prototype', make: () => Boolean.prototype, read: () => new Boolean(false) },
  { name: 'host URL', make: () => new URL('http://x'), read: () => ({}) },
  { name: 'host EventTarget', make: () => new EventTarget(), read: () => ({}) }
]

/** Values the serializer refuses; Node's message is kept with the bytes of the rest. */
export const REFUSED: readonly Case[] = [
  { name: 'refused function', make: () => function f (a: number) { return a } },
  { name: 'refused arrow in object', make: () => ({ fn: () => 1 }) },
  { name: 'refused async function', make: () => async () => 1 },
  { name: 'refused symbol', make: () => Symbol('s') },
  { name: 'refused symbol wrapper', make: () => Object(Symbol.iterator) as unknown },
  { name: 'refused arguments', make: () => (function (..._values: unknown[]) { return arguments })(1, 2) },
  { name: 'refused WeakMap', make: () => new WeakMap() },
  { name: 'refused WeakSet', make: () => new WeakSet() },
  { name: 'refused WeakRef', make: () => new WeakRef({}) },
  { name: 'refused Promise', make: () => Promise.resolve() },
  { name: 'refused generator', make: () => (function * () { yield 1 })() },
  { name: 'refused Map iterator', make: () => new Map().entries() },
  { name: 'refused iterator helper', make: () => ([1].values() as unknown as { map: (callback: (value: number) => number) => unknown }).map((value) => value) },
  { name: 'refused Intl.NumberFormat', make: () => new Intl.NumberFormat() },
  { name: 'refused class instance holding function', make: () => ({ nested: [new Map([[1, () => 2]])] }) },
  { name: 'refused detached ArrayBuffer', make: () => { const buffer = new ArrayBuffer(4); structuredClone(buffer, { transfer: [buffer] }); return buffer } },
  { name: 'refused out-of-bounds view', make: () => { const buffer = resizable(8, 8); const view = new Uint8Array(buffer, 4, 4); (buffer as unknown as { resize: (length: number) => void }).resize(2); return view } },
  { name: 'refused getter that throws', make: () => ({ get a (): never { throw new RangeError('g') } }) },
  { name: 'refused getter name that throws', make: () => { const made = new Error('m'); Object.defineProperty(made, 'name', { get (): never { throw new RangeError('n') } }); return made } }
]

/** Bytes a reader must answer as V8's does: the value read, or the error thrown. */
export const MALFORMED: ReadonlyArray<{ readonly name: string, readonly hex: string }> = [
  { name: 'nothing', hex: '' },
  { name: 'tag without version', hex: 'ff' },
  { name: 'header only', hex: 'ff0f' },
  { name: 'no header', hex: '4902' },
  { name: 'version 16', hex: 'ff105f' },
  { name: 'version 12', hex: 'ff0c5f' },
  { name: 'version 13', hex: 'ff0d5f' },
  { name: 'version 14 undefined', hex: 'ff0e5f' },
  { name: 'version 13 view without flags', hex: 'ff0d42040102030456420102' },
  { name: 'version 14 view with flags', hex: 'ff0e4204010203045642010200' },
  { name: 'view of a buffer', hex: 'ff0f4204010203045642010200' },
  { name: 'padding before the header tag', hex: '00ff0f5f' },
  { name: 'padding before a value', hex: 'ff0f005f' },
  { name: 'trailing bytes', hex: 'ff0f5f5f' },
  { name: 'unknown tag', hex: 'ff0f58' },
  { name: 'truncated int32', hex: 'ff0f4980' },
  { name: 'truncated double', hex: 'ff0f4e000000' },
  { name: 'truncated string', hex: 'ff0f220561' },
  { name: 'truncated two-byte string', hex: 'ff0f630461' },
  { name: 'odd two-byte length', hex: 'ff0f630300610062' },
  { name: 'dense array longer than the input', hex: 'ff0f41ff7f' },
  { name: 'dense array ended early', hex: 'ff0f410249022400' },
  { name: 'dense array length mismatch', hex: 'ff0f41014902240002' },
  { name: 'sparse array length mismatch', hex: 'ff0f6102490049024001' + '02' },
  { name: 'object property count mismatch', hex: 'ff0f6f22016149027b02' },
  { name: 'object end without keys', hex: 'ff0f6f7b01' },
  { name: 'object key that is an object', hex: 'ff0f6f6f7b0049027b01' },
  { name: 'object reference to nothing', hex: 'ff0f5e00' },
  { name: 'object reference out of range', hex: 'ff0f41025e05240002' },
  { name: 'reference to the array being read', hex: 'ff0f41015e00240001' },
  { name: 'regexp with unknown flag bits', hex: 'ff0f5222016100ff7f' },
  { name: 'regexp with u and v', hex: 'ff0f52220161' + '1002' },
  { name: 'regexp with invalid source', hex: 'ff0f5222012800' },
  { name: 'date', hex: 'ff0f440000000000000000' },
  { name: 'bigint negative zero', hex: 'ff0f5a1100000000000000' },
  { name: 'bigint short', hex: 'ff0f5a1001' },
  { name: 'bigint wrapper', hex: 'ff0f7a10050000000000000' + '0' },
  { name: 'map odd entries', hex: 'ff0f3b490249043a03' },
  { name: 'map count mismatch', hex: 'ff0f3b4902490449043a04' },
  { name: 'set count mismatch', hex: 'ff0f27490249042c03' },
  { name: 'view tag without a buffer', hex: 'ff0f5642000100' },
  { name: 'view out of range', hex: 'ff0f4204010203045642000900' },
  { name: 'view misaligned', hex: 'ff0f4204010203045657010200' },
  { name: 'view length not a multiple of its element', hex: 'ff0f4204010203045657000300' },
  { name: 'view of an unknown kind', hex: 'ff0f420401020304567a000400' },
  { name: 'view length-tracking flag on a fixed buffer', hex: 'ff0f4204010203045642000401' },
  { name: 'view of a resizable buffer', hex: 'ff0f7e020800005642000202' },
  { name: 'view of a resizable buffer, length-tracking', hex: 'ff0f7e020800005642000003' },
  { name: 'view of a resizable buffer without the flag', hex: 'ff0f7e020800005642000200' },
  { name: 'view tracking flag only on a resizable buffer', hex: 'ff0f7e020800005642000001' },
  { name: 'view backed flag on a fixed buffer', hex: 'ff0f4204010203045642000202' },
  { name: 'view with unknown flag bits', hex: 'ff0f4204010203045642000404' },
  { name: 'data view of a buffer', hex: 'ff0f4204010203045 63f010200'.replace(' ', '') },
  { name: 'host object without a delegate', hex: 'ff0f5c0a026162' },
  { name: 'error with unknown tag', hex: 'ff0f7258' },
  { name: 'error without end', hex: 'ff0f726d2201' },
  { name: 'error with a number message', hex: 'ff0f726d49022e' },
  { name: 'shared array buffer', hex: 'ff0f7503' },
  { name: 'transferred array buffer unknown', hex: 'ff0f7400' },
  { name: 'old-style two-byte string', hex: 'ff0f53020061' + '00' },
  { name: 'utf8 string', hex: 'ff0f53026162' },
  { name: 'old-style true object', hex: 'ff0f79' },
  { name: 'verify object count tag', hex: 'ff0f3f01' },
  { name: 'the hole outside an array', hex: 'ff0f2d' },
  { name: 'undefined in a sparse array key', hex: 'ff0f6100' + '5f' + '4900' + '4001' + '00' }
]
