// Which callees a call through a pointer of another type is given a branch for.

import { describe, expect, it } from 'vitest'
import { candidates, type Choice } from '../casts-choice.js'
import type { FunctionType, ValueKind } from '../module-info.js'

const type = (parameters: ValueKind[], results: ValueKind[] = []): FunctionType => ({ parameters, results })

describe('the candidates of a call', () => {
  it('keep a function of no parameters among very many types that begin like the call', () => {
    const kinds: ValueKind[] = ['i32', 'i64', 'f32', 'f64']
    const results: ValueKind[][] = [[], ...kinds.map((kind) => [kind])]
    const longer = results.flatMap((result) => [type(['i32'], result), ...kinds.map((a) => type(['i32', 'i32', a], result))])
    const known: Choice[] = [type(['i32', 'i32']), type([]), ...longer].map((each, number) => ({ type: each, number }) as Choice)
    expect(candidates(known, known[0] as Choice).map((choice) => choice.number)).toContain(1)
  })
})

describe('a stand-in that returns a number', () => {
  it('keeps do_nothing, a function of no parameters, among very many types of two parameters and more', () => {
    const kinds: ValueKind[] = ['i32', 'i64', 'f32', 'f64']
    const many = kinds.flatMap((a) => kinds.flatMap((b) => [type(['i32', 'i32', a, b]), type(['i32', a, b]), type(['i32', a, b], ['i32'])]))
    const known: Choice[] = [type(['i32', 'i32']), type([], ['i32']), ...many].map((each, number) => ({ type: each, number }) as Choice)
    expect(candidates(known, known[0] as Choice).map((choice) => choice.number)).toContain(1)
  })
})

const shaped = (number: number, parameters: FunctionType['parameters'], results: FunctionType['results'] = ['i32']): Choice =>
  ({ number, type: { parameters, results } } as unknown as Choice)

describe('a callback that needs a number converted', () => {
  it('keeps a callback with more parameters of another kind, however many nearer types a module has', () => {
    const wanted = shaped(0, ['i32', 'i32', 'i32'])
    const nearer = Array.from({ length: 40 }, (_, at) => shaped(at + 1, Array.from({ length: 4 + at }, () => 'i32' as const)))
    const handler = shaped(99, ['i32', 'i32', 'f64', 'f64'])
    expect(candidates([wanted, ...nearer, handler], wanted)).toContain(handler)
  })

  it('is kept at a call that returns nothing, however many nearer types a module has', () => {
    const at = (number: number, parameters: FunctionType['parameters'], results: FunctionType['results'] = []): Choice =>
      ({ number, type: { parameters, results } }) as unknown as Choice
    const wanted = at(0, ['i32', 'i32'])
    const nearer = Array.from({ length: 40 }, (_, n) => at(n + 2, ['i32', 'i32', ...Array.from({ length: 1 + (n % 3) }, () => 'i32' as const)], n % 2 === 0 ? [] : ['i32']))
    const standIn = at(1, [], ['i32'])
    expect(candidates([wanted, ...nearer, standIn], wanted)).toContain(standIn)
  })
})

describe('a callee that takes the first arguments alone', () => {
  it('is kept at a longer call, however many nearer types a module has', () => {
    const at = (number: number, parameters: FunctionType['parameters'], results: FunctionType['results'] = ['i32']): Choice =>
      ({ number, type: { parameters, results } }) as unknown as Choice
    const wanted = at(0, ['i32', 'i32', 'i32', 'i32', 'i32'])
    const nearer = Array.from({ length: 40 }, (_, n) => at(n + 2, Array.from({ length: 6 + n }, () => 'i32' as const)))
    const swapped = at(1, ['i32'])
    expect(candidates([wanted, ...nearer, swapped], wanted)).toContain(swapped)
  })
})

const choice = (parameters: ValueKind[], results: ValueKind[], number: number): Choice => ({ type: { parameters, results }, number }) as unknown as Choice

describe('what a call through a pointer may mean', () => {
  it('keeps a callee that takes fewer arguments, however many types take more of them', () => {
    // A large program has dozens of types one argument longer than the call: `static void do_nothing (void)` given as a
    // virtual function of two arguments must still be among what is tried.
    const kinds: ValueKind[] = ['i32', 'i64', 'f32', 'f64']
    const known = [choice([], [], 0)]
    for (const extra of kinds) for (const results of [[], ...kinds.map((kind) => [kind])]) known.push(choice(['i32', 'i32', extra], results, known.length))
    for (const results of [[], ...kinds.map((kind) => [kind])]) known.push(choice(['i32'], results, known.length))
    for (const extra of kinds) for (const results of [[], ...kinds.map((kind) => [kind])]) known.push(choice(['i32', 'i32', 'i32', extra], results, known.length))
    const wanted = choice(['i32', 'i32'], [], known.length)
    expect(candidates(known, wanted).map((other) => other.number)).toContain(0)
  })
})
