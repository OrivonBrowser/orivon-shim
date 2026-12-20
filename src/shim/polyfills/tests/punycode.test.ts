// `punycode` is Node 24.11.1's own `lib/punycode.js` (punycode.js 2.1.0), so each answer and each error is held to
// Node's: first to the sample strings of RFC 3492 section 7.1, then, over generated internationalised names, to Node's
// own module beside it. Requiring the module prints no warning, where Node's prints DEP0040 for a file outside
// node_modules.

import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import punycodeDefault, * as punycodeNamespace from '../punycode.js'

type Punycode = typeof punycodeDefault
const node = createRequire(import.meta.url)('node:punycode') as Punycode

/** RFC 3492 section 7.1: the sample strings, as code points, and their Punycode. */
const RFC_SAMPLES: Array<[string, number[], string]> = [
  ['Arabic (Egyptian)', [0x0644, 0x064A, 0x0647, 0x0645, 0x0627, 0x0628, 0x062A, 0x0643, 0x0644, 0x0645, 0x0648, 0x0634, 0x0639, 0x0631, 0x0628, 0x064A, 0x061F], 'egbpdaj6bu4bxfgehfvwxn'],
  ['Chinese (simplified)', [0x4ED6, 0x4EEC, 0x4E3A, 0x4EC0, 0x4E48, 0x4E0D, 0x8BF4, 0x4E2D, 0x6587], 'ihqwcrb4cv8a8dqg056pqjye'],
  ['Czech', [0x0050, 0x0072, 0x006F, 0x010D, 0x0070, 0x0072, 0x006F, 0x0073, 0x0074, 0x011B, 0x006E, 0x0065, 0x006D, 0x006C, 0x0075, 0x0076, 0x00ED, 0x010D, 0x0065, 0x0073, 0x006B, 0x0079], 'Proprostnemluvesky-uyb24dma41a'],
  ['Hebrew', [0x05DC, 0x05DE, 0x05D4, 0x05D4, 0x05DD, 0x05E4, 0x05E9, 0x05D5, 0x05D8, 0x05DC, 0x05D0, 0x05DE, 0x05D3, 0x05D1, 0x05E8, 0x05D9, 0x05DD, 0x05E2, 0x05D1, 0x05E8, 0x05D9, 0x05EA], '4dbcagdahymbxekheh6e0a7fei0b'],
  ['Japanese (kanji and hiragana)', [0x306A, 0x305C, 0x307F, 0x3093, 0x306A, 0x65E5, 0x672C, 0x8A9E, 0x3092, 0x8A71, 0x3057, 0x3066, 0x304F, 0x308C, 0x306A, 0x3044, 0x306E, 0x304B], 'n8jok5ay5dzabd5bym9f0cm5685rrjetr6pdxa'],
  ['Russian (Cyrillic)', [0x043F, 0x043E, 0x0447, 0x0435, 0x043C, 0x0443, 0x0436, 0x0435, 0x043E, 0x043D, 0x0438, 0x043D, 0x0435, 0x0433, 0x043E, 0x0432, 0x043E, 0x0440, 0x044F, 0x0442, 0x043F, 0x043E, 0x0440, 0x0443, 0x0441, 0x0441, 0x043A, 0x0438], 'b1abfaaepdrnnbgefbadotcwatmq2g4l'],
  ['Spanish', [0x0050, 0x006F, 0x0072, 0x0071, 0x0075, 0x00E9, 0x006E, 0x006F, 0x0070, 0x0075, 0x0065, 0x0064, 0x0065, 0x006E, 0x0073, 0x0069, 0x006D, 0x0070, 0x006C, 0x0065, 0x006D, 0x0065, 0x006E, 0x0074, 0x0065, 0x0068, 0x0061, 0x0062, 0x006C, 0x0061, 0x0072, 0x0065, 0x006E, 0x0045, 0x0073, 0x0070, 0x0061, 0x00F1, 0x006F, 0x006C], 'PorqunopuedensimplementehablarenEspaol-fmd56a'],
  ['Vietnamese', [0x0054, 0x1EA1, 0x0069, 0x0073, 0x0061, 0x006F, 0x0068, 0x1ECD, 0x006B, 0x0068, 0x00F4, 0x006E, 0x0067, 0x0074, 0x0068, 0x1EC3, 0x0063, 0x0068, 0x1EC9, 0x006E, 0x00F3, 0x0069, 0x0074, 0x0069, 0x1EBF, 0x006E, 0x0067, 0x0056, 0x0069, 0x1EC7, 0x0074], 'TisaohkhngthchnitingVit-kjcr8268qyxafd2f1b9g'],
  ['Japanese: 3<nen>B<gumi><kinpachi><sensei>', [0x0033, 0x5E74, 0x0042, 0x7D44, 0x91D1, 0x516B, 0x5148, 0x751F], '3B-ww4c5e180e575a65lsy2b'],
  ['Japanese: <amuro><namie>-with-SUPER-MONKEYS', [0x5B89, 0x5BA4, 0x5948, 0x7F8E, 0x6075, 0x002D, 0x0077, 0x0069, 0x0074, 0x0068, 0x002D, 0x0053, 0x0055, 0x0050, 0x0045, 0x0052, 0x002D, 0x004D, 0x004F, 0x004E, 0x004B, 0x0045, 0x0059, 0x0053], '-with-SUPER-MONKEYS-pc58ag80a8qai00g7n9n'],
  ['Japanese: Hello-Another-Way-<sorezore><no><basho>', [0x0048, 0x0065, 0x006C, 0x006C, 0x006F, 0x002D, 0x0041, 0x006E, 0x006F, 0x0074, 0x0068, 0x0065, 0x0072, 0x002D, 0x0057, 0x0061, 0x0079, 0x002D, 0x305D, 0x308C, 0x305E, 0x308C, 0x306E, 0x5834, 0x6240], 'Hello-Another-Way--fc4qua05auwb3674vfr0b'],
  ['Japanese: <hitotsu><yane><no><shita>2', [0x3072, 0x3068, 0x3064, 0x5C4B, 0x6839, 0x306E, 0x4E0B, 0x0032], '2-u9tlzr9756bt3uc0v'],
  ['Japanese: Maji<de>Koi<suru>5<byou><mae>', [0x004D, 0x0061, 0x006A, 0x0069, 0x3067, 0x004B, 0x006F, 0x0069, 0x3059, 0x308B, 0x0035, 0x79D2, 0x524D], 'MajiKoi5-783gue6qz075azm5e'],
  ['Japanese: <pafii>de<runba>', [0x30D1, 0x30D5, 0x30A3, 0x30FC, 0x0064, 0x0065, 0x30EB, 0x30F3, 0x30D0], 'de-jg4avhby1noc0d'],
  ['Japanese: <sono><supiido><de>', [0x305D, 0x306E, 0x30B9, 0x30D4, 0x30FC, 0x30C9, 0x3067], 'd9juau41awczczp'],
  ['ASCII only', [0x002D, 0x003E, 0x0020, 0x0024, 0x0031, 0x002E, 0x0030, 0x0030, 0x0020, 0x003C, 0x002D], '-> $1.00 <--']
]

