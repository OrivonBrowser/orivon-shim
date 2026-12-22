// The width table `inspect` uses to group array entries and align text is a copy of what Node's ICU answers, so it is
// read against Node's own answer for every code point, and `stripVTControlCharacters` against Node's.

import * as nodeUtil from 'node:util'
import { describe, expect, it } from 'vitest'
import { inspect } from '../util-inspect.js'
import { getStringWidth, isZeroWidthCodePoint, stripVTControlCharacters } from '../util-inspect-width.js'

type Icu = { getStringWidth: (text: string, ambiguousAsFullWidth?: boolean, expandEmojiSequence?: boolean) => number }

const icu = (process as unknown as { binding?: (name: string) => Icu }).binding?.('icu')

describe('getStringWidth', () => {
  it.skipIf(icu === undefined)('answers what ICU answers for every code point', () => {
    const wrong: string[] = []
    for (let code = 127; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue
      const text = String.fromCodePoint(code)
      const expected = icu!.getStringWidth(text.normalize('NFC'))
      const actual = getStringWidth(text, false)
      if (actual !== expected) wrong.push(`U+${code.toString(16)}: ${actual} not ${expected}`)
      if (wrong.length > 10) break
    }
    expect(wrong).toEqual([])
  })

  it.skipIf(icu === undefined)('counts an unpaired surrogate as one column, as ICU does', () => {
    for (const text of ['\ud800', '\udc00', 'a\ud800b', '\udbff\udbff']) {
      expect(getStringWidth(text, false)).toBe(icu!.getStringWidth(text.normalize('NFC')))
    }
  })

  it('counts a string the way Node counts it: ASCII by column, the rest by the table, control characters not at all', () => {
    expect(getStringWidth('abc')).toBe(3)
    expect(getStringWidth('a\tb\n')).toBe(2)
    expect(getStringWidth('\u001b[31mred\u001b[39m')).toBe(3)
    expect(getStringWidth('\u001b[31mred\u001b[39m', false)).toBe(11)
    expect(getStringWidth('古池や')).toBe(6)
    expect(getStringWidth('é')).toBe(1)
    expect(getStringWidth('👍')).toBe(2)
  })

  it('is the width util.inspect aligns by: a column of wide characters is grouped as Node groups it', () => {
    const wide = Array.from({ length: 30 }, (_, i) => `漢字${i}`)
    const mixed = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 'ab' : 'あい') + i)
    for (const value of [wide, mixed]) expect(inspect(value)).toBe(nodeUtil.inspect(value))
  })

  it('treats the same ranges as zero width that Node\'s fallback does', () => {
    for (const code of [0, 0x1f, 0x7f, 0x9f, 0x300, 0x36f, 0x200b, 0x200f, 0x20d0, 0x20ff, 0xfe00, 0xfe0f, 0xfe20, 0xfe2f, 0xe0100, 0xe01ef]) expect(isZeroWidthCodePoint(code)).toBe(true)
    for (const code of [0x20, 0x41, 0xa0, 0x370, 0x2010, 0xfe10, 0x4e00]) expect(isZeroWidthCodePoint(code)).toBe(false)
  })
})

describe('stripVTControlCharacters', () => {
  it('removes what Node removes', () => {
    for (const text of ['', 'plain', '\u001b[31mred\u001b[39m', '\u001b[1;4;38;5;196mx\u001b[0m', '\u001b]8;;http://a.b\u0007link\u001b]8;;\u0007', '\u009b32mgreen', 'a\u001b[2Kb\u001b[3Ac', '\u001b(Bz']) {
      expect(stripVTControlCharacters(text)).toBe(nodeUtil.stripVTControlCharacters(text))
    }
  })

  it('refuses a value that is no string as Node does', () => {
    for (const value of [undefined, null, 1, {}, ['a'], Symbol('s'), () => {}]) {
      let mine = ''
      let theirs = ''
      try { stripVTControlCharacters(value as never) } catch (error) { mine = `${(error as { code: string }).code}: ${(error as Error).message}` }
      try { nodeUtil.stripVTControlCharacters(value as never) } catch (error) { theirs = `${(error as { code: string }).code}: ${(error as Error).message}` }
      expect(mine).toBe(theirs)
      expect(mine).toMatch(/^ERR_INVALID_ARG_TYPE/)
    }
  })
})
