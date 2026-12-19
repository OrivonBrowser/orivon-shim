// The comparisons of polyfills/deep-equal.ts against the local Node's, pair by pair: `util.isDeepStrictEqual`,
// `assert.deepEqual`, `assert.deepStrictEqual`, `new assert.Assert({ skipPrototype: true }).deepStrictEqual` and
// `assert.partialDeepStrictEqual`, each way round, over a corpus of every kind of value Node's algorithm tells apart and
// over a seeded set of random structures with one value changed. The table is the specification: a case is Node's answer,
// never a reading of its source.

import * as nodeAssert from 'node:assert'
import { isDeepStrictEqual as typedNodeIsDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { isDeepEqual, isDeepStrictEqual, isPartialStrictEqual } from '../deep-equal.js'

/** Node's own takes a third argument, `skipPrototype`, that its types leave out. */
const nodeIsDeepStrictEqual = typedNodeIsDeepStrictEqual as (a: unknown, b: unknown, skipPrototype?: boolean) => boolean
const { Assert } = nodeAssert as unknown as { Assert: new (options: { skipPrototype: boolean }) => { deepStrictEqual: (a: unknown, b: unknown) => void } }
const skipPrototypeAssert = new Assert({ skipPrototype: true })

/** What a check answers: its boolean, or what it threw when that is no verdict (a getter of the value that throws). */
type Outcome = boolean | string

function assertion (check: () => void): Outcome {
  try { check(); return true } catch (error) {
    return (error as { code?: string }).code === 'ERR_ASSERTION' ? false : `threw ${String((error as Error).message)}`
  }
}

function answer (check: () => boolean): Outcome {
  try { return check() } catch (error) { return `threw ${String((error as Error).message)}` }
}

interface Answers { loose: Outcome, strict: Outcome, util: Outcome, skipPrototype: Outcome, partial: Outcome }

function nodeAnswers (a: unknown, b: unknown): Answers {
  return {
    loose: assertion(() => { nodeAssert.deepEqual(a, b) }),
    strict: assertion(() => { nodeAssert.deepStrictEqual(a, b) }),
    util: answer(() => nodeIsDeepStrictEqual(a, b)),
    skipPrototype: assertion(() => { skipPrototypeAssert.deepStrictEqual(a, b) }),
    partial: assertion(() => { nodeAssert.partialDeepStrictEqual(a, b) })
  }
}

function shimAnswers (a: unknown, b: unknown): Answers {
  return {
    loose: answer(() => isDeepEqual(a, b, false)),
    strict: answer(() => isDeepEqual(a, b, true)),
    util: answer(() => isDeepStrictEqual(a, b)),
    skipPrototype: answer(() => isDeepStrictEqual(a, b, true)),
    partial: answer(() => isPartialStrictEqual(a, b))
  }
}

class Point { constructor (public x: number, public y: number) {} }
class OtherPoint { constructor (public x: number, public y: number) {} }
class Tagged { get [Symbol.toStringTag] (): string { return 'Tagged' } }
class OtherTagged { get [Symbol.toStringTag] (): string { return 'OtherTagged' } }
class MyArray extends Array<unknown> {}
class MyMap extends Map<unknown, unknown> {}
class MySet extends Set<unknown> {}
class MyError extends Error {}
class MyDate extends Date {}
class MyRegExp extends RegExp {}

const sym = Symbol('s')
const sym2 = Symbol('t')
const shared = { a: 1 }
const fn = (): number => 1
// orivon:locked-global -- a value built for a comparison test, never a page global
const withSymbol = (value: object, key: symbol, enumerable: boolean): object => Object.defineProperty(value, key, { value: 1, enumerable, configurable: true, writable: true })
const withExtra = <T extends object>(value: T, extra: Record<PropertyKey, unknown>): T => Object.assign(value, extra)

function selfCycle (extra: Record<string, unknown> = {}): Record<string, unknown> {
  const value: Record<string, unknown> = { x: 1, ...extra }
  value['self'] = value
  return value
}
function twoCycle (tail: unknown): Record<string, unknown> {
  const a: Record<string, unknown> = { name: 'a' }
  const b: Record<string, unknown> = { name: 'b', tail }
  a['next'] = b
  b['prev'] = a
  return a
}
function cyclicArray (length: number): unknown[] {
  const value: unknown[] = Array.from({ length }, (_, i) => i)
  value.push(value)
  return value
}
function cyclicMap (key: string): Map<unknown, unknown> {
  const value = new Map<unknown, unknown>([[key, 1]])
  value.set('me', value)
  return value
}
function cyclicSet (): Set<unknown> {
  const value = new Set<unknown>([1])
  value.add(value)
  return value
}
function cyclicError (message: string): Error {
  const error = new Error(message)
  ;(error as unknown as Record<string, unknown>)['cause'] = error
  return error
}

// orivon:locked-global -- a value built for a comparison test, never a page global
const throwingGetter = (): object => Object.defineProperty({}, 'boom', { enumerable: true, get () { throw new Error('getter') } })
const sparse = (): unknown[] => { const value: unknown[] = []; value[2] = 'c'; value.length = 4; return value }
const aSet = (...items: unknown[]): Set<unknown> => new Set(items)
const aMap = (...entries: Array<[unknown, unknown]>): Map<unknown, unknown> => new Map(entries)

const CORPUS: Array<[string, unknown, unknown]> = [
  // Primitives
  ['equal numbers', 1, 1],
  ['different numbers', 1, 2],
  ['number and string', 1, '1'],
  ['number and bigint', 1, 1n],
  ['equal bigints', 5n, 5n],
  ['NaN and NaN', NaN, NaN],
  ['NaN and a number', NaN, 0],
  ['+0 and -0', 0, -0],
  ['null and undefined', null, undefined],
  ['null and null', null, null],
  ['0 and false', 0, false],
  ['empty string and 0', '', 0],
  ['equal symbols', sym, sym],
  ['different symbols', sym, sym2],
  ['an object and a primitive', {}, 1],
  ['a primitive and null', 0, null],
  ['strings that are loosely numbers', '1', 1],
  ['true and 1', true, 1],

  // Functions
  ['the same function', fn, fn],
  ['two different functions', () => 1, () => 1],
  ['a function and an object', fn, {}],
  ['objects holding the same function', { f: fn }, { f: fn }],
  ['objects holding two functions', { f: () => 1 }, { f: () => 1 }],
  ['classes', Point, OtherPoint],

  // Plain objects and prototypes
  ['equal objects', { a: 1, b: { c: [2, 3] } }, { b: { c: [2, 3] }, a: 1 }],
  ['an extra key', { a: 1 }, { a: 1, b: 2 }],
  ['the same keys, different values', { a: 1 }, { a: 2 }],
  ['undefined values and absent keys', { a: undefined }, {}],
  ['undefined values under different keys', { a: undefined }, { b: undefined }],
  ['a null-prototype object and an object', Object.create(null), {}],
  ['two null-prototype objects', Object.assign(Object.create(null), { a: 1 }), Object.assign(Object.create(null), { a: 1 })],
  ['same class', new Point(1, 2), new Point(1, 2)],
  ['different classes, same fields', new Point(1, 2), new OtherPoint(1, 2)],
  ['a class instance and a plain object', new Point(1, 2), { x: 1, y: 2 }],
  ['a prototype set by hand', Object.setPrototypeOf({ a: 1 }, { z: 1 }), { a: 1 }],
  ['an own constructor property', { constructor: Point, a: 1 }, { constructor: OtherPoint, a: 1 }],
  ['the same own constructor property', { constructor: Point }, { constructor: Point }],
  ['an own constructor and a prototype one', { constructor: Object }, {}],
  ['a constructor set to undefined', Object.assign(Object.create(null), { constructor: undefined }), Object.create(null)],
  ['toStringTag, same', new Tagged(), new Tagged()],
  ['toStringTag, different', new Tagged(), new OtherTagged()],
  ['toStringTag set on a plain object', { [Symbol.toStringTag]: 'X' }, { [Symbol.toStringTag]: 'X' }],
  ['toStringTag against none', { [Symbol.toStringTag]: 'X' }, {}],
  ['an arguments object', (function (..._: unknown[]) { return arguments })(1, 2), (function (..._: unknown[]) { return arguments })(1, 2)],
  ['an arguments object and an array', (function (..._: unknown[]) { return arguments })(1, 2), [1, 2]],
  ['a getter that throws', throwingGetter(), throwingGetter()],
  // orivon:locked-global -- a value built for a comparison test, never a page global
  ['an accessor and a value', Object.defineProperty({}, 'a', { enumerable: true, get: () => 1 }), { a: 1 }],
  // orivon:locked-global -- a value built for a comparison test, never a page global
  ['a non-enumerable key', Object.defineProperty({ a: 1 }, 'hidden', { value: 1 }), { a: 1 }],
  ['numeric keys', { 1: 'a', 2: 'b' }, { 2: 'b', 1: 'a' }],

  // Symbol keys
  ['equal enumerable symbol keys', { [sym]: 1 }, { [sym]: 1 }],
  ['different symbol keys', { [sym]: 1 }, { [sym2]: 1 }],
  ['a symbol key on one side', { a: 1, [sym]: 1 }, { a: 1 }],
  ['a symbol key on the other side', { a: 1 }, { a: 1, [sym]: 1 }],
  ['a non-enumerable symbol key', withSymbol({ a: 1 }, sym, false), { a: 1 }],
  ['a non-enumerable and an enumerable symbol key', withSymbol({ a: 1 }, sym, false), withSymbol({ a: 1 }, sym, true)],
  ['non-enumerable symbol keys on both', withSymbol({ a: 1 }, sym, false), withSymbol({ a: 1 }, sym, false)],
  ['symbol keys of different values', { [sym]: 1 }, { [sym]: 2 }],
  ['two symbol keys against one', { [sym]: 1, [sym2]: 1 }, { [sym]: 1 }],
  ['an array with a symbol key', withExtra([1], { [sym]: 1 }), [1]],
  ['arrays with the same symbol key', withExtra([1], { [sym]: 1 }), withExtra([1], { [sym]: 1 })],
  ['a typed array with a symbol key', withExtra(new Uint8Array(2), { [sym]: 1 }), new Uint8Array(2)],

  // Arrays
  ['equal arrays', [1, [2, 3]], [1, [2, 3]]],
  ['arrays of different length', [1, 2], [1, 2, 3]],
  ['an array and an object', [1], { 0: 1 }],
  ['an array and an array subclass', [1], MyArray.from([1])],
  ['array subclasses', MyArray.from([1]), MyArray.from([1])],
  ['an array with a named key', withExtra([1], { named: 1 }), [1]],
  ['arrays with the same named key', withExtra([1], { named: 1 }), withExtra([1], { named: 1 })],
  ['arrays with different named keys', withExtra([1], { named: 1 }), withExtra([1], { other: 1 })],
  ['a hole and undefined', [1, , 3], [1, undefined, 3]], // eslint-disable-line no-sparse-arrays
  ['two holes', [1, , 3], [1, , 3]], // eslint-disable-line no-sparse-arrays
  ['holes in other places', [, 1, 3], [1, , 3]], // eslint-disable-line no-sparse-arrays
  ['a sparse array against a dense one', sparse(), ['a', 'b', 'c', 'd']],
  ['two sparse arrays', sparse(), sparse()],
  ['an array of undefined and a sparse one', [undefined, undefined], new Array(2)],
  ['nested holes', [[, 1]], [[undefined, 1]]], // eslint-disable-line no-sparse-arrays
  ['an index above 2^32 - 2', withExtra([], { 4294967295: 'a' }), withExtra([], { 4294967295: 'a' })],
  ['an index above 2^32 - 2 against none', withExtra([], { 4294967295: 'a' }), []],
  ['a long array, one value differs', Array.from({ length: 200 }, (_, i) => i), Array.from({ length: 200 }, (_, i) => (i === 150 ? -1 : i))],
  ['a prefix of an array', [1, 2, 3], [1, 2]],
  ['a subsequence of an array', [1, 2, 3, 4], [2, 4]],
  ['a subsequence of an array with objects', [{ a: 1, b: 2 }, { c: 3 }], [{ a: 1 }, { c: 3 }]],
  ['a sparse expected array', [1, 2, 3], [1, , 3]], // eslint-disable-line no-sparse-arrays

  // Date, RegExp
  ['equal dates', new Date(5), new Date(5)],
  ['different dates', new Date(5), new Date(6)],
  ['invalid dates', new Date(NaN), new Date(NaN)],
  ['an invalid and a valid date', new Date(NaN), new Date(0)],
  ['a date with a key', withExtra(new Date(5), { a: 1 }), new Date(5)],
  ['a date and a date subclass', new Date(5), new MyDate(5)],
  ['a date and an object', new Date(5), {}],
  ['an object and a date', {}, new Date(5)],
  ['equal regexps', /a/g, /a/g],
  ['regexps with different flags', /a/g, /a/i],
  ['regexps with different sources', /a/, /b/],
  ['regexps with different lastIndex', Object.assign(/a/g, { lastIndex: 1 }), /a/g],
  ['regexps with the same lastIndex', Object.assign(/a/g, { lastIndex: 3 }), Object.assign(/a/g, { lastIndex: 3 })],
  ['a regexp with a key', withExtra(/a/, { a: 1 }), /a/],
  ['a regexp subclass', new MyRegExp('a'), /a/],
  ['a regexp and an object', /a/, {}],

  // Boxed primitives
  ['equal boxed numbers', Object(1), Object(1)],
  ['different boxed numbers', Object(1), Object(2)],
  ['boxed NaN', Object(NaN), Object(NaN)],
  ['boxed zeros', Object(0), Object(-0)],
  ['boxed and primitive', Object(1), 1],
  ['primitive and boxed', 1, Object(1)],
  ['boxed strings', Object('a'), Object('a')],
  ['different boxed strings', Object('a'), Object('b')],
  ['a boxed string and number', Object('1'), Object(1)],
  ['boxed booleans', Object(true), Object(true)],
  ['different boxed booleans', Object(true), Object(false)],
  ['boxed bigints', Object(1n), Object(1n)],
  ['different boxed bigints', Object(1n), Object(2n)],
  ['boxed symbols', Object(sym), Object(sym)],
  ['different boxed symbols', Object(sym), Object(sym2)],
  ['a boxed number with a key', withExtra(Object(1), { a: 1 }), Object(1)],
  ['a boxed number and an object', Object(1), {}],
  ['an object and a boxed number', {}, Object(1)],

  // Typed arrays, ArrayBuffer, DataView
  ['equal byte arrays', new Uint8Array([1, 2]), new Uint8Array([1, 2])],
  ['different byte arrays', new Uint8Array([1, 2]), new Uint8Array([1, 3])],
  ['byte arrays of different length', new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])],
  ['different kinds of the same bytes', new Uint8Array([1]), new Int8Array([1])],
  ['Uint8Array and Uint8ClampedArray', new Uint8Array([1]), new Uint8ClampedArray([1])],
  ['equal float arrays', new Float32Array([1.5, 2]), new Float32Array([1.5, 2])],
  ['float arrays with 0 and -0', new Float32Array([0]), new Float32Array([-0])],
  ['float64 arrays with 0 and -0', new Float64Array([0]), new Float64Array([-0])],
  ['float arrays with NaN', new Float32Array([NaN]), new Float32Array([NaN])],
  ['float64 arrays with NaN', new Float64Array([NaN, 1]), new Float64Array([NaN, 1])],
  ['float arrays of different length', new Float32Array([0, 0]), new Float32Array([0])],
  ['integer arrays with an extra key', withExtra(new Int16Array(2), { a: 1 }), new Int16Array(2)],
  ['integer arrays with the same extra key', withExtra(new Int16Array(2), { a: 1 }), withExtra(new Int16Array(2), { a: 1 })],
  ['bigint arrays', new BigInt64Array([1n, 2n]), new BigInt64Array([1n, 2n])],
  ['different bigint arrays', new BigInt64Array([1n]), new BigUint64Array([1n])],
  ['views of different offsets over the same bytes', new Uint8Array([9, 1, 2, 3]).subarray(1, 3), new Uint8Array([1, 2])],
  ['views of equal bytes over different buffers', new Uint8Array(new ArrayBuffer(8), 2, 3), new Uint8Array(3)],
  ['a Buffer and a Buffer', Buffer.from('abc'), Buffer.from('abc')],
  ['a Buffer and a byte array', Buffer.from('abc'), new Uint8Array([97, 98, 99])],
  ['different Buffers', Buffer.from('abc'), Buffer.from('abd')],
  ['a Buffer and a prefix of it', Buffer.from('abcd'), Buffer.from('bd')],
  ['equal DataViews', new DataView(new ArrayBuffer(4)), new DataView(new ArrayBuffer(4))],
  ['different DataViews', new DataView(new Uint8Array([1, 2]).buffer), new DataView(new Uint8Array([1, 3]).buffer)],
  ['a DataView and a byte array', new DataView(new ArrayBuffer(1)), new Uint8Array(1)],
  ['equal ArrayBuffers', new Uint8Array([1, 2]).buffer, new Uint8Array([1, 2]).buffer],
  ['different ArrayBuffers', new Uint8Array([1, 2]).buffer, new Uint8Array([1, 3]).buffer],
  ['ArrayBuffers of different length', new ArrayBuffer(2), new ArrayBuffer(3)],
  ['an ArrayBuffer with a key', withExtra(new ArrayBuffer(1), { a: 1 }), new ArrayBuffer(1)],
  ['an ArrayBuffer and a view', new ArrayBuffer(1), new Uint8Array(1)],
  ['a prefix of an ArrayBuffer', new Uint8Array([1, 2, 3]).buffer, new Uint8Array([1, 3]).buffer],
  ['equal SharedArrayBuffers', new SharedArrayBuffer(2), new SharedArrayBuffer(2)],
  ['a SharedArrayBuffer and an ArrayBuffer', new SharedArrayBuffer(2), new ArrayBuffer(2)],

  // Errors
  ['equal errors', new Error('x'), new Error('x')],
  ['errors with different messages', new Error('x'), new Error('y')],
  ['errors with different names', new Error('x'), new TypeError('x')],
  ['an error and a subclass', new Error('x'), new MyError('x')],
  ['errors with equal causes', new Error('x', { cause: 1 }), new Error('x', { cause: 1 })],
  ['errors with different causes', new Error('x', { cause: 1 }), new Error('x', { cause: 2 })],
  ['an error with and without a cause', new Error('x', { cause: 1 }), new Error('x')],
  ['an error with an undefined cause', new Error('x', { cause: undefined }), new Error('x')],
  ['errors with equal errors lists', new AggregateError([new Error('a')], 'm'), new AggregateError([new Error('a')], 'm')],
  ['errors with different errors lists', new AggregateError([new Error('a')], 'm'), new AggregateError([new Error('b')], 'm')],
  ['an error with an own key', withExtra(new Error('x'), { code: 1 }), new Error('x')],
  ['errors with the same own key', withExtra(new Error('x'), { code: 1 }), withExtra(new Error('x'), { code: 1 })],
  ['errors with different stacks', Object.assign(new Error('x'), { stack: 'a' }), Object.assign(new Error('x'), { stack: 'b' })],
  // orivon:locked-global -- a value built for a comparison test, never a page global
  ['an error with an enumerable message', Object.defineProperty(new Error('x'), 'message', { enumerable: true, value: 'x' }), new Error('x')],
  ['errors with different enumerable names', Object.assign(new Error('x'), { name: 'A' }), Object.assign(new Error('x'), { name: 'B' })],
  ['an error and an object', new Error('x'), { message: 'x', name: 'Error' }],
  ['an object and an error', { message: 'x', name: 'Error' }, new Error('x')],
  ['an object made from Error.prototype', Object.create(Error.prototype), Object.create(Error.prototype)],
  ['an error and an object made from Error.prototype', new Error(''), Object.create(Error.prototype)],
  ['an error of a null prototype', Object.setPrototypeOf(new Error('x'), null), Object.setPrototypeOf(new Error('x'), null)],
  ['a DOMException and an Error', new DOMException('x', 'AbortError'), new Error('x')],
  ['two DOMExceptions', new DOMException('x', 'AbortError'), new DOMException('x', 'AbortError')],
  ['errors with equal cyclic causes', cyclicError('x'), cyclicError('x')],

  // Sets
  ['equal sets', aSet(1, 2, 3), aSet(3, 2, 1)],
  ['sets of different size', aSet(1, 2), aSet(1, 2, 3)],
  ['different sets', aSet(1), aSet(2)],
  ['small sets of objects', aSet({ a: 1 }), aSet({ a: 1 })],
  ['small sets of different objects', aSet({ a: 1 }), aSet({ a: 2 })],
  ['sets of two objects, swapped', aSet({ a: 1 }, { a: 2 }), aSet({ a: 2 }, { a: 1 })],
  ['sets of two objects, one differs', aSet({ a: 1 }, { a: 2 }), aSet({ a: 2 }, { a: 3 })],
  ['sets of many objects, shuffled', aSet({ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }), aSet({ a: 3 }, { a: 1 }, { a: 4 }, { a: 2 })],
  ['sets of many objects, one differs', aSet({ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }), aSet({ a: 3 }, { a: 1 }, { a: 4 }, { a: 5 })],
  ['sets of duplicate looking objects', aSet({ a: 1 }, { a: 1 }, { a: 2 }), aSet({ a: 1 }, { a: 2 }, { a: 2 })],
  ['sets of mixed values', aSet(1, 'a', { a: 1 }, [1]), aSet({ a: 1 }, [1], 'a', 1)],
  ['a set of arrays', aSet([1], [2], [3]), aSet([3], [2], [1])],
  ['the same object in sets', aSet(shared, 1), aSet(shared, 1)],
  ['a set with NaN', aSet(NaN, 1, 2), aSet(1, NaN, 2)],
  ['sets of loosely equal primitives', aSet(1, 2), aSet('1', '2')],
  ['sets of a number and its string', aSet(1), aSet('1')],
  ['sets of a boolean and a number', aSet(true), aSet(1)],
  ['sets of undefined and null', aSet(undefined), aSet(null)],
  ['sets of a number and a bigint', aSet(1, 2, 3), aSet(1n, 2n, 3n)],
  ['sets of strings that are loosely numbers', aSet('1', 3, 4), aSet(1, '3', 4)],
  ['a set and a set subclass', aSet(1), new MySet([1])],
  ['a set and an array', aSet(1), [1]],
  ['a set with a key', withExtra(aSet(1), { a: 1 }), aSet(1)],
  ['empty sets', aSet(), aSet()],
  ['a set of sets', aSet(aSet(1), aSet(2)), aSet(aSet(2), aSet(1))],
  ['a subset', aSet(1, 2, 3), aSet(1, 3)],
  ['a subset of objects', aSet({ a: 1 }, { a: 2 }, { a: 3 }), aSet({ a: 3 }, { a: 1 })],
  ['a subset of many objects', aSet({ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }), aSet({ a: 4 }, { a: 2 })],
  ['a set of objects against its prefix', aSet({ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }, { a: 5 }), aSet({ a: 1 }, { a: 2 })],

  // Maps
  ['equal maps', aMap([1, { a: 1 }]), aMap([1, { a: 1 }])],
  ['different map values', aMap([1, 'a']), aMap([1, 'b'])],
  ['different map keys', aMap([1, 'a']), aMap([2, 'a'])],
  ['maps of different size', aMap([1, 1]), aMap([1, 1], [2, 2])],
  ['map keys of objects', aMap([{ a: 1 }, 1]), aMap([{ a: 1 }, 1])],
  ['map keys of objects, different values', aMap([{ a: 1 }, 1]), aMap([{ a: 1 }, 2])],
  ['maps of two object keys, swapped', aMap([{ a: 1 }, 1], [{ a: 2 }, 2]), aMap([{ a: 2 }, 2], [{ a: 1 }, 1])],
  ['maps of two object keys, mismatched values', aMap([{ a: 1 }, 1], [{ a: 2 }, 2]), aMap([{ a: 2 }, 1], [{ a: 1 }, 2])],
  ['maps of many object keys', aMap([{ a: 1 }, 1], [{ a: 2 }, 2], [{ a: 3 }, 3]), aMap([{ a: 3 }, 3], [{ a: 1 }, 1], [{ a: 2 }, 2])],
  ['maps of many object keys, one value differs', aMap([{ a: 1 }, 1], [{ a: 2 }, 2], [{ a: 3 }, 3]), aMap([{ a: 3 }, 3], [{ a: 1 }, 1], [{ a: 2 }, 5])],
  ['maps of an object and primitive keys', aMap([{ a: 1 }, 1], ['k', 2]), aMap(['k', 2], [{ a: 1 }, 1])],
  ['maps of loosely equal keys', aMap([1, 'a']), aMap(['1', 'a'])],
  ['maps of loosely equal many keys', aMap([1, 'a'], [2, 'b'], [3, 'c']), aMap(['1', 'a'], ['2', 'b'], ['3', 'c'])],
  ['maps of a null key and an undefined key', aMap([null, 1]), aMap([undefined, 1])],
  ['maps with NaN keys', aMap([NaN, 1], [1, 2]), aMap([1, 2], [NaN, 1])],
  ['maps with undefined values', aMap([1, undefined]), aMap([2, undefined])],
  ['a map and a map subclass', aMap([1, 1]), new MyMap([[1, 1]])],
  ['a map and a set', aMap([1, 1]), aSet(1)],
  ['a map with a key', withExtra(aMap([1, 1]), { a: 1 }), aMap([1, 1])],
  ['a submap', aMap([1, 1], [2, 2], [3, 3]), aMap([1, 1], [3, 3])],
  ['a submap of object keys', aMap([{ a: 1 }, 1], [{ a: 2 }, 2], [{ a: 3 }, 3], [{ a: 4 }, 4]), aMap([{ a: 4 }, 4], [{ a: 2 }, 2])],
  ['maps of maps', aMap([1, aMap([2, 3])]), aMap([1, aMap([2, 3])])],
  ['a map of a map in a set', aSet(aMap([1, 2])), aSet(aMap([1, 2]))],

  // WeakSet, WeakMap, Promise, URL, Proxy
  ['the same WeakSet', new WeakSet(), new WeakSet()],
  ['two WeakSets of the same object', new WeakSet([shared]), new WeakSet([shared])],
  ['a WeakSet in an object', { w: new WeakSet() }, { w: new WeakSet() }],
  ['the same WeakMap, held twice', { w: new WeakMap() }, { w: new WeakMap() }],
  ['two WeakMaps', new WeakMap(), new WeakMap()],
  ['a WeakMap and a WeakSet', new WeakMap(), new WeakSet()],
  ['promises', Promise.resolve(1), Promise.resolve(1)],
  ['a promise with a key', withExtra(Promise.resolve(1), { a: 1 }), Promise.resolve(1)],
  ['equal URLs', new URL('https://a.example/x?y=1'), new URL('https://a.example/x?y=1')],
  ['different URLs', new URL('https://a.example/x'), new URL('https://b.example/x')],
  ['URLs differing in the hash', new URL('https://a.example/x#a'), new URL('https://a.example/x#b')],
  ['a URL and its string', new URL('https://a.example/'), 'https://a.example/'],
  ['a URL and an object', new URL('https://a.example/'), {}],
  ['an object and a URL', {}, new URL('https://a.example/')],
  ['a URL and a look-alike', new URL('https://a.example/'), { href: 'https://a.example/', protocol: 'https:' }],
  ['a look-alike and a URL', { href: 'https://a.example/', protocol: 'https:' }, new URL('https://a.example/')],
  ['two look-alikes', { href: 'https://a.example/', protocol: 'https:' }, { href: 'https://a.example/', protocol: 'https:' }],
  ['a URL and a URL with a key', new URL('https://a.example/'), withExtra(new URL('https://a.example/'), { a: 1 })],
  ['URLs inside objects', { u: new URL('https://a.example/') }, { u: new URL('https://a.example/') }],
  ['two URLSearchParams', new URLSearchParams('a=1'), new URLSearchParams('a=1')],
  ['different URLSearchParams', new URLSearchParams('a=1'), new URLSearchParams('a=2')],
  ['a Proxy of an object', new Proxy({ a: 1 }, {}), { a: 1 }],
  ['Proxies of equal objects', new Proxy({ a: 1 }, {}), new Proxy({ a: 1 }, {})],
  ['a Proxy of an array', new Proxy([1, 2], {}), [1, 2]],
  ['a Proxy of a Map', new Proxy(new Map(), {}), new Map()],
  ['a Proxy of a Date', new Proxy(new Date(0), {}), new Date(0)],
  ['a Proxy of an error', new Proxy(new Error('x'), {}), new Error('x')],
  ['a Proxy of a function', new Proxy(fn, {}), fn],
  ['a generator object and itself', (function * () { yield 1 })(), (function * () { yield 1 })()],
  ['a Math object', Math, Math],
  ['JSON and Math', JSON, Math],
  ['globalThis', globalThis, globalThis],
  ['AbortSignals', new AbortController().signal, new AbortController().signal],
  ['Blobs', new Blob(['a']), new Blob(['a'])],
  ['an EventTarget and an object', new EventTarget(), {}],
  ['TextEncoders', new TextEncoder(), new TextEncoder()],

  // Cycles
  ['a self reference', selfCycle(), selfCycle()],
  ['a self reference and an extra key', selfCycle(), selfCycle({ y: 2 })],
  ['a self reference and a different value', selfCycle(), selfCycle({ x: 2 })],
  ['a self reference and a plain object', selfCycle(), { x: 1, self: { x: 1 } }],
  ['a two-object cycle', twoCycle(1), twoCycle(1)],
  ['a two-object cycle with a different tail', twoCycle(1), twoCycle(2)],
  ['cyclic arrays', cyclicArray(2), cyclicArray(2)],
  ['cyclic arrays of different length', cyclicArray(2), cyclicArray(3)],
  ['cyclic maps', cyclicMap('a'), cyclicMap('a')],
  ['cyclic maps of different keys', cyclicMap('a'), cyclicMap('b')],
  ['cyclic sets', cyclicSet(), cyclicSet()],
  ['a cycle under an object', { inner: selfCycle() }, { inner: selfCycle() }],
  ['a cycle in an array of objects', [selfCycle(), selfCycle()], [selfCycle(), selfCycle()]],
  ['a shared and a copied reference', (() => { const o = { a: 1 }; return { x: o, y: o } })(), { x: { a: 1 }, y: { a: 1 } }],
  ['a cycle against a deeper cycle', selfCycle(), (() => { const inner = selfCycle(); return { x: 1, self: inner } })()],

  // Partial containment (the second value is the expected one)
  ['a contained object', { a: 1, b: { c: 2, d: 3 } }, { b: { c: 2 } }],
  ['a missing key', { a: 1 }, { b: 1 }],
  ['an expected undefined', { a: 1 }, { b: undefined }],
  ['an expected message', new Error('a'), new Error('')],
  ['a contained Set', aSet(1, 2, 3), aSet(2)],
  ['a contained Map', aMap([1, 1], [2, 2]), aMap([2, 2])],
  ['contained typed array bytes', new Uint8Array([1, 2, 3, 4]), new Uint8Array([2, 4])],
  ['contained typed array bytes of another kind', new Uint8Array([1, 2, 3, 4]), new Int8Array([2, 4])],
  ['contained ArrayBuffer bytes', new Uint8Array([1, 2, 3, 4]).buffer, new Uint8Array([1, 4]).buffer],
  ['a contained symbol key', { [sym]: 1, a: 1 }, { [sym]: 1 }],
  ['a missing symbol key', { a: 1 }, { [sym]: 1 }],
  ['a longer expected array', [1], [1, 2]]
]

