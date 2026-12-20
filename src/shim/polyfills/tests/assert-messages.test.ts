// What a failed assertion says, call by call: the same failing call goes through `node:assert` and through the shim's
// `assert`, and what each leaves behind (the class, `message`, `generatedMessage`, `code`, `operator`, `actual`,
// `expected`, `diff`, the first line of the stack, the own keys, `toString`, the line the error prints as) must be
// the same. The table is the specification: a case is Node 24.11.1's answer, never a reading of its source.
// `ok` with no message is the one difference: Node reads the source text of the call, which a page cannot.

import nodeAssert from 'node:assert'
import { inspect as nodeInspect } from 'node:util'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import shimAssert from '../assert.js'
import { inspect as shimInspect } from '../util-inspect.js'

type Api = typeof nodeAssert
const node = nodeAssert as unknown as Api
const shim = shimAssert as unknown as Api

beforeAll(() => {
  // `fail` with more than one argument warns once; the warning is not what these cases compare.
  vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
})

interface Fingerprint {
  thrown: string
  name?: string
  code?: unknown
  message?: string
  generatedMessage?: unknown
  operator?: unknown
  actual?: string
  expected?: string
  diff?: unknown
  header?: string
  keys?: string[]
  asString?: string
  printed?: string
}

/** The first line of a stack: everything before the first frame. */
function stackHead (error: Error): string {
  const stack = error.stack ?? ''
  const at = stack.indexOf('\n    at ')
  return at === -1 ? stack : stack.slice(0, at)
}

/** Text without the lines of a stack's frames (their paths and positions are the machine's). */
function withoutFrames (text: string): string {
  return text.split('\n').filter((line) => !/^\s+at /.test(line)).join('\n')
}

/** The text an error prints as. */
function printed (error: object, inspect: (value: unknown) => string): string {
  return withoutFrames(inspect(error))
}

/** What a call leaves behind, in terms both sides can print: values through Node's own `inspect`. */
function fingerprint (run: () => unknown, inspect: (value: unknown) => string): Fingerprint {
  try { run() } catch (caught) {
    const error = caught as Error & Record<string, unknown>
    if (typeof error !== 'object' || error === null) return { thrown: nodeInspect(caught) }
    const base: Fingerprint = { thrown: error.constructor.name, name: error.name, code: error.code, message: error.message }
    if (error.code !== 'ERR_ASSERTION') return base
    return {
      ...base,
      generatedMessage: error.generatedMessage,
      operator: error.operator,
      actual: withoutFrames(nodeInspect(error.actual, { depth: 4 })),
      expected: withoutFrames(nodeInspect(error.expected, { depth: 4 })),
      diff: error.diff,
      header: stackHead(error),
      keys: Object.keys(error),
      asString: String(error),
      printed: printed(error, inspect)
    }
  }
  return { thrown: 'nothing' }
}

/** Runs `run` on both and collects the cases where they differ, so a failure names every one of them. */
function compare (cases: ReadonlyArray<readonly [string, (api: Api) => unknown]>): Array<{ label: string, node: Fingerprint, shim: Fingerprint }> {
  const different: Array<{ label: string, node: Fingerprint, shim: Fingerprint }> = []
  for (const [label, run] of cases) {
    const expected = fingerprint(() => run(node), (value) => nodeInspect(value))
    const actual = fingerprint(() => run(shim), (value) => shimInspect(value))
    try { expect(actual).toEqual(expected) } catch { different.push({ label, node: expected, shim: actual }) }
  }
  return different
}

class Point { constructor (public x: number, public y: number) {} }
class OtherPoint { constructor (public x: number, public y: number) {} }
class Tagged { get [Symbol.toStringTag] (): string { return 'Tagged' } }
class MyError extends Error {}

const circular: Record<string, unknown> = { name: 'loop' }
circular.self = circular
const circularToo: Record<string, unknown> = { name: 'loop' }
circularToo.self = circularToo
const sym = Symbol('s')
const shared = { a: 1 }
const withSymbolKey = { [sym]: 1, a: 1 }
const nullProto = Object.assign(Object.create(null) as object, { a: 1 })
const wide = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`key${String(index).padStart(2, '0')}`, index]))
const wideOther = { ...wide, key30: 'changed' }
const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } }
const deepOther = { a: { b: { c: { d: { e: { f: 2 } } } } } }
const longText = 'abcdefghij'.repeat(100)
const longTextOther = `${longText.slice(0, 500)}X${longText.slice(501)}`
const lines = Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n')
const linesOther = lines.replace('line 40', 'line forty')
const bigArray = Array.from({ length: 120 }, (_, index) => index)
const bigArrayOther = bigArray.map((value) => (value === 60 ? -1 : value))
const errorA = new Error('one', { cause: new TypeError('inner') })
const errorB = new Error('two', { cause: new TypeError('inner too') })

