// `querystring` held to Node's own module on generated input: the same value or the same error for `parse`, `stringify`,
// `escape` and `unescape`, with every option, a replaced `escape` or `unescape`, and the function's name and length.

import nodeQuerystringModule from 'node:querystring'
import { describe, expect, it } from 'vitest'
import querystring from '../querystring.js'

type Query = typeof querystring
const node = nodeQuerystringModule as unknown as Query

/** What a call gives: its value, or the name, code and message of what it threw. */
function outcome (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { error: { name, code, message } }
  }
}

/** A parse result as something `toEqual` tells apart: whether it has a prototype, and its keys in order with their values. */
function shape (result: object): unknown {
  return { prototype: Object.getPrototypeOf(result) === null ? 'null' : 'other', entries: Object.entries(result) }
}

/** A small deterministic generator (mulberry32), so a failure names the same input every run. */
function random (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)] as T

const PARTS = [
  'a', 'b', 'key', 'x', '&', '&', '&', '=', '=', '=', ';', ':', '&&', '==', '=>', '+', '+', '%20', '%2B', '%zz', '%4', '%', '%%', '%41', '%e2%82%ac', '%E2%82', '%C3', '%ff',
  '%00', '%EF%BB%BF', '%EF%BB', '%f0%9f%98', '%c0%80', '%ed%a0%80', '', ' ', 'é', '€', 'Ā', '😀', '\ud800', '\udc00', '#', '?', '/', 'é%zz', '€%zz'
]
const SEPARATORS = [undefined, '&', ';', '&&', '=>', ':', '', '+', '%', 'ab', 1, null] as const
const EQUALS = [undefined, '=', ':', '==', '=>', '', '&', 'ab', 1, null] as const
const MAX_KEYS = [undefined, 1000, 0, -1, 1, 2, 3, Infinity, '2', null, NaN] as const