describe('the comparisons against Node, pair by pair', () => {
  it.each(CORPUS)('%s', (_label, a, b) => {
    expect(shimAnswers(a, b)).toEqual(nodeAnswers(a, b))
    expect(shimAnswers(b, a)).toEqual(nodeAnswers(b, a))
  })
})

/** A small seeded generator: the same seed always draws the same numbers. */
function seeded (seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A random value drawn from `seed`. The decision numbered `changeAt` takes another branch than the seed would, so a
 * pair made from the same seed with and without a change differs in exactly one place, wherever it falls.
 */
function drawValue (seed: number, changeAt: number): unknown {
  const random = seeded(seed)
  const other = seeded(seed + 7919)
  let decision = 0
  const pick = (count: number): number => {
    const index = Math.floor(random() * count)
    const changed = decision++ === changeAt
    return changed ? (index + 1 + Math.floor(other() * (count - 1))) % count : index
  }
  const primitive = (): unknown => [0, -0, 1, 2, '1', 'a', NaN, true, false, null, undefined, 1n, sym][pick(13)]
  const build = (depth: number): unknown => {
    const kind = pick(depth >= 3 ? 1 : 14)
    switch (kind) {
      case 0: return primitive()
      case 1: return Array.from({ length: pick(4) }, () => build(depth + 1))
      case 2: { const keys = ['a', 'b', 'c']; const value: Record<string, unknown> = {}; for (const key of keys.slice(0, pick(4))) value[key] = build(depth + 1); return value }
      case 3: return new Set(Array.from({ length: pick(5) }, () => build(depth + 1)))
      case 4: return new Map(Array.from({ length: pick(4) }, (): [unknown, unknown] => [build(depth + 1), build(depth + 1)]))
      case 5: return new Date(pick(3))
      case 6: return pick(2) === 0 ? /a/g : /a/i
      case 7: return new Uint8Array(Array.from({ length: pick(4) }, () => pick(3)))
      case 8: return new Float32Array(Array.from({ length: pick(3) }, () => [0, -0, NaN][pick(3)] as number))
      case 9: return [Object(1), Object('a'), Object(true), Object(-0)][pick(4)]
      case 10: return pick(2) === 0 ? new Error('a') : new TypeError('a', { cause: build(depth + 1) })
      case 11: { const value: unknown[] = []; value[pick(3) + 1] = build(depth + 1); return value }
      case 12: return pick(2) === 0 ? new Point(pick(2), pick(2)) : { x: pick(2), y: pick(2) }
      default: return { [sym]: build(depth + 1), a: build(depth + 1) }
    }
  }
  return build(0)
}

describe('random structures, one value changed', () => {
  it('answers as Node does for 400 seeded pairs, each way round', () => {
    const wrong: string[] = []
    const verdicts = { strictEqual: 0, strictUnequal: 0, partialEqual: 0, looseOnly: 0 }
    for (let seed = 1; seed <= 400; seed++) {
      const a = drawValue(seed, -1)
      const b = drawValue(seed, seed % 9)
      for (const [x, y] of [[a, b], [b, a], [a, drawValue(seed, -1)]] as const) {
        const node = nodeAnswers(x, y)
        const shim = shimAnswers(x, y)
        if (node.strict === true) verdicts.strictEqual++; else verdicts.strictUnequal++
        if (node.partial === true) verdicts.partialEqual++
        if (node.loose === true && node.strict === false) verdicts.looseOnly++
        if (JSON.stringify(node) !== JSON.stringify(shim)) wrong.push(`seed ${seed}: node ${JSON.stringify(node)}, shim ${JSON.stringify(shim)}`)
      }
    }
    expect(wrong).toEqual([])
    // The draw must reach both answers in every mode, or agreeing with Node would prove little.
    expect(verdicts.strictEqual).toBeGreaterThan(100)
    expect(verdicts.strictUnequal).toBeGreaterThan(100)
    expect(verdicts.partialEqual).toBeGreaterThan(100)
    expect(verdicts.looseOnly).toBeGreaterThan(20)
  })
})

describe('large typed arrays', () => {
  it('compares sixteen million bytes as Node does, without listing sixteen million keys', () => {
    const a = new Uint8Array(2 ** 24)
    const b = new Uint8Array(2 ** 24)
    expect(isDeepStrictEqual(a, b)).toBe(nodeIsDeepStrictEqual(a, b))
    expect(isDeepStrictEqual(a, b)).toBe(true)
    b[b.length - 1] = 1
    expect(isDeepStrictEqual(a, b)).toBe(false)
    expect(isDeepEqual(a, b, false)).toBe(false)
    expect(isPartialStrictEqual(new Uint8Array(2 ** 24), new Uint8Array(8))).toBe(true)
    const floats = new Float64Array(2 ** 23)
    expect(isDeepEqual(floats, new Float64Array(2 ** 23), false)).toBe(true)
  })

  it('looks for a named own property on a typed array of up to 65,536 elements, as Node does', () => {
    const marked = Object.assign(new Uint8Array(65536), { note: 1 })
    const plain = new Uint8Array(65536)
    expect(isDeepStrictEqual(marked, plain)).toBe(false)
    expect(isDeepStrictEqual(marked, plain)).toBe(nodeIsDeepStrictEqual(marked, plain))
  })

  it('does not look for one past that size, where Node does: the stated difference', () => {
    const marked = Object.assign(new Uint8Array(65537), { note: 1 })
    const plain = new Uint8Array(65537)
    expect(nodeIsDeepStrictEqual(marked, plain)).toBe(false)
    expect(isDeepStrictEqual(marked, plain)).toBe(true)
    // A symbol key costs nothing to list, so it is still compared.
    const tagged = Object.assign(new Uint8Array(65537), { [sym]: 1 })
    expect(isDeepStrictEqual(tagged, plain)).toBe(false)
  })

  it('compares an array of 300,000 elements as Node does', () => {
    const a = Array.from({ length: 300000 }, (_, i) => i)
    const b = a.slice()
    expect(isDeepStrictEqual(a, b)).toBe(true)
    b[299999] = -1
    expect(isDeepStrictEqual(a, b)).toBe(false)
  })
})

describe('the shape of the exports', () => {
  it('isDeepStrictEqual is Node\'s own kind of function', () => {
    expect(isDeepStrictEqual.name).toBe(nodeIsDeepStrictEqual.name)
    expect(isDeepStrictEqual.length).toBe(nodeIsDeepStrictEqual.length)
    expect('prototype' in isDeepStrictEqual).toBe('prototype' in nodeIsDeepStrictEqual)
  })

  it('a third argument that is truthy skips the prototypes, as in Node', () => {
    expect(isDeepStrictEqual(Object.create(null), {}, true)).toBe(nodeIsDeepStrictEqual(Object.create(null), {}, true))
    expect(isDeepStrictEqual(Object.create(null), {}, true)).toBe(true)
    expect(isDeepStrictEqual(Object.create(null), {})).toBe(false)
    expect(isDeepStrictEqual(new Point(1, 2), { x: 1, y: 2 }, true)).toBe(true)
  })
})