/** Values that print in one line, several lines, or past the cut Node makes. */
const values: ReadonlyArray<readonly [string, unknown]> = [
  ['1', 1], ['2', 2], ['0', 0], ['-0', -0], ['NaN', NaN], ['Infinity', Infinity], ['1n', 1n], ['10n', 10n],
  ['empty string', ''], ['a', 'a'], ['b', 'b'], ['abc', 'abc'], ['abd', 'abd'], ['quote', "it's"], ['double quote', 'say "hi"'], ['both quotes', 'it\'s "x"'],
  ['two lines', 'one\ntwo'], ['two other lines', 'one\nthree'], ['tab', 'a\tb'], ['escape', 'a\u001bb'], ['hello world', 'hello world'], ['hello there', 'hello there'],
  ['long text', longText], ['long text changed', longTextOther], ['80 lines', lines], ['80 lines changed', linesOther],
  ['true', true], ['false', false], ['null', null], ['undefined', undefined], ['symbol', Symbol('a')], ['symbol again', Symbol('a')],
  ['empty array', []], ['[1]', [1]], ['[1,2,3]', [1, 2, 3]], ['[1,2,4]', [1, 2, 4]], ['[1,2]', [1, 2]], ['120 numbers', bigArray], ['120 numbers changed', bigArrayOther],
  ['nested arrays', [[1, [2]], [3]]], ['nested arrays changed', [[1, [3]], [3]]], ['sparse', [1, , 3]], ['array with prop', Object.assign([1], { extra: true })],
  ['empty object', {}], ['{a:1}', { a: 1 }], ['{a:2}', { a: 2 }], ['{b:1}', { b: 1 }], ['{a:1,b:2}', { a: 1, b: 2 }], ['{a:"1"}', { a: '1' }],
  ['deep', deep], ['deep changed', deepOther], ['60 keys', wide], ['60 keys changed', wideOther], ['shared a', shared], ['shared a again', { a: 1 }],
  ['symbol key', withSymbolKey], ['null prototype', nullProto], ['circular', circular], ['circular again', circularToo],
  ['Point', new Point(1, 2)], ['Point again', new Point(1, 2)], ['Point changed', new Point(1, 3)], ['OtherPoint', new OtherPoint(1, 2)], ['Tagged', new Tagged()],
  ['Map', new Map([[1, 'a']])], ['Map changed', new Map([[1, 'b']])], ['Set', new Set([1, 2])], ['Set changed', new Set([1, 3])],
  ['Uint8Array', new Uint8Array([1, 2, 3])], ['Uint8Array changed', new Uint8Array([1, 2, 4])], ['Float64Array', new Float64Array([1.5, NaN])], ['ArrayBuffer', new ArrayBuffer(4)],
  ['Date', new Date(0)], ['Date again', new Date(0)], ['Date later', new Date(1000)], ['invalid Date', new Date(NaN)],
  ['RegExp', /a/g], ['RegExp changed', /a/i], ['Error', errorA], ['Error changed', errorB], ['RangeError', new RangeError('r')], ['MyError', new MyError('m')],
  ['function', function named () {}], ['arrow', () => 1], ['arrow again', () => 1], ['class', class Klass {}],
  ['Number box', Object(1)], ['String box', Object('s')], ['Boolean box', Object(true)], ['WeakMap', new WeakMap()], ['URL', new URL('https://a.test/')], ['URL again', new URL('https://b.test/')]
]

const strictOperators = ['strictEqual', 'notStrictEqual', 'deepStrictEqual', 'notDeepStrictEqual'] as const
const looseOperators = ['equal', 'notEqual', 'deepEqual', 'notDeepEqual'] as const

describe('every comparison, over every pair of values', () => {
  const pairs = (function * () {
    for (const [leftLabel, left] of values) for (const [rightLabel, right] of values) yield [`${leftLabel} / ${rightLabel}`, left, right] as const
  })()
  const all = [...pairs]

  for (const operator of [...strictOperators, ...looseOperators]) {
    it(`${operator} fails as Node's does`, () => {
      const different = compare(all.map(([label, left, right]) => [`${operator}: ${label}`, (api: Api) => (api[operator] as (a: unknown, b: unknown) => void)(left, right)] as const))
      expect(different).toEqual([])
    }, 60_000)
  }

  it('strict.equal and its kin are the strict forms, and fail as Node\'s do', () => {
    const different = compare(all.flatMap(([label, left, right]) => (['equal', 'notEqual', 'deepEqual', 'notDeepEqual'] as const).map((operator) =>
      [`strict.${operator}: ${label}`, (api: Api) => (api.strict[operator] as (a: unknown, b: unknown) => void)(left, right)] as const)))
    expect(different).toEqual([])
  }, 120_000)
})

/** A small, repeatable random source: the same seed gives the same structures on every run. */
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