describe('querystring held to Node\'s', () => {
  it('unescape gives what Node gives for a wide character beside a malformed escape, the gap the row used to hide', () => {
    for (const text of ['€%zz', 'a€%zz', '%e2%82%ac%zz', 'Ā%', '😀%zz', '%zz€', '+€%']) {
      expect(outcome(() => querystring.unescape(text)), text).toEqual(outcome(() => node.unescape(text)))
      expect(outcome(() => querystring.unescape(text, true)), text).toEqual(outcome(() => node.unescape(text, true)))
    }
    expect(querystring.unescape('€%zz')).toBe('€%zz'.replace('€', '�'))
  })

  it('parse hands a custom decodeURIComponent what Node hands it: an encoded space, a key and a value apart', () => {
    const decoded: string[][] = []
    const nodeDecoded: string[][] = []
    const decoder = (log: string[][]) => (text: string): string => { log.push([text]); return text.toUpperCase() }
    const ours = querystring.parse('a=b+c&d+e=f%20g&h', undefined, undefined, { decodeURIComponent: decoder(decoded) })
    const theirs = node.parse('a=b+c&d+e=f%20g&h', undefined, undefined, { decodeURIComponent: decoder(nodeDecoded) })
    expect(shape(ours)).toEqual(shape(theirs))
    expect(decoded).toEqual(nodeDecoded)
    expect(decoded.flat()).toContain('b%20c')
  })

  it('parse of a component with a valid escape, a wide character and a malformed escape decodes as Node does', () => {
    for (const input of ['a=%41€%zz', '%41€%zz=1', 'k=%e2%82%ac€%', 'a=€%zz&b=%41']) {
      expect(shape(querystring.parse(input)), input).toEqual(shape(node.parse(input)))
    }
  })

  it('parse matches Node on generated input, with every separator, assignment and maxKeys', () => {
    const next = random(0x51a7)
    for (let round = 0; round < 6000; round++) {
      let input = ''
      for (let n = Math.floor(next() * 14); n >= 0; n--) input += pick(next, PARTS)
      const sep = pick(next, SEPARATORS)
      const eq = pick(next, EQUALS)
      const maxKeys = pick(next, MAX_KEYS)
      const options = next() < 0.3 ? undefined : { maxKeys: maxKeys as number }
      const ours = outcome(() => shape(querystring.parse(input, sep as string, eq as string, options)))
      const theirs = outcome(() => shape(node.parse(input, sep as string, eq as string, options)))
      expect(ours, JSON.stringify({ input, sep, eq, options })).toEqual(theirs)
    }
  })

  it('parse with a custom decodeURIComponent matches Node on generated input, including a decoder that throws', () => {
    const next = random(0xdec0de)
    for (let round = 0; round < 3000; round++) {
      let input = ''
      for (let n = Math.floor(next() * 12); n >= 0; n--) input += pick(next, PARTS)
      const sep = pick(next, SEPARATORS)
      const eq = pick(next, EQUALS)
      const throws = next() < 0.4
      const calls: string[] = []
      const nodeCalls: string[] = []
      const make = (log: string[]) => (text: string): string => {
        log.push(text)
        if (throws && text.includes('%')) throw new URIError('URI malformed')
        return `<${text}>`
      }
      const ours = outcome(() => shape(querystring.parse(input, sep as string, eq as string, { decodeURIComponent: make(calls) })))
      const theirs = outcome(() => shape(node.parse(input, sep as string, eq as string, { decodeURIComponent: make(nodeCalls) })))
      const where = JSON.stringify({ input, sep, eq, throws })
      expect(ours, where).toEqual(theirs)
      expect(calls, where).toEqual(nodeCalls)
    }
  })

  it('unescape and unescapeBuffer match Node on generated text, with and without decodeSpaces', () => {
    const next = random(0x0ff5e7)
    for (let round = 0; round < 4000; round++) {
      let input = ''
      for (let n = Math.floor(next() * 10); n >= 0; n--) input += pick(next, PARTS)
      const decodeSpaces = pick(next, [undefined, false, true, 1, 0, 'x'] as const)
      expect(outcome(() => querystring.unescape(input, decodeSpaces as boolean)), JSON.stringify(input)).toEqual(outcome(() => node.unescape(input, decodeSpaces as boolean)))
      expect(outcome(() => [...querystring.unescapeBuffer(input, decodeSpaces as boolean)]), JSON.stringify(input)).toEqual(outcome(() => [...node.unescapeBuffer(input, decodeSpaces as boolean)]))
    }
  })

  it('escape matches Node for strings, other values and the surrogates encodeURIComponent refuses', () => {
    const next = random(0xe5c4be)
    const values: unknown[] = [
      '', 'abc', 'a b', "!'()*-._~", 'é', '€', '😀', '\ud83d', '\ud83dx', '\ude00', '\ude00x', 'a\ud83d', '\ud83d\ud83d', 1, -0, 1e21, NaN, null, undefined, true, 12n,
      {}, [], [1, 2], { toString: () => 'obj' }, Object.create(null), Symbol('s'), () => 1
    ]
    for (let round = 0; round < 1500; round++) {
      let text = ''
      for (let n = Math.floor(next() * 8); n >= 0; n--) text += pick(next, PARTS)
      values.push(text)
    }
    for (const value of values) {
      expect(outcome(() => querystring.escape(value as string)), typeof value === 'object' || typeof value === 'symbol' || typeof value === 'function' ? typeof value : String(value)).toEqual(outcome(() => node.escape(value as string)))
    }
  })

  const PRIMITIVES = ['', 'a', 'a b', '€', '😀', '\ud800', 0, 1.5, -2, 1e21, 1e-7, NaN, Infinity, -Infinity, true, false, null, undefined, 5n, Symbol.for('s'), {}, [], () => 1] as const

  it('stringify matches Node on generated objects: arrays, empty arrays, numbers, bigints, symbols, separators and a custom encoder', () => {
    const next = random(0x57121f)
    for (let round = 0; round < 3000; round++) {
      const object: Record<string, unknown> = {}
      for (let n = Math.floor(next() * 6); n >= 0; n--) {
        const key = pick(next, ['a', 'b c', '€', 'k&=', '', '1', 'x', '😀', 'z'] as const)
        object[key] = next() < 0.3 ? Array.from({ length: Math.floor(next() * 4) }, () => pick(next, PRIMITIVES)) : pick(next, PRIMITIVES)
      }
      const sep = pick(next, [undefined, '&', ';', '', '&&', 1, null] as const)
      const eq = pick(next, [undefined, '=', ':', '', '=>', 1, null] as const)
      const encoder = pick(next, [undefined, (text: string) => `[${text}]`, (text: string) => text.toUpperCase(), 'not a function', null] as const)
      const options = encoder === undefined ? undefined : { encodeURIComponent: encoder as (text: string) => string }
      const where = `${round} ${JSON.stringify(Object.keys(object))} ${String(sep)} ${String(eq)} ${String(encoder)}`
      expect(outcome(() => querystring.stringify(object, sep as string, eq as string, options)), where).toEqual(outcome(() => node.stringify(object, sep as string, eq as string, options)))
    }
  })

  it('stringify of what is no object is the empty string, as Node answers', () => {
    for (const value of [undefined, null, 'a=1', 1, true, Symbol('s'), () => 1]) {
      expect(outcome(() => querystring.stringify(value)), String(typeof value)).toEqual(outcome(() => node.stringify(value as never)))
    }
  })

  it('stringify reads only the object\'s own enumerable string keys, in their order, as Node does', () => {
    const object = Object.create({ inherited: 'x' }) as Record<string | symbol, unknown>
    object.b = '2'
    object[2] = 'two'
    object.a = '1'
    object[1] = 'one'
    object[Symbol('s')] = 'symbol'
    Object.defineProperty(object, 'hidden', { value: 'h', enumerable: false })
    expect(querystring.stringify(object)).toBe(node.stringify(object as never))
  })

  it('replacing escape or unescape on the module changes stringify and parse, as it does in Node', () => {
    const replaced = <K extends 'escape' | 'unescape'>(module: Query, name: K, replacement: Query[K], run: () => unknown): unknown => {
      const original = module[name]
      ;(module as Record<string, unknown>)[name] = replacement
      try {
        return outcome(run)
      } finally {
        ;(module as Record<string, unknown>)[name] = original
      }
    }
    const escaper = (text: unknown): string => `<${String(text)}>`
    const unescaper = (text: string): string => `{${text}}`
    const stringifyOf = (module: Query) => () => module.stringify({ a: 'b c', d: ['e', 1] })
    expect(replaced(querystring, 'escape', escaper, stringifyOf(querystring))).toEqual(replaced(node, 'escape', escaper, stringifyOf(node)))
    expect(replaced(querystring, 'escape', escaper, stringifyOf(querystring))).toEqual({ value: '<a>=<b c>&<d>=<e>&<d>=<1>' })
    const parseOf = (module: Query) => () => shape(module.parse('a=b%20c&d=e'))
    expect(replaced(querystring, 'unescape', unescaper, parseOf(querystring))).toEqual(replaced(node, 'unescape', unescaper, parseOf(node)))
    // The module is back to its own functions afterwards.
    expect(querystring.stringify({ a: 'b c' })).toBe('a=b%20c')
  })

  it('the functions have Node\'s names and lengths, and decode and encode are parse and stringify', () => {
    for (const name of ['escape', 'unescape', 'unescapeBuffer', 'parse', 'stringify', 'decode', 'encode'] as const) {
      expect({ name: querystring[name].name, length: querystring[name].length }, name).toEqual({ name: node[name].name, length: node[name].length })
    }
    expect(querystring.decode).toBe(querystring.parse)
    expect(querystring.encode).toBe(querystring.stringify)
    expect(Object.keys(querystring).sort()).toEqual(Object.keys(node).sort())
  })
})
