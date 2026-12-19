// `partialDeepStrictEqual` of polyfills/assert/partial.ts against the local Node's, pair by pair: whether it throws, and the
// class, `code`, `name`, `message`, `generatedMessage`, `operator`, `actual`, `expected` and `diff` of what it throws, in both
// diff modes, with and without a message, over passing and failing pairs of every kind of value. Whether a pair is contained
// is `deep-equal.ts`'s and tested with it (`comparisons-node.test.ts`); here is what the function does with the answer.
//
// The error is an AssertionError whose message is a diff: its layout is `assert/assertion-error.ts`'s, so the AssertionError
// is Node's own class unless `ORIVON_ASSERT_B_SHIM_ERROR=1` asks for the shim's: the pair as built.

import * as nodeAssert from 'node:assert'
import { describe, expect, it, vi } from 'vitest'
import { kOptions } from '../assert/options.js'
import { partialDeepStrictEqual } from '../assert/partial.js'

vi.mock('../assert/assertion-error.js', async (importOriginal) => {
  if (process.env.ORIVON_ASSERT_B_SHIM_ERROR === '1') return await importOriginal()
  return { AssertionError: (await import('node:assert')).AssertionError }
})

type Diff = 'simple' | 'full'
const { Assert } = nodeAssert as unknown as { Assert: new (options: { diff?: Diff }) => { partialDeepStrictEqual: (...args: unknown[]) => void } }

interface Outcome { threw: boolean, ctor?: string, code?: unknown, name?: unknown, message?: unknown, generatedMessage?: unknown, operator?: unknown, diff?: unknown, actualIsGiven?: boolean, expectedIsGiven?: boolean, primitive?: unknown }

function outcomeOf (call: () => void, actual: unknown, expected: unknown): Outcome {
  try { call() } catch (caught) {
    if (!(caught instanceof Error)) return { threw: true, primitive: caught }
    const fields = caught as Error & { code?: unknown, generatedMessage?: unknown, operator?: unknown, diff?: unknown, actual?: unknown, expected?: unknown }
    return {
      threw: true,
      ctor: fields.constructor.name,
      code: fields.code,
      name: fields.name,
      message: fields.message,
      generatedMessage: fields.generatedMessage,
      operator: fields.operator,
      diff: fields.diff,
      actualIsGiven: Object.is(fields.actual, actual),
      expectedIsGiven: Object.is(fields.expected, expected)
    }
  }
  return { threw: false }
}

/** The same call on the shim, as a method of an instance with `diff` (`undefined`: the function taken off any instance), and on Node's. */
function shimCall (diff: Diff | undefined, args: unknown[]): () => void {
  const receiver = diff === undefined ? undefined : { [kOptions]: { diff } }
  return () => { Reflect.apply(partialDeepStrictEqual, receiver, args) }
}

function nodeCall (diff: Diff | undefined, args: unknown[]): () => void {
  if (diff === undefined) return () => { Reflect.apply(nodeAssert.partialDeepStrictEqual as (...args: unknown[]) => void, undefined, args) }
  const instance = new Assert({ diff })
  return () => { Reflect.apply(instance.partialDeepStrictEqual, instance, args) }
}

const big = (changed: number): Record<string, number> => Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`key${index}`, index === changed ? -1 : index]))
const longArray = (changed: number): number[] => Array.from({ length: 120 }, (_, index) => index === changed ? -1 : index)
class Point { constructor (public x: number, public y: number) {} }
const nested = { a: { b: { c: [1, 2, { d: new Map([[1, new Set([1, 2])]]) }] } }, e: 'text' }