/** A random value: a leaf, or an array, an object, a Map or a Set of values. */
function randomValue (random: () => number, depth: number): unknown {
  const pick = Math.floor(random() * (depth > 3 ? 6 : 12))
  switch (pick) {
    case 0: return Math.floor(random() * 5)
    case 1: return ['a', 'bb', 'it\'s', 'one\ntwo', ''][Math.floor(random() * 5)]
    case 2: return [true, false, null, undefined][Math.floor(random() * 4)]
    case 3: return random() < 0.5 ? -0 : 0.5
    case 4: return BigInt(Math.floor(random() * 3))
    case 5: return new Date(Math.floor(random() * 3) * 1000)
    case 6: case 7: return Array.from({ length: Math.floor(random() * 5) }, () => randomValue(random, depth + 1))
    case 8: case 9: return Object.fromEntries(Array.from({ length: Math.floor(random() * 5) }, (_, index) => [`k${Math.floor(random() * 4)}_${index}`, randomValue(random, depth + 1)]))
    case 10: return new Map(Array.from({ length: Math.floor(random() * 3) }, (_, index) => [index, randomValue(random, depth + 1)]))
    default: return new Set(Array.from({ length: Math.floor(random() * 3) }, () => randomValue(random, depth + 1)))
  }
}

/** The same structure with one leaf of it replaced. */
function changed (value: unknown, random: () => number): unknown {
  if (Array.isArray(value) && value.length > 0) { const copy = [...value] as unknown[]; const at = Math.floor(random() * copy.length); copy[at] = changed(copy[at], random); return copy }
  if (value instanceof Map && value.size > 0) { const copy = new Map(value); const key = [...copy.keys()][Math.floor(random() * copy.size)]; copy.set(key, changed(copy.get(key), random)); return copy }
  if (value instanceof Set) return new Set([...value, 'extra'])
  if (typeof value === 'object' && value !== null && !(value instanceof Date) && Object.keys(value).length > 0) {
    const copy = { ...value } as Record<string, unknown>
    const keys = Object.keys(copy)
    const key = keys[Math.floor(random() * keys.length)] as string
    copy[key] = changed(copy[key], random)
    return copy
  }
  return typeof value === 'number' ? value + 1 : 'changed'
}

describe('random structures with one value changed', () => {
  it('fail as Node\'s do, for every comparison, over 400 seeded pairs and 100 pairs of the same structure', () => {
    const random = seeded(20241119)
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (let index = 0; index < 500; index++) {
      const left = randomValue(random, 0)
      const right = index < 400 ? changed(left, random) : structuredClone(left)
      for (const operator of [...strictOperators, ...looseOperators]) {
        cases.push([`#${index} ${operator}`, (api) => (api[operator] as (a: unknown, b: unknown) => void)(left, right)])
      }
      cases.push([`#${index} full diff`, (api) => new api.Assert({ diff: 'full' } as ConstructorParameters<Api['Assert']>[0]).deepStrictEqual(left, right)])
    }
    expect(compare(cases)).toEqual([])
  }, 60_000)
})

describe('what no script can read of a value', () => {
  /** The message a failed call leaves, whichever side fails it. */
  function messageOf (run: () => void): string {
    try { run() } catch (error) { return (error as Error).message }
    return 'did not fail'
  }

  it('prints a Promise as pending, as util.inspect does here, where Node prints its result', () => {
    expect(messageOf(() => shim.strictEqual(Promise.resolve(1), Promise.resolve(2)))).toBe('Values have same structure but are not reference-equal:\n\nPromise {\n  <pending>\n}\n')
    expect(messageOf(() => node.strictEqual(Promise.resolve(1), Promise.resolve(2)))).toContain('Promise {\n+   1\n-   2\n  }')
  })

  it('prints a Map or Set iterator without its items, where Node prints them', () => {
    expect(messageOf(() => shim.strictEqual(new Map([[1, 2]]).entries(), new Map([[1, 3]]).entries()))).toBe('Values have same structure but are not reference-equal:\n\n[Map Iterator] {\n  <items unknown>\n}\n')
    expect(messageOf(() => node.strictEqual(new Map([[1, 2]]).entries(), new Map([[1, 3]]).entries()))).toContain('[Map Entries] {')
    expect(messageOf(() => shim.strictEqual(new Set([1]).values(), new Set([2]).values()))).toContain('<items unknown>')
  })
})

