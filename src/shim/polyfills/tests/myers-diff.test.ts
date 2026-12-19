// myers-diff.ts against Node 24's own `internal/assert/myers_diff`, which a child `node --expose-internals` loads:
// the same inputs go to both, and the diff and the two printed forms must be equal. The cases are written by hand for
// the layouts that matter (a run of unchanged lines collapsed, one line of it not collapsed, a trailing comma) and
// drawn from a seeded generator for the rest.

import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { myersDiff, printMyersDiff, printSimpleMyersDiff, type DiffEntry } from '../myers-diff.js'

type Input = string | string[]
interface Case { actual: Input, expected: Input, comma: boolean }
interface Answer { diff: DiffEntry[], simple: string, printed: Array<{ operator: string | null, message: string, skipped: boolean }> }

const OPERATORS = [null, 'deepStrictEqual', 'partialDeepStrictEqual'] as const

/** What the module under test answers for a case, laid out as the child below lays out Node's. */
function ours ({ actual, expected, comma }: Case): Answer {
  const diff = myersDiff(actual, expected, comma)
  return {
    diff,
    simple: printSimpleMyersDiff(diff),
    printed: OPERATORS.map((operator) => ({ operator, ...printMyersDiff(diff, operator ?? undefined) }))
  }
}

const CHILD = `
const { myersDiff, printMyersDiff, printSimpleMyersDiff } = require('internal/assert/myers_diff')
const cases = JSON.parse(require('fs').readFileSync(0, 'utf8'))
const operators = [null, 'deepStrictEqual', 'partialDeepStrictEqual']
const answers = cases.map(({ actual, expected, comma }) => {
  const diff = myersDiff(actual, expected, comma)
  return {
    diff,
    simple: printSimpleMyersDiff(diff),
    printed: operators.map((operator) => ({ operator, ...printMyersDiff(diff, operator ?? undefined) }))
  }
})
process.stdout.write(JSON.stringify(answers))
`

/** Node's answers for the same cases, from a child process: the module is internal, so only its own binary can run it. */
function nodes (cases: Case[]): Answer[] {
  const env = { ...process.env }
  delete env['FORCE_COLOR']
  const out = execFileSync(process.execPath, ['--expose-internals', '--no-warnings', '-e', CHILD], {
    input: JSON.stringify(cases), env, maxBuffer: 1 << 28, encoding: 'utf8'
  })
  return JSON.parse(out) as Answer[]
}

function lines (count: number, label = 'line'): string[] {
  return Array.from({ length: count }, (_, i) => `${label} ${i}`)
}

