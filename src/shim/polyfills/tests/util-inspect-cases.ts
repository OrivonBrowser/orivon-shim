// The values the inspector and the formatter are held to against Node, and the option sets they are asked with. A case is a
// factory, so a value that is changed or logs what is asked of it is made fresh for each engine.

import * as nodeUtil from 'node:util'

export interface Case {
  readonly name: string
  readonly make: () => unknown
}

const custom = nodeUtil.inspect.custom

class Plain { a = 1; b = 'two' }
class Base { base = true }
class Derived extends Base { derived = 1 }
class Accessors {
  #hidden = 5
  get value (): number { return this.#hidden }
  set value (next: number) { this.#hidden = next }
  static shared = 1
  static method (): void {}
}
class TaggedClass { get [Symbol.toStringTag] (): string { return 'Tagged' } }
class MyMap extends Map<unknown, unknown> {}
class MySet extends Set<unknown> {}
class MyArray extends Array<unknown> {}
class MyError extends Error { code = 'E_MINE' }
class NamedError extends Error { override name = 'NamedError' }

function nullProto (props: Record<string, unknown>): object {
  return Object.assign(Object.create(null) as object, props)
}

function circular (): unknown {
  const a: Record<string, unknown> = { name: 'a' }
  a.self = a
  a.child = { parent: a, list: [a] }
  return a
}

function twoCycles (): unknown {
  const a: Record<string, unknown> = {}
  const b: Record<string, unknown> = {}
  a.b = b
  b.a = a
  b.self = b
  return { a, b }
}

function withGetters (): unknown {
  const target = {
    plain: 1,
    get computed () { return { inner: [1, 2] } },
    get scalar () { return 7 },
    get nothing () { return null },
    get boom (): number { throw new Error('getter failed') },
    set onlySet (_value: number) {},
    get both () { return 'x' },
    set both (_value: string) {}
  }
  return target
}

function deep (levels: number): unknown {
  let value: unknown = { leaf: true }
  for (let i = 0; i < levels; i++) value = { level: i, next: value, items: [i, i + 1] }
  return value
}

/** `object` with one property defined as `descriptor` says, for the values an object literal cannot build. */
function defined<T extends object> (object: T, key: PropertyKey, descriptor: PropertyDescriptor): T {
  // orivon:locked-global -- `object` is a value built for a test, never a page global
  Object.defineProperty(object, key, descriptor)
  return object
}

function numbered (count: number): number[] {
  return Array.from({ length: count }, (_value, index) => index * 7 - 3)
}

function errorWithoutStack (): Error {
  const error = new Error('no stack here')
  ;(error as { stack?: string | undefined }).stack = undefined
  return error
}

function errorWithChangedFields (): Error {
  const error = new Error('first')
  error.name = 'CustomName'
  error.message = 'second'
  return error
}

function errorInPrototypeChain (): object {
  return Object.create(Error.prototype) as object
}

function manyFrames (): Error {
  const error = new Error('deep')
  error.stack = ['Error: deep', ...Array.from({ length: 30 }, (_value, index) => `    at fn${index % 3} (file.js:${index % 3 + 1}:1)`)].join('\n')
  return error
}

function errorWithCauseChain (): Error {
  return new Error('outer', { cause: new TypeError('middle', { cause: new RangeError('inner') }) })
}

function aggregate (): Error {
  return new AggregateError([new Error('a'), new TypeError('b')], 'several')
}

function errorWithStackFrames (): Error {
  const error = new Error('framed')
  error.stack = [
    'Error: framed',
    `    at run (${process.cwd()}/src/index.js:10:5)`,
    `    at load (${process.cwd()}/node_modules/pkg/lib/a.js:3:9)`,
    `    at load (${process.cwd()}/node_modules/@scope/pkg/lib/a.js:3:9)`,
    '    at node:internal/main/run_main_module:28:49',
    '    at file:///elsewhere/app.mjs:1:1'
  ].join('\n')
  return error
}

function argumentsObject (): unknown {
  return (function (..._args: unknown[]) { return arguments })(1, 'two', { three: 3 })
}

function sparseArray (): unknown[] {
  const array: unknown[] = [1, , 3]
  array[10] = 'ten'
  array.length = 15
  return array
}

function hugeSparse (): unknown[] {
  const array: unknown[] = []
  array[5] = 'five'
  array[2 ** 20] = 'big'
  return array
}

function arrayWithKeys (): unknown[] {
  return Object.assign([1, 2, 3], { extra: 'x', [Symbol('s')]: 1 })
}

function boxedWithKey (): unknown {
  return Object.assign(new Number(3), { extra: 1 })
}

function classWithCustomName (): unknown {
  const klass = class Original {}
  Object.defineProperty(klass, 'name', { value: 'Renamed' })
  return klass
}

function functionWithName (value: unknown): unknown {
  const fn = (): void => {}
  Object.defineProperty(fn, 'name', { value })
  return fn
}

function nullProtoFunction (): unknown {
  const fn = function named () {}
  Object.setPrototypeOf(fn, null)
  return fn
}

function constructorOverridden (): unknown {
  const value = new Plain() as Plain & { constructor?: unknown }
  Object.defineProperty(value, 'constructor', { value: 'not a function', enumerable: false })
  return value
}

function customReturning (result: unknown): unknown {
  return { [custom] () { return result } }
}

function customDeep (): unknown {
  return {
    outer: {
      [custom] (depth: number, options: { stylize: (text: string, style: string) => string }) {
        return `custom(depth=${depth}, color=${options.stylize('x', 'number') === 'x'})\nsecond line`
      }
    }
  }
}

function customObjectResult (): unknown {
  return { [custom] () { return { replaced: [1, 2, 3] } } }
}

function customReturnsThis (): unknown {
  const value: Record<string | symbol, unknown> = { kept: 1 }
  value[custom] = function (this: unknown) { return this }
  return value
}

function customOnPrototype (): unknown {
  class WithCustom { [custom] (): string { return 'WithCustom<>' } }
  return [new WithCustom(), WithCustom.prototype, WithCustom]
}

export const PRIMITIVES: Case[] = [
  { name: 'zero', make: () => 0 },
  { name: 'negative zero', make: () => -0 },
  { name: 'float', make: () => 1.5 },
  { name: 'NaN', make: () => NaN },
  { name: 'Infinity', make: () => -Infinity },
  { name: 'exponent', make: () => 1e21 },
  { name: 'long decimal', make: () => 123456789.123456789 },
  { name: 'negative integer', make: () => -1234567 },
  { name: 'small decimal', make: () => 0.000001234 },
  { name: 'bigint', make: () => 12345678901234567890n },
  { name: 'negative bigint', make: () => -10n },
  { name: 'true', make: () => true },
  { name: 'undefined', make: () => undefined },
  { name: 'null', make: () => null },
  { name: 'symbol', make: () => Symbol('a b') },
  { name: 'symbol without description', make: () => Symbol() },
  { name: 'well-known symbol', make: () => Symbol.iterator },
  { name: 'registered symbol', make: () => Symbol.for('x') },
  { name: 'empty string', make: () => '' },
  { name: 'single quote', make: () => "it's" },
  { name: 'double quote', make: () => 'say "hi"' },
  { name: 'both quotes', make: () => 'it\'s "both"' },
  { name: 'all three quotes', make: () => 'it\'s "all" `three`' },
  { name: 'template marker', make: () => 'it\'s "${x}"' },
  { name: 'newline', make: () => 'line1\nline2' },
  { name: 'tab and return', make: () => 'a\tb\rc' },
  { name: 'control characters', make: () => '\x00\x01\x1f\x7f\x80\x9f' },
  { name: 'backslash', make: () => 'a\\b' },
  { name: 'astral', make: () => '\u{1F600} \u{10FFFF}' },
  { name: 'lone surrogates', make: () => 'a\ud800b\udc00c' },
  { name: 'accents', make: () => 'café ü' },
  { name: 'string past the break', make: () => 'word '.repeat(30) },
  { name: 'multi-line string past the break', make: () => 'a line of some length\n'.repeat(8) },
  { name: 'very long string', make: () => 'x'.repeat(20000) },
  { name: 'very long string with escapes', make: () => "'\n".repeat(3000) }
]

export const OBJECTS: Case[] = [
  { name: 'empty object', make: () => ({}) },
  { name: 'flat object', make: () => ({ a: 1, b: 'two', c: [3], d: null, e: undefined }) },
  { name: 'nested past depth 2', make: () => ({ a: { b: { c: { d: { e: 1 } } } } }) },
  { name: 'deeper structure', make: () => deep(6) },
  { name: 'keys needing quotes', make: () => ({ 'a-b': 1, 1: 2, '': 3, 'with space': 4, "it's": 5, $dollar: 6, _under: 7, 'ünï': 8 }) },
  { name: '__proto__ key', make: () => defined({}, '__proto__', { value: 1, enumerable: true }) },
  { name: 'symbol keys', make: () => ({ [Symbol('k')]: 1, [Symbol.iterator]: 2, [Symbol()]: 3, plain: 4 }) },
  { name: 'non-enumerable', make: () => defined({ shown: 1 }, 'hidden', { value: 2, enumerable: false }) },
  { name: 'accessors', make: withGetters },
  { name: 'many keys', make: () => Object.fromEntries(Array.from({ length: 30 }, (_value, index) => [`key${index}`, index])) },
  { name: 'long values', make: () => ({ first: 'a'.repeat(50), second: 'b'.repeat(50), third: ['c'.repeat(30), 'd'.repeat(30)] }) },
  { name: 'string with newlines in an object', make: () => ({ text: 'first line of text\nsecond line of text\nthird line of text that goes on', other: 1 }) },
  { name: 'object in array in object', make: () => ({ list: [{ a: 1 }, { b: [1, { c: 2 }] }] }) },
  { name: 'class instance', make: () => new Plain() },
  { name: 'derived instance', make: () => new Derived() },
  { name: 'instance with accessor', make: () => new Accessors() },
  { name: 'tagged class instance', make: () => new TaggedClass() },
  { name: 'tag on a plain object', make: () => ({ [Symbol.toStringTag]: 'Foo', x: 1 }) },
  { name: 'tag equal to constructor', make: () => Object.assign(new Plain(), { [Symbol.toStringTag]: 'Plain' }) },
  { name: 'non-string tag', make: () => ({ [Symbol.toStringTag]: 5 }) },
  { name: 'tag getter that throws', make: () => ({ get [Symbol.toStringTag] (): string { throw new Error('no tag') } }) },
  { name: 'null prototype', make: () => nullProto({ a: 1 }) },
  { name: 'empty null prototype', make: () => nullProto({}) },
  { name: 'null prototype with a tag', make: () => nullProto({ [Symbol.toStringTag]: 'Tag', a: 1 }) },
  { name: 'inherited properties', make: () => Object.create({ inherited: 1 }, { own: { value: 2, enumerable: true } }) },
  { name: 'prototype with a constructor', make: () => Plain.prototype },
  { name: 'Object.prototype', make: () => Object.prototype },
  { name: 'constructor overridden', make: constructorOverridden },
  { name: 'Math', make: () => Math },
  { name: 'JSON', make: () => JSON },
  { name: 'Reflect', make: () => Reflect },
  { name: 'arguments', make: argumentsObject },
  { name: 'generator object', make: () => (function * () { yield 1 })() },
  { name: 'async generator object', make: () => (async function * () { yield 1 })() },
  { name: 'array iterator', make: () => [1, 2][Symbol.iterator]() },
  { name: 'string iterator', make: () => 'ab'[Symbol.iterator]() },
  { name: 'circular object', make: circular },
  { name: 'two cycles', make: twoCycles },
  { name: 'circular array', make: () => { const list: unknown[] = [1]; list.push(list); return list } },
  { name: 'circular map', make: () => { const map = new Map<unknown, unknown>(); map.set('self', map); return map } },
  { name: 'circular set', make: () => { const set = new Set<unknown>(); set.add(set); return set } },
  { name: 'pending promise', make: () => new Promise(() => {}) },
  { name: 'promise subclass', make: () => new (class MyPromise extends Promise<number> {})(() => {}) },
  { name: 'pending promise with a key', make: () => Object.assign(new Promise(() => {}), { extra: 1 }) },
  { name: 'WeakRef', make: () => new WeakRef({}) },
  { name: 'proxy without traps', make: () => new Proxy({ a: 1 }, {}) },
  { name: 'proxy of an array without traps', make: () => new Proxy([1, 2], {}) }
]

export const COLLECTIONS: Case[] = [
  { name: 'empty array', make: () => [] },
  { name: 'small array', make: () => [1, 2, 3] },
  { name: 'array with undefined and null', make: () => [undefined, null, 0, '', false] },
  { name: 'sparse array', make: sparseArray },
  { name: 'huge sparse array', make: hugeSparse },
  { name: 'array of five holes', make: () => new Array(5) },
  { name: 'array with extra keys', make: arrayWithKeys },
  { name: 'array past maxArrayLength', make: () => numbered(130) },
  { name: 'seven numbers', make: () => numbered(7) },
  { name: 'twenty-seven numbers', make: () => numbered(27) },
  { name: 'numbers of mixed width', make: () => [1, 22, 333, 4444, 55555, 666666, 7777777, 88888888, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
  { name: 'strings that group', make: () => ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa'] },
  { name: 'strings of very different length', make: () => ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'a very long string that is much longer than the others in this list'] },
  { name: 'wide characters', make: () => ['中文', '日本語', '한글', 'ascii', 'x', 'y', 'z', '\u{1F600}', 'abc', 'def'] },
  { name: 'combining characters', make: () => ['é', 'à́', 'plain', 'b', 'c', 'd', 'e', 'f', 'g', '​', 'zero‍width'] },
  { name: 'bigints', make: () => [1n, 22n, 333n, 4444n, 55555n, 666666n, 7777777n, 8n] },
  { name: 'arrays in an array', make: () => [[1, 2], [3, 4], [5, [6, [7, [8]]]]] },
  { name: 'array of objects', make: () => Array.from({ length: 8 }, (_value, index) => ({ index, label: `item${index}` })) },
  { name: 'array subclass', make: () => MyArray.from([1, 2, 3]) },
  { name: 'array with a tag', make: () => Object.assign([1], { [Symbol.toStringTag]: 'Tagged' }) },
  { name: 'null-prototype array', make: () => Object.setPrototypeOf([1, 2], null) },
  { name: 'empty map', make: () => new Map() },
  { name: 'map', make: () => new Map<unknown, unknown>([[1, 'one'], ['two', { 2: 2 }], [{ k: 1 }, [1]]]) },
  { name: 'map past maxArrayLength', make: () => new Map(Array.from({ length: 120 }, (_value, index) => [index, index])) },
  { name: 'map with an extra key', make: () => Object.assign(new Map([[1, 2]]), { extra: true }) },
  { name: 'map subclass', make: () => new MyMap([[1, 2]]) },
  { name: 'null-prototype map', make: () => Object.setPrototypeOf(new Map([[1, 2]]), null) },
  { name: 'empty set', make: () => new Set() },
  { name: 'set', make: () => new Set<unknown>([1, 'two', { three: 3 }, [4]]) },
  { name: 'set past maxArrayLength', make: () => new Set(numbered(120)) },
  { name: 'set subclass', make: () => new MySet([1]) },
  { name: 'null-prototype set', make: () => Object.setPrototypeOf(new Set([1]), null) },
  { name: 'nested collections', make: () => new Map([[new Set([1]), new Map([[2, new Set([3])]])]]) },
  { name: 'Uint8Array', make: () => new Uint8Array([1, 2, 3]) },
  { name: 'empty typed array', make: () => new Float64Array(0) },
  { name: 'typed array past maxArrayLength', make: () => new Uint8Array(150).map((_value, index) => index) },
  { name: 'Float32Array', make: () => new Float32Array([1.5, -0, NaN, Infinity, 0.1]) },
  { name: 'BigInt64Array', make: () => new BigInt64Array([1n, -2n, 3n]) },
  { name: 'typed array with a key', make: () => Object.assign(new Int16Array([1, 2]), { extra: 'x' }) },
  { name: 'typed array view', make: () => new Uint8Array([1, 2, 3, 4, 5]).subarray(1, 4) },
  { name: 'null-prototype typed array', make: () => Object.setPrototypeOf(new Uint8Array([1, 2]), null) },
  { name: 'ArrayBuffer', make: () => new Uint8Array([1, 2, 3, 250]).buffer },
  { name: 'empty ArrayBuffer', make: () => new ArrayBuffer(0) },
  { name: 'ArrayBuffer past maxArrayLength', make: () => new Uint8Array(150).fill(171).buffer },
  { name: 'SharedArrayBuffer', make: () => new SharedArrayBuffer(4) },
  { name: 'DataView', make: () => new DataView(new ArrayBuffer(4), 1, 2) },
  { name: 'Buffer', make: () => Buffer.from('hello') }
]

export const ERRORS: Case[] = [
  { name: 'error', make: () => new Error('boom') },
  { name: 'error without a message', make: () => new Error() },
  { name: 'error with a multi-line message', make: () => new Error('one\ntwo\nthree') },
  { name: 'type error', make: () => new TypeError('wrong') },
  { name: 'error subclass', make: () => new MyError('mine') },
  { name: 'error subclass with a name', make: () => new NamedError('named') },
  { name: 'error with extra keys', make: () => Object.assign(new Error('keys'), { code: 'E_X', details: { a: 1 } }) },
  { name: 'error with cause', make: () => new Error('outer', { cause: new Error('inner') }) },
  { name: 'error with a primitive cause', make: () => new Error('outer', { cause: 'just text' }) },
  { name: 'cause chain', make: errorWithCauseChain },
  { name: 'aggregate error', make: aggregate },
  { name: 'error without a stack', make: errorWithoutStack },
  { name: 'error with a changed name and message', make: errorWithChangedFields },
  { name: 'error with a non-string stack', make: () => Object.assign(new Error('odd'), { stack: { not: 'text' } }) },
  { name: 'error with an empty stack', make: () => Object.assign(new Error('empty'), { stack: '' }) },
  { name: 'error whose name is not a string', make: () => Object.assign(new Error('nameless'), { name: 5 }) },
  { name: 'error with the name removed', make: () => { return defined(new Error('gone'), 'name', { value: undefined }) } },
  { name: 'error whose message getter throws', make: () => defined(new Error('x'), 'message', { get () { throw new Error('no message') } }) },
  { name: 'error whose stack getter throws', make: () => defined(new Error('x'), 'stack', { get () { throw new Error('no stack') } }) },
  { name: 'error with a null prototype', make: () => Object.setPrototypeOf(new Error('bare'), null) },
  { name: 'Error.prototype', make: () => Object.create(Error.prototype) as object },
  { name: 'error made by Object.create', make: errorInPrototypeChain },
  { name: 'error with many frames', make: manyFrames },
  { name: 'error with frames of every kind', make: errorWithStackFrames },
  { name: 'error in an object', make: () => ({ error: new Error('inside'), list: [new RangeError('in a list')] }) },
  { name: 'DOMException', make: () => new DOMException('aborted', 'AbortError') },
  { name: 'error with a tag', make: () => Object.assign(new Error('tagged'), { [Symbol.toStringTag]: 'Tag' }) }
]

export const OTHERS: Case[] = [
  { name: 'function', make: () => function plain () {} },
  { name: 'anonymous function', make: () => (() => () => {})() },
  { name: 'arrow function', make: () => { const arrow = (): void => {}; return arrow } },
  { name: 'async function', make: () => async function load () {} },
  { name: 'generator function', make: () => function * gen () {} },
  { name: 'async generator function', make: () => async function * gen () {} },
  { name: 'bound function', make: () => function target () {}.bind(null) },
  { name: 'method', make: () => ({ method () {} }).method },
  { name: 'class', make: () => Plain },
  { name: 'derived class', make: () => Derived },
  { name: 'anonymous class', make: () => (() => class {})() },
  { name: 'class with a renamed name', make: classWithCustomName },
  { name: 'class with statics', make: () => Accessors },
  { name: 'class extending null', make: () => class Bare extends null {} },
  { name: 'native function', make: () => Math.max },
  { name: 'function with a non-string name', make: () => functionWithName(5) },
  { name: 'function with an empty name', make: () => functionWithName('') },
  { name: 'function with keys', make: () => Object.assign(function withKeys () {}, { a: 1, b: { c: 2 } }) },
  { name: 'function with a null prototype', make: nullProtoFunction },
  { name: 'Function.prototype', make: () => Function.prototype },
  { name: 'Date', make: () => new Date(Date.UTC(2020, 1, 29, 12, 30, 45, 123)) },
  { name: 'invalid Date', make: () => new Date(NaN) },
  { name: 'Date with a key', make: () => Object.assign(new Date(0), { extra: 1 }) },
  { name: 'Date subclass', make: () => new (class Moment extends Date {})(0) },
  { name: 'null-prototype Date', make: () => Object.setPrototypeOf(new Date(0), null) },
  { name: 'RegExp', make: () => /ab+c/gi },
  { name: 'RegExp with a key', make: () => Object.assign(/x/, { extra: 1 }) },
  { name: 'RegExp subclass', make: () => new (class Pattern extends RegExp {})('y', 'u') },
  { name: 'null-prototype RegExp', make: () => Object.setPrototypeOf(/z/, null) },
  { name: 'boxed Number', make: () => new Number(-0) },
  { name: 'boxed String', make: () => new String('boxed') },
  { name: 'boxed Boolean', make: () => new Boolean(false) },
  { name: 'boxed Symbol', make: () => Object(Symbol('boxed')) },
  { name: 'boxed BigInt', make: () => Object(10n) },
  { name: 'boxed with a key', make: boxedWithKey },
  { name: 'boxed String with a key', make: () => Object.assign(new String('ab'), { extra: 1 }) },
  { name: 'null-prototype boxed', make: () => Object.setPrototypeOf(new Number(1), null) },
  { name: 'boxed with a tag', make: () => Object.assign(new Number(1), { [Symbol.toStringTag]: 'Tagged' }) }
]

export const CUSTOM: Case[] = [
  { name: 'custom returning a string', make: () => customReturning('custom text') },
  { name: 'custom returning a multi-line string', make: () => ({ nested: [customReturning('a\nb')] }) },
  { name: 'custom returning an object', make: customObjectResult },
  { name: 'custom returning a number', make: () => customReturning(5) },
  { name: 'custom returning this', make: customReturnsThis },
  { name: 'custom with its arguments', make: customDeep },
  { name: 'custom on a prototype', make: customOnPrototype },
  { name: 'custom that is not a function', make: () => ({ [custom]: 5, a: 1 }) },
  { name: 'custom that throws', make: () => ({ [custom] () { throw new Error('custom failed') } }) }
]

export const ALL: Case[] = [...PRIMITIVES, ...OBJECTS, ...COLLECTIONS, ...ERRORS, ...OTHERS, ...CUSTOM]

/** Option sets, each with a name for the test title. */
export const OPTIONS: ReadonlyArray<readonly [string, nodeUtil.InspectOptions]> = [
  ['defaults', {}],
  ['depth 0', { depth: 0 }],
  ['depth 1', { depth: 1 }],
  ['unlimited depth', { depth: null }],
  ['show hidden', { showHidden: true }],
  ['compact false', { compact: false }],
  ['compact true', { compact: true }],
  ['compact 1', { compact: 1 }],
  ['compact 5', { compact: 5 }],
  ['break length 20', { breakLength: 20 }],
  ['break length infinity', { breakLength: Infinity }],
  ['sorted', { sorted: true }],
  ['sorted by a comparator', { sorted: (a, b) => (a < b ? 1 : a > b ? -1 : 0) }],
  ['numeric separator', { numericSeparator: true }],
  ['getters', { getters: true }],
  ['getters get', { getters: 'get' }],
  ['getters set', { getters: 'set' }],
  ['colors', { colors: true }],
  ['max array length 2', { maxArrayLength: 2 }],
  ['max array length 0', { maxArrayLength: 0 }],
  ['unlimited array length', { maxArrayLength: null }],
  ['max string length 5', { maxStringLength: 5 }],
  ['no custom inspect', { customInspect: false }],
  ['the options an assertion error uses', { compact: false, customInspect: false, depth: 1000, maxArrayLength: Infinity, showHidden: false, showProxy: false, sorted: true, getters: true }]
]