describe('what no script can read of a value named by an argument error', () => {
  /** The message of the error a call raises, whichever side raises it; the call may be asynchronous. */
  async function errorOf (run: () => unknown): Promise<string> {
    try { await run() } catch (error) { return (error as Error).message }
    return 'did not fail'
  }
  const bare = (value: object): object => Object.setPrototypeOf(value, null) as object

  it('prints a Promise the constructor of Assert refuses as pending, where Node prints its result', async () => {
    const assertOf = (api: Api): unknown => new api.Assert({ diff: Promise.resolve(1) as never })
    expect(await errorOf(() => assertOf(shim))).toBe("The property 'options.diff' must be one of: 'simple', 'full'. Received Promise { <pending> }")
    expect(await errorOf(() => assertOf(node))).toBe("The property 'options.diff' must be one of: 'simple', 'full'. Received Promise { 1 }")
  })

  it('prints a Promise a CallTracker refuses as pending, where Node prints its result', async () => {
    const calls = (api: Api): unknown => new api.CallTracker().getCalls(Promise.resolve(1) as never)
    expect(await errorOf(() => calls(shim))).toBe("The argument 'tracked' is not a tracked function. Received Promise { <pending> }")
    expect(await errorOf(() => calls(node))).toBe("The argument 'tracked' is not a tracked function. Received Promise { 1 }")
  })

  it('names a Map with no prototype and entries `[Object: null prototype]` in the argument error of doesNotThrow, where Node names its kind', async () => {
    const check = (api: Api): unknown => api.doesNotThrow(() => { throw new Error('x') }, bare(new Map([[1, 2]])) as never)
    expect(await errorOf(() => check(shim))).toBe('The "expected" argument must be of type function or an instance of RegExp. Received [Object: null prototype]')
    expect(await errorOf(() => check(node))).toBe('The "expected" argument must be of type function or an instance of RegExp. Received [Map: null prototype]')
  })

  it('names a Map with no prototype and entries `[Object: null prototype]` in the error of doesNotReject, where Node names its kind', async () => {
    const check = (api: Api): unknown => api.doesNotReject((() => bare(new Map([[1, 2]]))) as never)
    expect(await errorOf(() => check(shim))).toBe('Expected instance of Promise to be returned from the "promiseFn" function but got [Object: null prototype].')
    expect(await errorOf(() => check(node))).toBe('Expected instance of Promise to be returned from the "promiseFn" function but got [Map: null prototype].')
  })
})

describe('a Proxy whose prototype is itself', () => {
  // `getPrototypeOf` answers the Proxy, so a walk up the prototype chain never ends: Node prints the target, and so does the shim.
  const make = (): object => { const proxy: object = new Proxy({}, { getPrototypeOf: () => proxy }); return proxy }
  const calls: ReadonlyArray<readonly [string, (api: Api) => unknown]> = [
    ['strictEqual', (api) => api.strictEqual(make(), 1)],
    ['ifError', (api) => api.ifError(make())],
    ['partialDeepStrictEqual', (api) => api.partialDeepStrictEqual(make() as never, { a: 1 } as never)]
  ]

  it('is printed as the empty object it wraps, as Node prints it, by strictEqual, ifError and partialDeepStrictEqual', () => {
    expect(compare(calls)).toEqual([])
    const messageOf = (run: (api: Api) => unknown): string => { try { run(shim) } catch (error) { return (error as Error).message } return 'did not fail' }
    expect(messageOf(calls[0]![1])).toBe('Expected values to be strictly equal:\n\n{} !== 1\n')
    expect(messageOf(calls[1]![1])).toBe('ifError got unwanted exception: {}')
    expect(messageOf(calls[2]![1])).toBe('Expected values to be partially and strictly deep-equal:\n+ actual - expected\n\n+ {}\n- {\n-   a: 1\n- }\n')
  })
})

describe('a message the caller gives', () => {
  const messages: ReadonlyArray<readonly [string, unknown]> = [
    ['a string', 'mine'], ['an empty string', ''], ['undefined', undefined], ['null', null], ['a number', 5], ['zero', 0], ['an object', { x: 1 }], ['an Error', new RangeError('own')], ['a multi-line string', 'first\nsecond']
  ]
  const samples: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['numbers', 1, 2], ['strings', 'hello world', 'hello there'], ['objects', { a: 1 }, { a: 2 }], ['arrays', [1, 2, 3], [1, 2, 4]], ['equal values', { a: 1 }, { a: 1 }], ['long strings', longText, longTextOther], ['lines', lines, linesOther]
  ]
  for (const operator of [...strictOperators, ...looseOperators, 'match', 'doesNotMatch'] as const) {
    it(`${operator}: the message replaces the generated one, or heads the diff`, () => {
      const cases: Array<readonly [string, (api: Api) => unknown]> = []
      for (const [messageLabel, message] of messages) {
        for (const [label, left, right] of samples) {
          if (operator === 'match' || operator === 'doesNotMatch') cases.push([`${operator} ${messageLabel}`, (api) => (api[operator] as (a: unknown, b: unknown, c: unknown) => void)(label === 'strings' ? 'abc' : 7, /b/, message)])
          else cases.push([`${operator} ${messageLabel} ${label}`, (api) => (api[operator] as (a: unknown, b: unknown, c: unknown) => void)(left, right, message)])
        }
      }
      expect(compare(cases)).toEqual([])
    })
  }
})

