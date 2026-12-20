// dotenv.ts against Node 24's own `util.parseEnv` (the C++ parser behind it, `process.loadEnvFile` and
// `--env-file`): a hand-written list for each rule of the grammar, then seeded generators that assemble files
// from the pieces the grammar reads (keys with `export` and spaces, three kinds of quotes, comments, line ends,
// a byte order mark, unterminated quotes). Every file is parsed by both and the entries compared in order.

import { parseEnv as nodeParseEnv } from 'node:util'
import { describe, expect, it } from 'vitest'
import util, { parseEnv } from '../util.js'
import { parseEnv as dotenvParseEnv } from '../dotenv.js'

/** The entries a parse lists, in order, or the error it throws. */
function entriesOf (parse: (content: string) => Record<string, string | undefined>, content: string): unknown {
  try {
    return Object.entries(parse(content))
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { error: { name, code, message } }
  }
}

function expectSame (content: string): void {
  expect(entriesOf(dotenvParseEnv, content), `content ${JSON.stringify(content)}`).toEqual(entriesOf(nodeParseEnv, content))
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

const CASES: Array<[string, string]> = [
  ['a plain pair', 'KEY=value'],
  ['two pairs', 'A=1\nB=2'],
  ['a final newline', 'A=1\nB=2\n'],
  ['export prefix', 'export A=1\nexport   B=2\nexport\tC=3'],
  ['export alone as a key', 'export=1\nexport =2\nexport A =3'],
  ['export with an empty value', 'export A=\nB=2'],
  ['spaces around the equals sign', 'A = 1\n  B  =  2  \n\tC\t=\t3\t'],
  ['an empty value', 'A=\nB=2'],
  ['an empty value at the end', 'A=1\nB='],
  ['an empty value then spaces', 'A=   \nB=2'],
  ['only spaces for a value and nothing after', 'A=   '],
  ['an empty key', '=value\nA=1'],
  ['a key of spaces', '   =value\nA=1'],
  ['an empty key and no value', '=\nA=1'],
  ['a line with no equals sign', 'NOTHING\nA=1'],
  ['a last line with no equals sign', 'A=1\nNOTHING'],
  ['only a line with no equals sign', 'NOTHING'],
  ['double quotes', 'A="hello world"'],
  ['single quotes', "A='hello world'"],
  ['backticks', 'A=`hello world`'],
  ['a quoted value with spaces kept', 'A="  padded  "\nB=\'  padded  \'\nC=`  padded  `'],
  ['a backslash n in double quotes', 'A="line1\\nline2"'],
  ['a backslash n in single quotes', "A='line1\\nline2'"],
  ['a backslash n in backticks', 'A=`line1\\nline2`'],
  ['an escaped backslash before n', 'A="a\\\\nb"'],
  ['other escapes in double quotes', 'A="tab\\t quote\\" back\\\\"'],
  ['a quoted value over several lines', 'A="line1\nline2\nline3"\nB=2'],
  ['a single-quoted value over several lines', "A='line1\nline2'\nB=2"],
  ['a backtick value over several lines', 'A=`line1\nline2`\nB=2'],
  ['a multiline value with a comment character inside', 'A="x # y\nz"\nB=2'],
  ['an unterminated double quote', 'A="value\nB=2'],
  ['an unterminated single quote', "A='value\nB=2"],
  ['an unterminated backtick', 'A=`value\nB=2'],
  ['an unterminated quote on the last line', 'A="value'],
  ['an unterminated quote with an equals sign after it', 'A="x=y\nB=2'],
  ['text after the closing quote', 'A="x" trailing\nB=2'],
  ['a comment after the closing quote', 'A="x" # c\nB=2'],
  ['a quote in the middle of a value', 'A=x"y"z\nB=2'],
  ['quotes inside quotes', 'A="it\'s"\nB=\'say "hi"\'\nC=`both \' and "`'],
  ['an empty quoted value', 'A=""\nB=\'\'\nC=``'],
  ['a quote then nothing', 'A="'],
  ['a comment line', '# comment\nA=1'],
  ['a comment line at the end', 'A=1\n# comment'],
  ['an indented comment line', '  # comment\nA=1'],
  ['a comment after an unquoted value', 'A=1 # comment\nB=2'],
  ['a hash with no space before it', 'A=1#comment\nB=2'],
  ['a hash inside an unquoted value', 'A=ab#cd'],
  ['a hash at the start of a value', 'A=#comment\nB=2'],
  ['a hash in the key', 'A#B=1'],
  ['a comment line with an equals sign', '#A=1\nB=2'],
  ['blank lines between pairs', 'A=1\n\n\nB=2\n\n'],
  ['lines of only spaces between pairs', 'A=1\n   \n\t\nB=2'],
  ['windows line ends', 'A=1\r\nB=2\r\n'],
  ['a carriage return inside a value', 'A=1\rB=2'],
  ['windows line ends in a multiline value', 'A="x\r\ny"\r\nB=2'],
  ['a lone carriage return line end', 'A=1\rB=2\r'],
  ['a byte order mark', '\uFEFFA=1\nB=2'],
  ['a duplicate key', 'A=1\nA=2'],
  ['a duplicate key, an empty value last', 'A=1\nA='],
  ['keys with other characters', 'a.b=1\na-b=2\na b=3\n1=4\nä=5\n😀=6'],
  ['keys in an order the output sorts', 'b=1\na=2\nB=3\nA=4\n10=5\n9=6\nÄ=7\nＡ=8\n😀=9\n=10'],
  ['keys that name Object.prototype members', '__proto__=1\nconstructor=2\ntoString=3\nhasOwnProperty=4'],
  ['a value with an equals sign', 'A=b=c\nURL=http://x/?a=b&c=d'],
  ['a value with spaces inside', 'A=hello big world'],
  ['a value that looks like a pair on the next line after a blank value', 'A=\n\nB=2'],
  ['a pair after a line of spaces after an empty value', 'A=   \nB=2\nC=3'],
  ['a tab-indented value', 'A=\tvalue\t'],
  ['an empty string', ''],
  ['only newlines', '\n\n\n'],
  ['only spaces', '   \t  '],
  ['only a comment', '# nothing'],
  ['only an equals sign', '='],
  ['two equals signs', '=='],
  ['a nul character in a value', 'A=a\u0000b\nB=2'],
  ['a nul character in a key', 'A\u0000B=1'],
  ['a lone surrogate in a value', 'A=\uD800\nB=\uDC00x'],
  ['a lone surrogate in a key', '\uD800=1'],
  ['a valid surrogate pair', 'A=\u{1F600}'],
  ['a vertical tab and a form feed around a key', '\u000bA\u000c=1'],
  ['a non-breaking space around a value', 'A= x '],
  ['a long value', `A=${'x'.repeat(100000)}\nB=${'y '.repeat(50000)}`],
  ['many pairs', Array.from({ length: 5000 }, (_, i) => `K${i}=v${i}`).join('\n')]
]

describe('dotenv parsing against Node', () => {
  for (const [label, content] of CASES) {
    it(`reads ${label} as Node does`, () => {
      expectSame(content)
    })
  }

  it('reads files generated from the pieces of the grammar as Node does', () => {
    const random = seeded(24111)
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
    const keys = ['A', 'B_1', 'export A', 'export  B', '  C  ', '', 'a b', 'é', '😀', '__proto__', 'constructor', '10', 'export', 'export ', 'x#y', "'q'", 'e=f']
    const separators = ['=', ' = ', '=', '\t=\t', '  =']
    const values = [
      '', 'x', ' x ', 'x # c', 'x#y', '"x"', '"a\\nb"', "'a\\nb'", '`b`', '"unterminated', "'unterminated", '`unterminated',
      '"multi\nline"', "'multi\nline'", '#only', ' ', '\t', '"', "''", '""', 'a"b', '"x" y', '"x" # c', "'x' 'y'", '"a\\\\nb"',
      '"x\nA=1', 'x=y', '"=', '= x', 'é', '\uFEFF', '"\\n"', '"\n"', '`a\nb`'
    ]
    const ends = ['\n', '\r\n', '\n\n', '\n  ', '\n# c\n', '\n\t\n', '']
    const wrong: string[] = []
    for (let i = 0; i < 4000; i++) {
      let text = random() < 0.1 ? '\uFEFF' : random() < 0.1 ? '  ' : ''
      const count = 1 + Math.floor(random() * 6)
      for (let line = 0; line < count; line++) {
        text += random() < 0.15 ? pick(['# comment', '#', '   # c', 'JUSTAKEY', '']) : pick(keys) + pick(separators) + pick(values)
        text += line < count - 1 ? pick(ends) : pick(['', '\n', '\r\n', ' ', '\n\n'])
      }
      if (JSON.stringify(entriesOf(dotenvParseEnv, text)) !== JSON.stringify(entriesOf(nodeParseEnv, text))) wrong.push(text)
    }
    expect(wrong).toEqual([])
  })

  it('reads files made of any characters of the grammar as Node does', () => {
    const random = seeded(99)
    const alphabet = ['A', 'b', '=', '\n', '\r', ' ', '\t', '#', '"', "'", '`', '\\', 'n', 'export ', '$', '{', '}']
    const wrong: string[] = []
    for (let i = 0; i < 6000; i++) {
      const text = Array.from({ length: Math.floor(random() * 24) }, () => alphabet[Math.floor(random() * alphabet.length)]!).join('')
      if (JSON.stringify(entriesOf(dotenvParseEnv, text)) !== JSON.stringify(entriesOf(nodeParseEnv, text))) wrong.push(text)
    }
    expect(wrong).toEqual([])
  })
})

describe('util.parseEnv', () => {
  it('is dotenv.ts\'s parser, with Node\'s name and length', () => {
    expect(util.parseEnv).toBe(parseEnv)
    expect(parseEnv).toBe(dotenvParseEnv)
    expect(parseEnv.name).toBe(nodeParseEnv.name)
    expect(parseEnv.length).toBe(nodeParseEnv.length)
  })

  it('answers a plain object whose prototype is Object.prototype', () => {
    expect(Object.getPrototypeOf(parseEnv('A=1'))).toBe(Object.prototype)
    expect(parseEnv('A=1\nB="x y"')).toEqual({ A: '1', B: 'x y' })
  })

  it('keeps the quirks of the grammar: the first line of a value, a comment after a value, and a key with `export` and no value', () => {
    expect(parseEnv('A="x\nB=2')).toEqual({ A: '"x', B: '2' })
    expect(parseEnv('A=1 # c')).toEqual({ A: '1' })
    expect(parseEnv('export A=')).toEqual({ 'export A': '' })
    expect(parseEnv('A="a\\nb"')).toEqual({ A: 'a\nb' })
    expect(parseEnv("A='a\\nb'")).toEqual({ A: 'a\\nb' })
  })

  it('refuses a content that is not a string, as Node does', () => {
    for (const value of [1, null, undefined, {}, ['A=1'], Buffer.from('A=1')]) {
      expect(outcomeOf(() => parseEnv(value as string))).toEqual(outcomeOf(() => nodeParseEnv(value as string)))
    }
    expect(() => parseEnv(1 as unknown as string)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE', message: 'The "content" argument must be of type string. Received type number (1)' }))
  })
})

/** The characters `String.prototype.indexOf` read while `run` ran: from where each search started to where it stopped. */
function charactersSearched (run: () => void): number {
  const original = String.prototype.indexOf
  let examined = 0
  String.prototype.indexOf = function (this: string, search: string, from?: number): number {
    const start = Math.min(Math.max(from ?? 0, 0), this.length)
    const found = original.call(this, search, start)
    examined += (found === -1 ? this.length : found + search.length) - start
    return found
  }
  try {
    run()
  } finally {
    String.prototype.indexOf = original
  }
  return examined
}

describe('parseEnv does work linear in the size of the file', () => {
  // A comment on the last line only: a search for `#` that runs on past the end of its line reads the rest of the file
  // from every value before it.
  const file = (count: number): string => Array.from({ length: count }, (_, index) => `K${index}=value${index}`).join('\n') + '\n# end\n'

  it('looks for a comment after a value only inside the value\'s own line', () => {
    const small = file(2000)
    const large = file(4000)
    const smallWork = charactersSearched(() => dotenvParseEnv(small))
    const largeWork = charactersSearched(() => dotenvParseEnv(large))
    expect(smallWork).toBeLessThan(small.length * 3)
    expect(largeWork).toBeLessThan(large.length * 3)
    expect(largeWork).toBeLessThan(smallWork * 2.5)
    expect(entriesOf(dotenvParseEnv, large)).toEqual(entriesOf(nodeParseEnv, large))
  })

  it('still ends a value at a comment on its own line', () => {
    for (const content of ['A=b # c\nD=e\n', 'A=b#c\nD=e # f\n# g\nH=i', 'A= # only a comment\nB=2', 'A=b\n# c\nD=e#f']) expectSame(content)
  })
})

function outcomeOf (call: () => unknown): unknown {
  try {
    return { value: call() }
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: string, message: string }
    return { error: { name, code, message } }
  }
}