/** A repeatable stream of numbers, so a failure names the input that caused it. */
function generator (seed: number): () => number {
  let state = seed >>> 0
  return () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
}

/** A label of 1 to 12 characters from the scripts the sample strings above cover, with ASCII mixed in. */
function generatedLabel (next: () => number): string {
  const ranges: Array<[number, number]> = [[0x61, 0x7A], [0x30, 0x39], [0xE0, 0xFF], [0x100, 0x17F], [0x400, 0x4FF], [0x5D0, 0x5EA], [0x620, 0x64A], [0x3041, 0x3093], [0x4E00, 0x4FFF], [0x1F600, 0x1F64F]]
  let label = ''
  for (let length = 1 + Math.floor(next() * 12); length > 0; length--) {
    const [low, high] = ranges[Math.floor(next() * ranges.length)] as [number, number]
    label += String.fromCodePoint(low + Math.floor(next() * (high - low + 1)))
  }
  return label
}

const thrown = (fn: () => unknown): { name: string, message: string, kind: string } | undefined => {
  try { fn() } catch (error) { return { name: (error as Error).name, message: (error as Error).message, kind: (error as Error).constructor.name } }
  return undefined
}

/** What a call answers or the error it throws: the two are compared together. */
const outcome = (fn: () => unknown): unknown => {
  try { return fn() } catch { return thrown(fn) }
}

describe('punycode is the module Node has', () => {
  it('lists the same names, in the same order, on the default object and as named exports', () => {
    expect(Object.keys(punycodeDefault)).toEqual(Object.keys(node))
    expect(Object.keys(punycodeDefault)).toEqual(['version', 'ucs2', 'decode', 'encode', 'toASCII', 'toUnicode'])
    expect(Object.keys(punycodeDefault.ucs2)).toEqual(Object.keys(node.ucs2))
    expect(Object.keys(punycodeNamespace).filter((name) => name !== 'default').sort()).toEqual(['decode', 'encode', 'toASCII', 'toUnicode', 'ucs2', 'version'])
  })

  it('reports version 2.1.0 and keeps each function the arity Node gives it', () => {
    expect(punycodeDefault.version).toBe(node.version)
    expect(punycodeDefault.version).toBe('2.1.0')
    for (const name of ['decode', 'encode', 'toASCII', 'toUnicode'] as const) {
      expect([name, punycodeDefault[name].length, punycodeDefault[name].name]).toEqual([name, node[name].length, node[name].name])
    }
  })

  it('prints no warning when it loads', async () => {
    const emitted = vi.spyOn(process, 'emitWarning')
    vi.resetModules()
    await import('../punycode.js')
    expect(emitted).not.toHaveBeenCalled()
    emitted.mockRestore()
  })
})