describe('fail', () => {
  const arguments_: ReadonlyArray<readonly unknown[]> = [
    [], [undefined], [null], ['m'], [new Error('e')], [1], [0], [''], [false], [{ a: 1 }],
    [1, 2], ['a', 'b'], [1, 2, 'm'], [1, 2, new TypeError('own')], [1, 2, undefined], [1, 2, 'm', 'op'], [1, 2, undefined, 'op'], [{ a: 1 }, { a: 2 }, undefined, 'strictEqual'],
    [1, 2, 'm', 'strictEqual'], [1, 2, undefined, 'deepStrictEqual'], [1, 2, 'm', 'op', function stop () {}], [1, 2, 'm', undefined], [undefined, undefined, undefined, 'x'], [undefined, undefined]
  ]
  it('answers each argument list as Node does', () => {
    const different = compare(arguments_.map((args) => [`fail(${nodeInspect(args)})`, (api: Api) => (api.fail as (...rest: unknown[]) => void)(...args)] as const))
    expect(different).toEqual([])
  })

  it('warns once, with Node\'s text and code, for more than one argument', () => {
    const emit = vi.mocked(process.emitWarning)
    emit.mockClear()
    for (const api of [node, shim]) {
      for (const args of [[1, 2], [1, 2, 'm'], ['a']]) { try { (api.fail as (...rest: unknown[]) => void)(...args) } catch { /* the failure is the point */ } }
    }
    const warnings = (emit.mock.calls as unknown[][]).filter((call) => call[1] === 'DeprecationWarning')
    expect(warnings.length).toBeLessThanOrEqual(2)
    for (const call of warnings) {
      expect(call).toEqual(['assert.fail() with more than one argument is deprecated. Please use assert.strictEqual() instead or only pass a message.', 'DeprecationWarning', 'DEP0094'])
    }
  })
})

describe('a comparison called with too few arguments', () => {
  it('says which are missing, as Node does', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (const operator of [...strictOperators, ...looseOperators]) {
      cases.push([`${operator}()`, (api) => (api[operator] as (...rest: unknown[]) => void)()])
      cases.push([`${operator}(1)`, (api) => (api[operator] as (...rest: unknown[]) => void)(1)])
    }
    expect(compare(cases)).toEqual([])
  })
})

describe('ok', () => {
  it('fails with the message the caller gave, as Node does', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (const value of [false, 0, '', null, undefined, NaN, 0n]) {
      for (const message of ['mine', '', 5, { x: 1 }, new RangeError('own')]) {
        cases.push([`ok(${nodeInspect(value)}, ${nodeInspect(message)})`, (api) => (api.ok as (...rest: unknown[]) => void)(value, message)])
        cases.push([`assert(${nodeInspect(value)}, ${nodeInspect(message)})`, (api) => (api as unknown as (...rest: unknown[]) => void)(value, message)])
        cases.push([`strict(${nodeInspect(value)}, ${nodeInspect(message)})`, (api) => (api.strict as unknown as (...rest: unknown[]) => void)(value, message)])
        cases.push([`Assert#ok(${nodeInspect(value)}, ${nodeInspect(message)})`, (api) => new (api.Assert as unknown as new () => { ok: (...rest: unknown[]) => void })().ok(value, message)])
      }
    }
    expect(compare(cases)).toEqual([])
  })

  it('names a call with no value, as Node does', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = [
      ['ok()', (api) => (api.ok as (...rest: unknown[]) => void)()],
      ['assert()', (api) => (api as unknown as (...rest: unknown[]) => void)()],
      ['strict()', (api) => (api.strict as unknown as (...rest: unknown[]) => void)()],
      ['strict.ok()', (api) => (api.strict.ok as (...rest: unknown[]) => void)()]
    ]
    expect(compare(cases)).toEqual([])
  })

  it('fails with the text Node uses when it cannot read the source of the call, which a page never can', () => {
    const loose = shim as unknown as ((...args: unknown[]) => void) & { ok: (...args: unknown[]) => void, strict: ((...args: unknown[]) => void) & { ok: (...args: unknown[]) => void }, Assert: new () => { ok: (...args: unknown[]) => void } }
    const calls: ReadonlyArray<readonly [unknown, () => void]> = [
      [false, () => loose.ok(false)], [false, () => loose(false)], [0, () => loose.strict.ok(0)], [0, () => loose.ok(0, undefined)],
      [null, () => loose.ok(null, null)], ['', () => new loose.Assert().ok('')], [undefined, () => loose.strict(undefined)]
    ]
    for (const [value, call] of calls) {
      const unreadable = new node.AssertionError({ actual: value, expected: true, operator: '==' })
      expect(call).toThrow(expect.objectContaining({ message: unreadable.message, actual: value, expected: true, operator: '==', generatedMessage: true, code: 'ERR_ASSERTION' }))
    }
    expect(new node.AssertionError({ actual: false, expected: true, operator: '==' }).message).toBe('false == true')
  })
})