/** A small seeded generator (mulberry32), so a failing case is the same on every run. */
function seeded (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function generated (): Case[] {
  const random = seeded(24111)
  const alphabet = ['a', 'b', 'c', 'a,', 'b,', '', '{', '}', '  x: 1,', '  x: 1']
  const pick = (n: number): string[] => Array.from({ length: n }, () => alphabet[Math.floor(random() * alphabet.length)]!)
  const cases: Case[] = []
  for (let i = 0; i < 400; i++) {
    const actual = pick(Math.floor(random() * 14))
    // Half of the cases derive the second list from the first, so long common runs and a few edits both occur.
    const expected = random() < 0.5
      ? actual.filter(() => random() < 0.85).flatMap((line) => (random() < 0.1 ? [line, ...pick(1)] : [line]))
      : pick(Math.floor(random() * 14))
    if (actual.length + expected.length === 0) continue
    cases.push({ actual, expected, comma: random() < 0.5 })
  }
  for (let i = 0; i < 100; i++) {
    const text = (n: number): string => Array.from({ length: n }, () => 'abc'[Math.floor(random() * 3)]).join('')
    const actual = text(Math.floor(random() * 12))
    const expected = text(Math.floor(random() * 12))
    if (actual.length + expected.length === 0) continue
    cases.push({ actual, expected, comma: false })
  }
  return cases
}

const common = lines(30)
/** The unchanged-run layouts: n unchanged lines between two edits, for each n around the collapsing threshold. */
const runs: Case[] = Array.from({ length: 14 }, (_, n) => ({
  actual: ['first', ...common.slice(0, n), 'last'],
  expected: ['FIRST', ...common.slice(0, n), 'LAST'],
  comma: false
}))

const HAND: Case[] = [
  { actual: [], expected: ['a'], comma: false },
  { actual: ['a'], expected: [], comma: false },
  { actual: ['a'], expected: ['a'], comma: false },
  { actual: ['a', 'b'], expected: ['a', 'b'], comma: false },
  { actual: ['a', 'b', 'c'], expected: ['a', 'x', 'c'], comma: false },
  { actual: ['{', '  a: 1,', '}'], expected: ['{', '  a: 1', '}'], comma: true },
  { actual: ['{', '  a: 1', '}'], expected: ['{', '  a: 1,', '}'], comma: true },
  { actual: ['{', '  a: 1,', '}'], expected: ['{', '  a: 1', '}'], comma: false },
  { actual: 'kitten', expected: 'sitting', comma: false },
  { actual: '', expected: 'abc', comma: false },
  { actual: 'abc', expected: '', comma: false },
  { actual: lines(40), expected: lines(40).map((line, i) => (i === 20 ? 'changed' : line)), comma: false },
  ...runs
]

describe('myers-diff against Node', () => {
  const cases = [...HAND, ...generated()]
  const answers = nodes(cases)

  it('answers the same diff, last entry first, for every input', () => {
    const wrong = cases.flatMap((kase, i) => (JSON.stringify(ours(kase).diff) === JSON.stringify(answers[i]!.diff) ? [] : [kase]))
    expect(wrong).toEqual([])
  })

  it('prints the same simple diff for every diff', () => {
    const wrong = cases.flatMap((kase, i) => (ours(kase).simple === answers[i]!.simple ? [] : [kase]))
    expect(wrong).toEqual([])
  })

  it('prints the same lines, collapsed runs and skipped flag for every diff and operator', () => {
    const wrong = cases.flatMap((kase, i) => (JSON.stringify(ours(kase).printed) === JSON.stringify(answers[i]!.printed) ? [] : [kase]))
    expect(wrong).toEqual([])
  })

  it('cases cover a collapsed run, a run of one line not collapsed, and a trailing comma', () => {
    const skipped = cases.map((_, i) => answers[i]!.printed[0]!.skipped)
    expect(skipped.some(Boolean)).toBe(true)
    expect(skipped.some((flag) => !flag)).toBe(true)
    expect(answers.some((answer) => answer.printed[0]!.message.includes('...'))).toBe(true)
  })
})

describe('myersDiff', () => {
  // Node's operations name the second list's side: an entry that is in `actual` only is `1` (insert), one in
  // `expected` only is `-1` (delete).
  it('lists the last entry first, a line of the first list only as 1 and of the second only as -1', () => {
    const diff = myersDiff(['a', 'b', 'c'], ['a', 'x', 'c'])
    expect(diff.map(([operation, value]) => `${operation}${value}`)).toEqual(['0c', '-1x', '1b', '0a'])
    expect([...diff].reverse().filter(([operation]) => operation !== -1).map(([, value]) => value)).toEqual(['a', 'b', 'c'])
    expect([...diff].reverse().filter(([operation]) => operation !== 1).map(([, value]) => value)).toEqual(['a', 'x', 'c'])
  })

  it('treats a line and the same line with a trailing comma as equal only when asked to', () => {
    expect(myersDiff(['a,'], ['a'])).toEqual([[-1, 'a'], [1, 'a,']])
    expect(myersDiff(['a,'], ['a'], true)).toEqual([[0, 'a,']])
    expect(myersDiff(['a'], ['a,'], true)).toEqual([[0, 'a,']])
  })

  it('diffs two strings character by character', () => {
    expect(myersDiff('abc', 'abd').map(([operation, value]) => `${operation}${value}`)).toEqual(['-1d', '1c', '0b', '0a'])
  })

  it('answers an empty list for two empty inputs, where Node answers undefined', () => {
    expect(myersDiff([], [])).toEqual([])
    expect(myersDiff('', [])).toEqual([])
  })

  it('refuses inputs whose sizes add up beyond 2^31 - 1, as Node does', () => {
    const huge = { length: 2 ** 30 } as unknown as string[]
    const attempt = (): unknown => myersDiff(huge, huge)
    expect(attempt).toThrow(RangeError)
    expect(attempt).toThrow(expect.objectContaining({
      code: 'ERR_OUT_OF_RANGE',
      message: 'The value of "myersDiff input size" is out of range. It must be < 2^31. Received 2147483648'
    }))
    // The text is the one Node's own error carries.
    const node = execFileSync(process.execPath, ['--expose-internals', '--no-warnings', '-e', `
      const { myersDiff } = require('internal/assert/myers_diff')
      try { const huge = { length: 2 ** 30 }; myersDiff(huge, huge) } catch (e) { process.stdout.write(JSON.stringify({ name: e.name, code: e.code, message: e.message })) }
    `], { encoding: 'utf8' })
    expect(JSON.parse(node)).toEqual({ name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: 'The value of "myersDiff input size" is out of range. It must be < 2^31. Received 2147483648' })
  })
})