const pairs: Array<[string, unknown, unknown]> = [
  ['object contained', { a: 1, b: 2 }, { a: 1 }],
  ['object missing a key', { a: 1 }, { a: 1, b: 2 }],
  ['object with another value', { a: 1, b: 2 }, { a: 2 }],
  ['empty expected object', { a: 1 }, {}],
  ['array contained as a subsequence', [1, 2, 3], [1, 3]],
  ['array out of order', [1, 2, 3], [3, 1]],
  ['array longer than actual', [1], [1, 2]],
  ['nested contained', { a: { b: 1, c: 2 }, d: [1, 2] }, { a: { b: 1 }, d: [2] }],
  ['nested missing', { a: { b: 1, c: 2 } }, { a: { b: 2 } }],
  ['deep structure contained', nested, { a: { b: { c: [2, { d: new Map([[1, new Set([2])]]) }] } } }],
  ['deep structure not contained', nested, { a: { b: { c: [2, { d: new Map([[1, new Set([3])]]) }] } } }],
  ['map contained', new Map([[1, 'a'], [2, 'b']]), new Map([[1, 'a']])],
  ['map with another value', new Map([[1, 'a']]), new Map([[1, 'b']])],
  ['map with a missing key', new Map([[1, 'a']]), new Map([[2, 'a']])],
  ['set contained', new Set([1, 2, 3]), new Set([2])],
  ['set not contained', new Set([1, 2, 3]), new Set([4])],
  ['set of objects', new Set([{ a: 1 }, { b: 2 }]), new Set([{ a: 1 }])],
  ['strings equal', 'abc', 'abc'],
  ['strings differ', 'abc', 'abd'],
  ['multiline strings differ', 'a\nb\nc\nd\ne\nf\ng\nh', 'a\nb\nc\nX\ne\nf\ng\nh'],
  ['numbers differ', 1, 2],
  ['NaN and NaN', NaN, NaN],
  ['zero and minus zero', 0, -0],
  ['null and undefined', null, undefined],
  ['different classes', new Point(1, 2), { x: 1, y: 2 }],
  ['same class contained', new Point(1, 2), Object.assign(new Point(1, 0), { y: 2 })],
  ['dates', new Date(0), new Date(1)],
  ['regexps', /a/g, /a/i],
  ['typed arrays', new Uint8Array([1, 2, 3]), new Uint8Array([2])],
  ['a big object with one value changed', big(-1), big(30)],
  ['a long array with one value changed', longArray(-1), longArray(80)],
  ['a big object, contained', big(-1), { key3: 3, key40: 40 }],
  ['errors', new Error('abc'), new Error('abd')],
  ['symbols as keys', { [Symbol.for('s')]: 1, a: 1 }, { [Symbol.for('s')]: 2 }],
  ['a function', () => 1, () => 1],
  ['a bigint', 1n, 1n]
]

const messageCases: Array<[string, unknown[]]> = [
  ['no message', []],
  ['an undefined message', [undefined]],
  ['a string message', ['custom message']],
  ['an Error message', [new RangeError('mine')]],
  ['an empty message', ['']],
  ['a non-string message', [5]]
]

describe('partialDeepStrictEqual against Node', () => {
  for (const diff of [undefined, 'simple', 'full'] as const) {
    it(`answers every pair as Node does, taken from ${diff === undefined ? 'no instance' : `an instance with diff ${diff}`}`, () => {
      const failures: string[] = []
      for (const [label, actual, expected] of pairs) {
        for (const [messageLabel, extra] of messageCases) {
          const args = [actual, expected, ...extra]
          const shim = outcomeOf(shimCall(diff, args), actual, expected)
          const real = outcomeOf(nodeCall(diff, args), actual, expected)
          try { expect(shim).toEqual(real) } catch { failures.push(`${label} / ${messageLabel}\n  shim: ${JSON.stringify(shim)}\n  node: ${JSON.stringify(real)}`) }
        }
      }
      expect(failures.join('\n')).toBe('')
    })
  }

  it('throws the very Error given as the message, and an AssertionError of operator partialDeepStrictEqual otherwise', () => {
    const own = new RangeError('mine')
    let caught: unknown
    try { partialDeepStrictEqual(1, 2, own) } catch (error) { caught = error }
    expect(caught).toBe(own)
    expect(outcomeOf(() => { partialDeepStrictEqual({ a: 1 }, { a: 2 }) }, undefined, undefined)).toMatchObject({ code: 'ERR_ASSERTION', operator: 'partialDeepStrictEqual', generatedMessage: true })
  })

  it('needs both values, as Node does', () => {
    const failures: string[] = []
    for (const args of [[], [1], [undefined], [1, 2], [undefined, undefined]] as unknown[][]) {
      const shim = outcomeOf(shimCall(undefined, args), undefined, undefined)
      const real = outcomeOf(nodeCall(undefined, args), undefined, undefined)
      try { expect(shim).toEqual(real) } catch { failures.push(`${args.length} arguments\n  shim: ${JSON.stringify(shim)}\n  node: ${JSON.stringify(real)}`) }
    }
    expect(failures.join('\n')).toBe('')
    expect(outcomeOf(() => { partialDeepStrictEqual() }, undefined, undefined)).toMatchObject({ ctor: 'TypeError', code: 'ERR_MISSING_ARGS', message: 'The "actual" and "expected" arguments must be specified' })
  })

  it('is a function of three parameters named as Node names it, and prints no warning', () => {
    expect([partialDeepStrictEqual.name, partialDeepStrictEqual.length]).toEqual([nodeAssert.partialDeepStrictEqual.name, nodeAssert.partialDeepStrictEqual.length])
    const warnings: unknown[] = []
    const onWarning = (warning: unknown): void => { warnings.push(warning) }
    process.on('warning', onWarning)
    partialDeepStrictEqual({ a: 1 }, { a: 1 })
    expect(() => { partialDeepStrictEqual({ a: 1 }, { a: 2 }) }).toThrow()
    return new Promise<void>((resolve) => {
      setImmediate(() => {
        process.off('warning', onWarning)
        expect(warnings).toEqual([])
        resolve()
      })
    })
  })
})