describe('match and doesNotMatch', () => {
  const inputs: ReadonlyArray<readonly [string, unknown]> = [['a string that matches', 'abc'], ['a string that does not', 'xyz'], ['a number', 5], ['null', null], ['undefined', undefined], ['an object', { a: 1 }], ['a long string', longText], ['a multi-line string', 'one\ntwo'], ['a string with quotes', "it's"]]
  const patterns: ReadonlyArray<readonly [string, () => unknown]> = [['/b/', () => /b/], ['/^x/gi', () => /^x/gi], ['/a|b/y', () => /a|b/y], ['/5/', () => /5/], ['a string', () => 'b'], ['undefined', () => undefined], ['null', () => null], ['an object', () => ({})], ['a number', () => 5], ['an array', () => [/b/]]]
  for (const operator of ['match', 'doesNotMatch'] as const) {
    it(`${operator} answers each pair as Node does`, () => {
      const cases: Array<readonly [string, (api: Api) => unknown]> = []
      for (const [inputLabel, input] of inputs) {
        for (const [patternLabel, pattern] of patterns) cases.push([`${operator}(${inputLabel}, ${patternLabel})`, (api) => (api[operator] as (a: unknown, b: unknown) => void)(input, pattern())])
      }
      expect(compare(cases)).toEqual([])
    })
  }

  it('words a `regexp` that is no RegExp as Node does: an object with no prototype, a class instance, a RegExp-like object, a function, a symbol, a bigint', () => {
    class Pattern { exec (): null { return null } }
    const bad: ReadonlyArray<readonly [string, () => unknown]> = [
      ['an object with no prototype', () => Object.create(null)],
      ['an object with no prototype and a key', () => Object.assign(Object.create(null) as object, { a: 1 })],
      ['a class instance', () => new Pattern()],
      ['an object with an exec', () => ({ exec: () => null })],
      ['a function', () => function pattern () { return /b/ }],
      ['a symbol', () => Symbol('s')],
      ['a bigint', () => 10n],
      ['a Map', () => new Map([[1, 2]])]
    ]
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (const operator of ['match', 'doesNotMatch'] as const) {
      for (const [label, make] of bad) cases.push([`${operator}('a', ${label})`, (api) => (api[operator] as (a: unknown, b: unknown) => void)('a', make())])
    }
    expect(compare(cases)).toEqual([])
    expect(fingerprint(() => { shim.match('a', Object.create(null)) }, shimInspect).message).toBe('The "regexp" argument must be an instance of RegExp. Received [Object: null prototype] {}')
  })
})

describe('ifError', () => {
  function withStack (error: Error, stack: string): Error { error.stack = stack; return error }
  const thrown: ReadonlyArray<readonly [string, () => unknown]> = [
    ['null', () => null], ['undefined', () => undefined], ['a string', () => 's'], ['an empty string', () => ''], ['zero', () => 0], ['false', () => false], ['a symbol', () => Symbol('x')], ['a bigint', () => 5n],
    ['an Error', () => new Error('boom')], ['an Error with no message', () => new Error('')], ['a TypeError with no message', () => new TypeError()],
    ['an object', () => ({})], ['an object with a message', () => ({ message: 'x' })], ['an object with an empty message', () => ({ message: '' })], ['an object with a number message', () => ({ message: 5 })],
    ['an object with a constructor and no message', () => new (class Thing { message = '' })()], ['an array', () => [1, 2]], ['a function', () => function f () {}], ['a null-prototype object', () => Object.assign(Object.create(null) as object, { message: 'np' })],
    ['an Error with no frames', () => withStack(new Error('bare'), 'Error: bare')], ['an Error with a string stack', () => withStack(new Error('framed'), 'Error: framed\n    at one (a.js:1:1)\n    at two (b.js:2:2)')],
    ['an Error with a non-string stack', () => Object.assign(new Error('odd'), { stack: 5 })], ['an Error with a stack ending in an own frame', () => new Error('own frame')]
  ]
  it('passes null and undefined, and fails the rest as Node does', () => {
    const cases = thrown.map(([label, make]) => [`ifError(${label})`, (api: Api) => api.ifError(make())] as const)
    expect(compare(cases)).toEqual([])
  })

  it('puts the frames of the error that was handed in after the frames of the check', () => {
    const original = withStack(new Error('framed'), 'Error: framed\n    at one (a.js:1:1)\n    at two (b.js:2:2)')
    let caught: Error | undefined
    try { (shim.ifError as (value: unknown) => void)(original) } catch (error) { caught = error as Error }
    expect(caught?.stack?.endsWith('\n    at one (a.js:1:1)\n    at two (b.js:2:2)')).toBe(true)
    const heads = (caught?.stack ?? '').split('\n')
    expect(heads[0]).toBe('AssertionError [ERR_ASSERTION]: ifError got unwanted exception: framed')
  })
})

