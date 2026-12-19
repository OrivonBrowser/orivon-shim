// `getStringWidth` and `stripVTControlCharacters` of string-width.ts, held to Node 24.11.1's own `getStringWidth`
// (internal/util/inspect, ICU's branch) and `util.stripVTControlCharacters`: on every code point, on seeded random
// sequences of the kinds that make ICU and Node's non-ICU fallback disagree (zero-width joiner sequences, regional-indicator
// pairs, variation selectors, skin-tone modifiers, combining marks, wide characters, escape sequences, lone surrogates) and
// on a hand-made list. The table the answers come from is held equal to the one the generator reads out of this Node.

import { stripVTControlCharacters as nodeStrip } from 'node:util'
import { describe, expect, it } from 'vitest'
import { getStringWidth, stripVTControlCharacters } from '../string-width.js'
import { WIDE, ZERO } from '../util-inspect-width-table.js'
import { askNodeInternals, NODE_INTERNALS_AVAILABLE } from './support/node-internals.js'
import { rangesOfWidth } from './support/width-table.js'

const NODE_WIDTH = 'const { getStringWidth } = require("internal/util/inspect")'

/** Mulberry32: the same sequence on every run. */
function seeded (seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PIECES: readonly string[] = [
  'a', 'Z', '0', ' ', '~', '\t', '\n', '\x7f', '\x9b', '\u00e9', 'e\u0301', '\u0301', '\u200b', '\u200d', '\u00ad', '\ufeff',
  '\ufe0e', '\ufe0f', '\u{e0100}', '\u6f22', '\u5b57', '\u3042', '\uff71', '\uff21', '\ud55c', '\u{1f1ef}\u{1f1f5}', '\u{1f1fa}', '\u{1f1f8}',
  '\u{1f44d}', '\u{1f44d}\u{1f3fd}', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '\u2764\ufe0f', '\u2764', '\u{1f3f3}\ufe0f\u200d\u{1f308}',
  '\u{1f600}', '\u{1fae0}', '\u231a', '\u2328', '\u3000', '\u{20000}', '\u{2fffd}', '\u0e01\u0e47', '\u0915\u094d\u0937', '\ud800', '\udc00',
  '\ud83d', '\u001b[31m', '\u001b[1;4;38;5;196m', '\u001b]8;;x\u0007', '\u001b(B', '\u009b32m', '\u{10ffff}', '\u{e0001}'
]

function sequence (random: () => number): string {
  const length = 1 + Math.floor(random() * 8)
  let text = ''
  for (let i = 0; i < length; i++) {
    if (random() < 0.15) text += String.fromCodePoint(Math.floor(random() * 0x110000) % 0xd800)
    else text += PIECES[Math.floor(random() * PIECES.length)]
  }
  return text
}

describe('getStringWidth', () => {
  it.skipIf(!NODE_INTERNALS_AVAILABLE)('answers what Node answers for every code point, alone, with and without control characters removed', () => {
    const runs = askNodeInternals<Array<[number, number, number, number]>>(`
      ${NODE_WIDTH}
      const runs = []
      for (let code = 0x20; code <= 0x10ffff; code++) {
        const text = String.fromCodePoint(code)
        const kept = getStringWidth(text, false)
        const removed = getStringWidth(text)
        const last = runs[runs.length - 1]
        if (last !== undefined && last[1] === code - 1 && last[2] === kept && last[3] === removed) last[1] = code
        else runs.push([code, code, kept, removed])
      }
      return runs
    `, null)
    const wrong: string[] = []
    for (const [first, last, kept, removed] of runs) {
      for (let code = first; code <= last; code++) {
        const text = String.fromCodePoint(code)
        if (getStringWidth(text, false) !== kept || getStringWidth(text) !== removed) wrong.push(`U+${code.toString(16)}`)
        if (wrong.length > 10) break
      }
    }
    expect(wrong).toEqual([])
  }, 60_000)

  it.skipIf(!NODE_INTERNALS_AVAILABLE)('answers what Node answers for 5,000 seeded random sequences', () => {
    const random = seeded(24_11_1)
    const texts = Array.from({ length: 5000 }, () => sequence(random))
    const expected = askNodeInternals<Array<[number, number]>>(`
      ${NODE_WIDTH}
      return input.map((text) => [getStringWidth(text), getStringWidth(text, false)])
    `, texts)
    const wrong = texts.flatMap((text, i) => {
      const [removed, kept] = expected[i] as [number, number]
      return getStringWidth(text) === removed && getStringWidth(text, false) === kept ? [] : [JSON.stringify(text)]
    })
    expect(wrong).toEqual([])
  }, 60_000)

  it.skipIf(!NODE_INTERNALS_AVAILABLE)('answers what Node answers for a hand-made list, the ones ICU and the fallback disagree on among them', () => {
    const texts = [
      '', 'abc', 'a\tb\n', '\u001b[31mred\u001b[39m', '\u53e4\u6c60\u3084', '\u00e9', 'e\u0301', '\u{1f44d}', '\u{1f44d}\u{1f3fd}',
      '\u{1f1ef}\u{1f1f5}', '\u{1f1ef}', '\u{1f1fa}\u{1f1f8}\u{1f1ef}\u{1f1f5}', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}',
      '\u{1f3f3}\ufe0f\u200d\u{1f308}', '\u2764\ufe0f', '\u2764', '\u231a', '\u2328', '\u3000', '\uff71\uff72\uff73', '\uff21\uff22\uff23',
      '\ud55c\uae00', '\u0e01\u0e47', '\u0915\u094d\u0937', '\ud800', 'a\ud800b', '\udbff\udbff', '\u200b', '\u00ad',
      'a\u001b[2Kb\u001b[3Ac', '\u001b]8;;http://a.b\u0007link\u001b]8;;\u0007', '\u009b32mgreen', '\u{e0100}', '\u{1fae0}', '\u{20000}',
      '\u{10ffff}'
    ]
    const expected = askNodeInternals<number[][]>(`
      ${NODE_WIDTH}
      return input.map((text) => [getStringWidth(text), getStringWidth(text, false)])
    `, texts)
    expect(texts.map((text) => [getStringWidth(text), getStringWidth(text, false)])).toEqual(expected)
  })

  it('counts the plain cases the way Node counts them', () => {
    expect(getStringWidth('abc')).toBe(3)
    expect(getStringWidth('a\tb\n')).toBe(2)
    expect(getStringWidth('\u001b[31mred\u001b[39m')).toBe(3)
    expect(getStringWidth('\u001b[31mred\u001b[39m', false)).toBe(11)
    expect(getStringWidth('古池や')).toBe(6)
    expect(getStringWidth('é')).toBe(1)
    expect(getStringWidth('👍')).toBe(2)
    expect(getStringWidth('\u{1f1ef}\u{1f1f5}')).toBe(4)
  })

  it.skipIf(!NODE_INTERNALS_AVAILABLE)('is built on the table this Node reads out of ICU', () => {
    expect(WIDE).toEqual(rangesOfWidth(2))
    expect(ZERO).toEqual(rangesOfWidth(0))
  }, 60_000)
})

describe('stripVTControlCharacters', () => {
  it('removes what Node removes', () => {
    for (const text of ['', 'plain', '\u001b[31mred\u001b[39m', '\u001b[1;4;38;5;196mx\u001b[0m', '\u001b]8;;http://a.b\u0007link\u001b]8;;\u0007', '\u009b32mgreen', 'a\u001b[2Kb\u001b[3Ac', '\u001b(Bz']) {
      expect(stripVTControlCharacters(text)).toBe(nodeStrip(text))
    }
  })

  it('refuses a value that is no string as Node does', () => {
    for (const value of [undefined, null, 1, {}, ['a'], Symbol('s'), () => {}]) {
      const answer = (run: () => unknown): string => { try { run() } catch (error) { return `${(error as { code: string }).code}: ${(error as Error).message}` } return 'no error' }
      expect(answer(() => stripVTControlCharacters(value as never))).toBe(answer(() => nodeStrip(value as never)))
    }
  })
})