describe('punycode encodes and decodes the sample strings of RFC 3492', () => {
  it.each(RFC_SAMPLES)('%s', (_name, points, encoded) => {
    const text = String.fromCodePoint(...points)
    expect(punycodeDefault.encode(text)).toBe(node.encode(text))
    expect(punycodeDefault.decode(encoded)).toBe(node.decode(encoded))
    expect(punycodeDefault.decode(encoded)).toBe(text)
    // The samples are in the RFC's mixed case, so only the case-insensitive comparison holds for the encoder.
    expect(punycodeDefault.encode(text).toLowerCase()).toBe(encoded.toLowerCase())
  })
})

describe('punycode answers what Node answers over generated names', () => {
  const next = generator(0x5EED)
  const labels = Array.from({ length: 200 }, () => generatedLabel(next))

  it('encode and decode, and the round trip', () => {
    const wrong = labels.filter((label) => {
      const encoded = punycodeDefault.encode(label)
      return encoded !== node.encode(label) || punycodeDefault.decode(encoded) !== label || punycodeDefault.decode(encoded) !== node.decode(encoded)
    })
    expect(wrong).toEqual([])
  })

  it('toASCII and toUnicode, over a domain and over an address with an at sign', () => {
    const wrong = labels.flatMap((label, index) => {
      const domain = `${label}.${labels[(index + 1) % labels.length] as string}.example`
      const address = `${label}@${domain}`
      return [domain, address, domain.replace(/\./g, '。'), domain.toUpperCase()].filter((input) => {
        const ascii = punycodeDefault.toASCII(input)
        return ascii !== node.toASCII(input) || punycodeDefault.toUnicode(ascii) !== node.toUnicode(ascii) || punycodeDefault.toUnicode(input) !== node.toUnicode(input)
      })
    })
    expect(wrong).toEqual([])
  })

  it('leaves an ASCII name, with or without the prefix, as Node does', () => {
    for (const input of ['example.com', 'xn--maana-pta.com', 'XN--MAANA-PTA.COM', 'a@b.c', '', '.', '..']) {
      expect([punycodeDefault.toASCII(input), punycodeDefault.toUnicode(input)]).toEqual([node.toASCII(input), node.toUnicode(input)])
    }
    expect(punycodeDefault.toUnicode('xn--maana-pta.com')).toBe('mañana.com')
    expect(punycodeDefault.toASCII('mañana.com')).toBe('xn--maana-pta.com')
  })
})

describe('punycode throws what Node throws', () => {
  const inputs: Array<[string, 'decode' | 'encode', string]> = [
    ['a non-basic code point before the delimiter', 'decode', 'mañana-pta'],
    ['a digit that is no digit', 'decode', 'maana-pt!'],
    ['an input that ends inside a number', 'decode', 'maana-pt'],
    ['an overflowing number', 'decode', 'zzzzzzzzzzzzzzzzzz'],
    ['a long run of digits', 'decode', '99999999999999999999']
  ]

  it.each(inputs)('%s', (_name, fn, input) => {
    const own = thrown(() => punycodeDefault[fn](input))
    expect(own).toEqual(thrown(() => node[fn](input)))
    expect(own?.kind).toBe('RangeError')
  })

  it('names every message Node has: not-basic, invalid-input and overflow', () => {
    const messages = new Set(inputs.map(([, fn, input]) => thrown(() => punycodeDefault[fn](input))?.message))
    expect(messages).toEqual(new Set(['Illegal input >= 0x80 (not a basic code point)', 'Invalid input', 'Overflow: input needs wider integers to process']))
  })

  it('throws a TypeError for a value that is no string, as Node does', () => {
    for (const fn of ['decode', 'encode', 'toASCII', 'toUnicode'] as const) {
      for (const value of [undefined, null, 5, {}]) {
        expect([fn, thrown(() => punycodeDefault[fn](value as never))]).toEqual([fn, thrown(() => node[fn](value as never))])
      }
    }
  })
})

describe('punycode.ucs2', () => {
  const samples = ['', 'a', 'abc', '\u{1F600}', 'a\u{1F600}b', '\uD800', '\uDC00', '\uD800a', 'a\uDC00', '😀\uD83D', 'mañana', '他们']

  it('decodes a string to its code points and encodes them back, as Node does', () => {
    for (const sample of samples) {
      expect([sample, punycodeDefault.ucs2.decode(sample)]).toEqual([sample, node.ucs2.decode(sample)])
      const points = node.ucs2.decode(sample)
      expect([sample, punycodeDefault.ucs2.encode(points)]).toEqual([sample, node.ucs2.encode(points)])
    }
  })

  it('encodes any code point list as Node does, a lone surrogate, a number past 0xFFFF and one past 0x10FFFF included', () => {
    for (const points of [[], [0x61], [0xD800], [0xDC00, 0xD800], [0x10FFFF], [0x1F600, 0x61], [0x110000], [65536], [0, 1, 2]]) {
      expect([points, outcome(() => punycodeDefault.ucs2.encode(points))]).toEqual([points, outcome(() => node.ucs2.encode(points))])
    }
    expect(outcome(() => punycodeDefault.ucs2.encode([0x110000]))).toMatchObject({ kind: 'RangeError' })
  })
})