describe('the frames of a failure', () => {
  it('start at the caller of the assertion, not inside the module', () => {
    const loose = shim as unknown as Record<string, (...args: unknown[]) => void> & ((...args: unknown[]) => void)
    for (const run of [() => loose(false), () => loose.ok?.(0), () => loose.strict?.(0), () => (loose.strict as unknown as Record<string, (...args: unknown[]) => void>).equal?.(1, 2), () => new (loose.Assert as unknown as new () => Record<string, (...args: unknown[]) => void>)().ok?.(0), () => loose.doesNotMatch?.('a', /a/),() => loose.strictEqual?.(1, 2), () => loose.deepStrictEqual?.({}, { a: 1 }), () => loose.equal?.(1, 2), () => loose.fail?.('x'), () => loose.match?.('a', /b/), () => loose.ifError?.(new Error('e')), () => loose.notStrictEqual?.(1, 1)]) {
      let error: Error | undefined
      try { run() } catch (caught) { error = caught as Error }
      const firstFrame = (error?.stack ?? '').split('\n').find((line) => /^\s+at /.test(line)) ?? ''
      expect(firstFrame, String(error?.message)).not.toMatch(/polyfills\/assert|equality\.ts|assertion-error\.ts/)
      expect(firstFrame).toMatch(/assert-messages\.test\.ts/)
    }
  })
})

describe('the options of a diff', () => {
  const shapes: ReadonlyArray<readonly [string, unknown, unknown]> = [
    ['60 keys', wide, wideOther], ['120 numbers', bigArray, bigArrayOther], ['80 lines', lines, linesOther], ['same structure', { list: bigArray }, { list: [...bigArray] }],
    ['deep', deep, deepOther], ['map', new Map([[1, { a: 1 }]]), new Map([[1, { a: 2 }]])], ['set', new Set(['a', 'b']), new Set(['a', 'c'])], ['errors', errorA, errorB], ['Point', new Point(1, 2), new OtherPoint(1, 2)]
  ]
  for (const diff of ['simple', 'full'] as const) {
    for (const strict of [true, false]) {
      it(`new Assert({ diff: '${diff}', strict: ${String(strict)} }) fails as Node's does`, () => {
        const cases: Array<readonly [string, (api: Api) => unknown]> = []
        for (const [label, left, right] of shapes) {
          for (const operator of [...strictOperators, ...looseOperators]) {
            cases.push([`${operator}: ${label}`, (api) => (new api.Assert({ diff, strict } as ConstructorParameters<Api['Assert']>[0]) as unknown as Record<string, (a: unknown, b: unknown) => void>)[operator]?.(left, right)])
          }
          cases.push([`ifError ${label}`, (api) => new api.Assert({ diff, strict } as ConstructorParameters<Api['Assert']>[0]).ifError(left)])
          cases.push([`fail ${label}`, (api) => (new api.Assert({ diff } as ConstructorParameters<Api['Assert']>[0]).fail as (...rest: unknown[]) => void)(left, right, undefined, 'strictEqual')])
        }
        expect(compare(cases)).toEqual([])
      })
    }
  }

  it('a method taken off an instance uses the defaults, as Node\'s does', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (const [label, left, right] of shapes) {
      cases.push([`deepStrictEqual ${label}`, (api) => { const { deepStrictEqual }: { deepStrictEqual: (a: unknown, b: unknown) => void } = new api.Assert({ diff: 'full' } as ConstructorParameters<Api['Assert']>[0]); deepStrictEqual(left, right) }])
      cases.push([`strictEqual ${label}`, (api) => { const { strictEqual }: { strictEqual: (a: unknown, b: unknown) => void } = new api.Assert({ diff: 'full' } as ConstructorParameters<Api['Assert']>[0]); strictEqual(left, right) }])
    }
    expect(compare(cases)).toEqual([])
  })

  it('skipPrototype leaves prototypes out of deepStrictEqual and notDeepStrictEqual', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    const pairs: ReadonlyArray<readonly [string, unknown, unknown]> = [['Point and OtherPoint', new Point(1, 2), new OtherPoint(1, 2)], ['Point and a plain object', new Point(1, 2), { x: 1, y: 2 }], ['null prototype', nullProto, { a: 1 }], ['an array and an object', [1], { 0: 1 }], ['different', new Point(1, 2), new OtherPoint(1, 3)]]
    for (const [label, left, right] of pairs) {
      for (const skipPrototype of [true, false]) {
        cases.push([`deepStrictEqual ${label} ${String(skipPrototype)}`, (api) => new api.Assert({ skipPrototype } as ConstructorParameters<Api['Assert']>[0]).deepStrictEqual(left, right)])
        cases.push([`notDeepStrictEqual ${label} ${String(skipPrototype)}`, (api) => new api.Assert({ skipPrototype } as ConstructorParameters<Api['Assert']>[0]).notDeepStrictEqual(left, right)])
        cases.push([`deepEqual ${label} ${String(skipPrototype)}`, (api) => new api.Assert({ skipPrototype, strict: false } as ConstructorParameters<Api['Assert']>[0]).deepEqual(left, right)])
      }
    }
    expect(compare(cases)).toEqual([])
  })
})

describe('AssertionError built by hand', () => {
  const options: ReadonlyArray<readonly [string, object]> = [
    ['no operator', { actual: 1, expected: 2 }], ['a message only', { message: 'm' }], ['an unknown operator', { actual: 1, expected: 2, operator: 'foo' }],
    ['a number message', { message: 5, actual: 1, expected: 2 }], ['a zero message', { message: 0 }], ['an empty message', { message: '', actual: 1, expected: 2, operator: 'strictEqual' }],
    ['strictEqual with a message', { actual: 1, expected: 2, operator: 'strictEqual', message: 'head' }], ['deepStrictEqual with a message', { actual: { a: 1 }, expected: { a: 2 }, operator: 'deepStrictEqual', message: 'head' }],
    ['partialDeepStrictEqual', { actual: { a: 1, b: 2 }, expected: { a: 2 }, operator: 'partialDeepStrictEqual' }], ['partialDeepStrictEqual with a message', { actual: { a: 1 }, expected: { a: 2 }, operator: 'partialDeepStrictEqual', message: 'head' }],
    ['notDeepStrictEqual of 60 lines', { actual: wide, expected: wide, operator: 'notDeepStrictEqual' }], ['notDeepStrictEqual of 60 lines, full', { actual: wide, expected: wide, operator: 'notDeepStrictEqual', diff: 'full' }],
    ['notStrictEqual of an object', { actual: { a: 1 }, expected: { a: 1 }, operator: 'notStrictEqual' }], ['notStrictEqual of a function', { actual: function f () {}, expected: 1, operator: 'notStrictEqual' }],
    ['notDeepEqual of long values', { actual: wide, expected: wide, operator: 'notDeepEqual' }], ['notDeepEqual of long values, full', { actual: wide, expected: wide, operator: 'notDeepEqual', diff: 'full' }],
    ['deepEqual of long values', { actual: wide, expected: wideOther, operator: 'deepEqual' }], ['deepEqual of long values, full', { actual: wide, expected: wideOther, operator: 'deepEqual', diff: 'full' }],
    ['a long string and operator ==', { actual: longText, expected: longTextOther, operator: '==' }], ['a long string and operator ==, full', { actual: longText, expected: longTextOther, operator: '==', diff: 'full' }],
    ['two errors with a cause', { actual: errorA, expected: errorB, operator: 'deepStrictEqual' }], ['two errors, no operator', { actual: errorA, expected: errorB }],
    ['an invalid diff', { actual: 1, expected: 2, operator: 'strictEqual', diff: 'other' }], ['stackStartFunction', { actual: 1, expected: 2, stackStartFunction: function f () {} }],
    ['details', { details: [{ message: 'a', actual: 1, expected: 2, operator: 'x', stack: 's' }, { message: 'b', actual: 3, expected: 4, operator: 'y', stack: 't' }] }], ['details with a message', { message: 'm', details: [{ message: 'a' }] }]
  ]
  it('builds each message and field as Node does', () => {
    const cases = options.map(([label, given]) => [label, (api: Api) => { throw new api.AssertionError(given as ConstructorParameters<Api['AssertionError']>[0]) }] as const)
    expect(compare(cases)).toEqual([])
  })

  it('refuses what is no options object, as Node does', () => {
    const cases = [undefined, null, 1, 'x', [], () => {}, true].map((given) => [`new AssertionError(${nodeInspect(given)})`, (api: Api) => new api.AssertionError(given as never)] as const)
    expect(compare(cases)).toEqual([])
  })

  it('cannot be called without new, and is an Error', () => {
    expect(() => (shim.AssertionError as unknown as (options: object) => void)({})).toThrow(TypeError)
    const error = new shim.AssertionError({ message: 'm' })
    expect(error).toBeInstanceOf(Error)
    expect(error).toBeInstanceOf(shim.AssertionError)
    expect(Object.prototype.toString.call(error)).toBe('[object Error]')
    expect(shim.AssertionError.name).toBe('AssertionError')
    expect(shim.AssertionError.length).toBe(node.AssertionError.length)
    expect(Reflect.ownKeys(shim.AssertionError.prototype).map(String)).toEqual(Reflect.ownKeys(node.AssertionError.prototype).map(String))
  })

  it('prints long strings short, and puts back what it cut', () => {
    const cases: Array<readonly [string, (api: Api) => unknown]> = []
    for (const [label, actual, expected] of [['a long string', longText, longTextOther], ['many lines', lines, linesOther], ['short', 'a', 'b'], ['numbers', 1, 2]] as const) {
      cases.push([label, (api) => { throw new api.AssertionError({ actual, expected, operator: 'strictEqual' }) }])
    }
    expect(compare(cases)).toEqual([])
    const error = new shim.AssertionError({ actual: longText, expected: lines, operator: 'strictEqual' })
    shimInspect(error)
    expect(error.actual).toBe(longText)
    expect(error.expected).toBe(lines)
  })

  it('keeps the stack limit it found, and still has a stack', () => {
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 7
    try {
      const error = new shim.AssertionError({ actual: 1, expected: 2, operator: 'strictEqual' })
      expect(Error.stackTraceLimit).toBe(7)
      expect(error.stack).toMatch(/\n {4}at /)
    } finally { Error.stackTraceLimit = limit }
  })
})
