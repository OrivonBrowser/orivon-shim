// `util.parseArgs` of polyfills/util-parse-args.ts against the local Node's own, result by result: the values, the
// positionals and the tokens, and for a refusal the error's type, `code` and message. A corpus of the usage in Node's
// documentation and of every configuration error, then a seeded draw of argument lists over several configurations.

import { parseArgs as nodeParseArgs } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import util, { parseArgs as utilParseArgs } from '../util.js'
import { parseArgs } from '../util-parse-args.js'

type Config = Parameters<typeof parseArgs>[0]

interface Outcome { result?: unknown, thrown?: { name: string, code: unknown, message: string } }

function outcomeOf (run: () => unknown): Outcome {
  try { return { result: run() } } catch (error) {
    const { name, code, message } = error as { name: string, code?: unknown, message: string }
    return { thrown: { name, code, message } }
  }
}

/** The key order of a token as a caller sees it, which a deep comparison does not look at. */
function shapeOf (outcome: Outcome): unknown {
  const result = outcome.result as { tokens?: object[] } | undefined
  return result?.tokens?.map((token) => Object.keys(token).join(','))
}

function sameAsNode (config: Config): void {
  const shim = outcomeOf(() => parseArgs(config))
  const node = outcomeOf(() => nodeParseArgs(config as Parameters<typeof nodeParseArgs>[0]))
  expect(shim.thrown).toEqual(node.thrown)
  if (node.result !== undefined) {
    expect(shim.result).toStrictEqual(node.result)
    expect(Object.getPrototypeOf((shim.result as { values: object }).values)).toBe(null)
    expect(shapeOf(shim)).toEqual(shapeOf(node))
  }
}

const bool = { type: 'boolean' } as const
const str = { type: 'string' } as const

const USAGE: Array<[string, Config]> = [
  ['no arguments', { args: [] }],
  ['a short flag', { args: ['-f'], strict: false }],
  ['a short flag before a positional', { args: ['-f', 'bar'], strict: false }],
  ['a short string option and its value', { args: ['-f', 'bar'], options: { f: str } }],
  ['a short option with an alias', { args: ['-f'], options: { foo: { short: 'f', type: 'boolean' } } }],
  ['a short string option with an alias and a value', { args: ['-f', 'bar'], options: { foo: { short: 'f', type: 'string' } } }],
  ['a short string option with no value', { args: ['-f'], options: { f: str }, strict: false }],
  ['a short option group', { args: ['-fBAR'], options: { f: bool, B: bool, A: bool, R: bool } }],
  ['a short group ending in a string option', { args: ['-ab', 'val'], options: { a: bool, b: str } }],
  ['a short group with a string option in the middle', { args: ['-abfFILE'], options: { a: bool, b: bool, f: str } }],
  ['a short option followed by its value', { args: ['-fFILE'], options: { f: str } }],
  ['a short group with aliases', { args: ['-ab'], options: { alpha: { short: 'a', type: 'boolean' }, beta: { short: 'b', type: 'boolean' } } }],
  ['a long flag', { args: ['--foo'], options: { foo: bool } }],
  ['a long option with an equals value', { args: ['--foo=bar'], options: { foo: str } }],
  ['a long option with an empty equals value', { args: ['--foo='], options: { foo: str } }],
  ['a long option with more equals', { args: ['--foo=a=b=c'], options: { foo: str } }],
  ['a long option and its value', { args: ['--foo', 'bar'], options: { foo: str } }],
  ['a long option given twice', { args: ['--foo', 'a', '--foo', 'b'], options: { foo: str } }],
  ['a multiple string option', { args: ['--foo', 'a', '--foo=b', '-f', 'c'], options: { foo: { type: 'string', multiple: true, short: 'f' } } }],
  ['a multiple boolean option', { args: ['--foo', '--foo', '-f'], options: { foo: { type: 'boolean', multiple: true, short: 'f' } } }],
  ['a bare dash', { args: ['-'], allowPositionals: true }],
  ['everything after a bare --', { args: ['--', '--foo', '-f', 'bar'], allowPositionals: true }],
  ['a bare -- on its own', { args: ['--'] }],
  ['a positional', { args: ['a', 'b'], allowPositionals: true }],
  ['a positional between options', { args: ['--foo', 'a', '--bar'], options: { foo: bool, bar: bool }, allowPositionals: true }],
  ['excess dashes retained', { args: ['---foo', '----bar=baz'], strict: false }],
  ['an option and a positional in loose mode', { args: ['-f', '--foo=bar', 'pos', '--x'], strict: false }],
  ['loose mode with positionals refused', { args: ['pos'], strict: false, allowPositionals: false }],
  ['__proto__ as an option', { args: ['--__proto__=x', '--__proto__'], strict: false }],
  ['toString as an option', { args: ['--toString'], strict: false }],
  ['constructor as an option', { args: ['--constructor=1'], strict: false }],
  ['a default string', { args: [], options: { a: { type: 'string', default: 'x' } } }],
  ['a default boolean', { args: [], options: { a: { type: 'boolean', default: true } } }],
  ['a default overridden', { args: ['--a=y'], options: { a: { type: 'string', default: 'x' } } }],
  ['a default array', { args: [], options: { a: { type: 'string', multiple: true, default: ['x', 'y'] } } }],
  ['a default boolean array', { args: [], options: { a: { type: 'boolean', multiple: true, default: [true, false] } } }],
  // orivon:locked-global -- a value built for a comparison test, never a page global
  ['a default of __proto__', { args: [], options: Object.defineProperty(Object.create(null) as object, '__proto__', { value: { type: 'string', default: 'x' }, enumerable: true }) as never }],
  // orivon:locked-global -- a value built for a comparison test, never a page global
  ['__proto__ given as an option with a default', { args: ['--__proto__=1'], options: Object.defineProperty(Object.create(null) as object, '__proto__', { value: { type: 'string', default: 'x' }, enumerable: true }) as never, strict: false }],
  ['a default beside tokens', { args: ['--a=1'], tokens: true, options: { a: str, b: { type: 'string', default: 'x' } } }],
  ['a falsy default', { args: [], options: { a: { type: 'string', default: '' }, b: { type: 'boolean', default: false } } }],
  ['negation', { args: ['--no-foo'], options: { foo: bool }, allowNegative: true }],
  ['negation of a multiple option', { args: ['--no-foo', '--foo'], options: { foo: { type: 'boolean', multiple: true } }, allowNegative: true }],
  ['negation of a string option', { args: ['--no-foo'], options: { foo: str }, allowNegative: true }],
  ['negation of an unknown option', { args: ['--no-bar'], options: { foo: bool }, allowNegative: true }],
  ['negation with a value', { args: ['--no-foo=1'], options: { foo: bool }, allowNegative: true }],
  ['negation of a declared no- option', { args: ['--no-foo'], options: { 'no-foo': bool }, allowNegative: true }],
  ['negation in loose mode', { args: ['--no-foo', '--no-bar=1'], strict: false, allowNegative: true }],
  ['negation not allowed', { args: ['--no-foo'], options: { foo: bool } }],
  ['negation and a default', { args: ['--no-foo'], options: { foo: { type: 'boolean', default: true } }, allowNegative: true }],
  ['tokens of everything', { args: ['-ab', '--foo=1', 'x', '--', '--y'], tokens: true, options: { a: bool, b: bool, foo: str }, allowPositionals: true }],
  ['tokens of a string option after a space', { args: ['-f', 'v', '--foo', 'w'], tokens: true, options: { foo: { type: 'string', short: 'f' } } }],
  ['tokens of a short value', { args: ['-fv'], tokens: true, options: { foo: { type: 'string', short: 'f' } } }],
  ['tokens of a negation', { args: ['--no-foo'], tokens: true, options: { foo: bool }, allowNegative: true }],
  ['tokens off', { args: ['-a'], tokens: false, options: { a: bool } }],
  ['a missing string value in loose mode', { args: ['--foo'], options: { foo: str }, strict: false, tokens: true }],
  ['a value that looks like an option, loose', { args: ['--foo', '--bar'], options: { foo: str }, strict: false }],
  ['a value that looks like a short option, loose', { args: ['--foo', '-b'], options: { foo: str }, strict: false }],
  ['a value that is a dash', { args: ['--foo', '-'], options: { foo: str } }],
  ['a value that is a dash dash', { args: ['--foo', '--'], options: { foo: str } }],
  ['a value that is a negative number', { args: ['--foo', '-1'], options: { foo: str } }],
  ['a value inline that looks like an option', { args: ['--foo=--bar', '-f-b'], options: { foo: { type: 'string', short: 'f' } } }],
  ['the same short for two options', { args: ['-a'], options: { x: { type: 'boolean', short: 'a' }, y: { type: 'boolean', short: 'a' } } }],
  ['an option named like a short', { args: ['-a', '--a'], options: { a: bool } }],
  ['a group with an unknown member', { args: ['-abc'], options: { a: bool, b: bool } }],
  ['a group with an unknown member in loose mode', { args: ['-abc'], strict: false, tokens: true }],
  ['a unicode argument', { args: ['--naïve=é', '-ñ'], strict: false }],
  ['a multi-code-unit short', { args: ['-😀'], strict: false }],
  ['empty strings', { args: ['', '--', ''], allowPositionals: true }],
  ['an empty option name', { args: ['--=x'], strict: false, tokens: true }],
  ['a long value after a long option name with an equals inside', { args: ['--a=b'], options: { 'a=b': str }, strict: false }],
  ['a hundred options', { args: Array.from({ length: 100 }, (_, i) => `--o${i}=${i}`), strict: false }],
  ['no config', undefined as unknown as Config],
  ['an empty config', {}]
]

const REFUSALS: Array<[string, unknown]> = [
  ['null as the config', null],
  ['a number as the config', 5],
  ['a string as the config', 'abc'],
  ['an array as the config', []],
  ['a function as the config', () => 1],
  ['a number as args', { args: 5 }],
  ['a string as args', { args: 'abc' }],
  ['null as args', { args: null }],
  ['undefined args', { args: undefined }],
  ['an object as args', { args: {} }],
  ['an instance as args', { args: new (class Bag {})() }],
  ['a function as args', { args: function named () {} }],
  ['a string as strict', { args: [], strict: 'x' }],
  ['null as strict', { args: [], strict: null }],
  ['a number as allowPositionals', { args: [], allowPositionals: 1 }],
  ['a string as tokens', { args: [], tokens: 'yes' }],
  ['an array as allowNegative', { args: [], allowNegative: [] }],
  ['a number as options', { args: [], options: 5 }],
  ['null as options', { args: [], options: null }],
  ['an array as options', { args: [], options: [] }],
  ['a string as options', { args: [], options: 'x' }],
  ['a number as an option', { args: [], options: { a: 5 } }],
  ['null as an option', { args: [], options: { a: null } }],
  ['an array as an option', { args: [], options: { a: [] } }],
  ['an option with no type', { args: [], options: { a: {} } }],
  ['an option with a boolean as its type', { args: [], options: { a: { type: true } } }],
  ['an option with an unknown type', { args: [], options: { a: { type: 'number' } } }],
  ['an option with null as its type', { args: [], options: { a: { type: null } } }],
  ['an option with an inherited type', { args: [], options: { a: Object.create({ type: 'string' }) } }],
  ['an option named with a dot', { args: [], options: { 'a.b': 5 } }],
  ['a number as short', { args: [], options: { a: { type: 'string', short: 5 } } }],
  ['null as short', { args: [], options: { a: { type: 'string', short: null } } }],
  ['an undefined short', { args: [], options: { a: { type: 'string', short: undefined } } }],
  ['an empty short', { args: [], options: { a: { type: 'string', short: '' } } }],
  ['a two letter short', { args: [], options: { a: { type: 'string', short: 'ab' } } }],
  ['a short with a quote', { args: [], options: { a: { type: 'string', short: "a'b" } } }],
  ['a short with both quotes', { args: [], options: { a: { type: 'string', short: 'a\'"b' } } }],
  ['a short with both quotes and a backtick', { args: [], options: { a: { type: 'string', short: 'a\'"`b' } } }],
  ['a short with a newline', { args: [], options: { a: { type: 'string', short: 'a\nb' } } }],
  ['a short with control characters and a backslash', { args: [], options: { a: { type: 'string', short: '\x00\x07\t\\\x7f\x9f' } } }],
  ['a short with a lone surrogate', { args: [], options: { a: { type: 'string', short: 'a\ud800' } } }],
  ['a short of a pair of surrogates', { args: [], options: { a: { type: 'string', short: '😀' } } }],
  ['a long short', { args: [], options: { a: { type: 'string', short: 'x'.repeat(200) } } }],
  ['a long short with newlines', { args: [], options: { a: { type: 'string', short: 'ab\n'.repeat(60) } } }],
  ['a short of 77 characters', { args: [], options: { a: { type: 'string', short: 'x'.repeat(77) } } }],
  ['a short of 76 characters', { args: [], options: { a: { type: 'string', short: 'x'.repeat(76) } } }],
  ['a short of 120 characters and a quote', { args: [], options: { a: { type: 'string', short: `${'x'.repeat(119)}'` } } }],
  ['a number as multiple', { args: [], options: { a: { type: 'string', multiple: 1 } } }],
  ['null as multiple', { args: [], options: { a: { type: 'string', multiple: null } } }],
  ['undefined as multiple', { args: [], options: { a: { type: 'string', multiple: undefined } } }],
  ['a number as the default of a string', { args: [], options: { a: { type: 'string', default: 1 } } }],
  ['a boolean as the default of a string', { args: [], options: { a: { type: 'string', default: true } } }],
  ['a string as the default of a boolean', { args: [], options: { a: { type: 'boolean', default: 'x' } } }],
  ['an array as the default of a string', { args: [], options: { a: { type: 'string', default: ['x'] } } }],
  ['a string as the default of a multiple string', { args: [], options: { a: { type: 'string', multiple: true, default: 'x' } } }],
  ['a number inside a default of a multiple string', { args: [], options: { a: { type: 'string', multiple: true, default: ['x', 1] } } }],
  ['a string inside a default of a multiple boolean', { args: [], options: { a: { type: 'boolean', multiple: true, default: [true, 'x'] } } }],
  ['a boolean as the default of a multiple boolean', { args: [], options: { a: { type: 'boolean', multiple: true, default: true } } }],
  ['a null default', { args: [], options: { a: { type: 'string', default: null } } }],
  ['an undefined default', { args: [], options: { a: { type: 'string', default: undefined } } }],
  ['a default checked before the arguments', { args: ['--unknown'], options: { a: { type: 'string', default: 1 } } }],
  ['a long string as args', { args: 'x'.repeat(40) }],
  ['a string with a quote as strict', { args: [], strict: "it's a very long string indeed, longer than 28" }],
  ['a symbol as strict', { args: [], strict: Symbol('s') }],
  ['a bigint as strict', { args: [], strict: 5n }],
  ['negative zero as strict', { args: [], strict: -0 }],
  ['a class as strict', { args: [], strict: class Named {} }],
  ['an unknown short option', { args: ['-x'] }],
  ['an unknown long option', { args: ['--x'] }],
  ['an unknown long option with a value', { args: ['--x=1'] }],
  ['an unknown option, positionals allowed', { args: ['-x'], allowPositionals: true }],
  ['an unknown long option, positionals allowed', { args: ['--x=1'], allowPositionals: true }],
  ['an unknown option in a group', { args: ['-bar'], options: { b: bool, a: bool } }],
  ['an unknown option with a quote', { args: ['--it\'s"x'], allowPositionals: true }],
  ['an unexpected positional', { args: ['x'] }],
  ['an unexpected positional after --', { args: ['--', 'x'] }],
  ['an unexpected positional with a quote', { args: ["it's"] }],
  ['a string option with no value', { args: ['--foo'], options: { foo: str } }],
  ['a short string option with no value', { args: ['-f'], options: { foo: { type: 'string', short: 'f' } } }],
  ['a short string option with no value, no alias', { args: ['-f'], options: { f: str } }],
  ['a string option last in a group, no value', { args: ['-af'], options: { a: bool, f: str } }],
  ['a boolean option with a value', { args: ['--foo=bar'], options: { foo: bool } }],
  ['a short boolean option with a value', { args: ['-f=bar'], options: { f: bool } }],
  ['a boolean option with an empty value', { args: ['--foo='], options: { foo: bool } }],
  ['a string option followed by an option', { args: ['--foo', '--bar'], options: { foo: str, bar: bool } }],
  ['a string option followed by a short option', { args: ['-f', '-b'], options: { f: str, b: bool } }],
  ['a short string option with an alias followed by an option', { args: ['-f', '-b'], options: { foo: { type: 'string', short: 'f' }, b: bool } }],
  ['a string option followed by a negative number', { args: ['--foo', '-1'], options: { foo: str } }],
  ['a string option followed by a double dash', { args: ['--foo', '--'], options: { foo: str } }],
  ['a string option with an option-like inline value in a group', { args: ['-bf', '-x'], options: { b: bool, f: str } }],
  ['an unknown option in a long list', { args: ['--a', '--b', '--c', '--d'], options: { a: bool, b: bool } }]
]

describe('parseArgs against Node', () => {
  it.each(USAGE)('usage: %s', (_label, config) => { sameAsNode(config) })
  it.each(REFUSALS)('refusal: %s', (_label, config) => { sameAsNode(config as Config) })
})

describe('parseArgs over drawn argument lists', () => {
  /** The same seed always draws the same numbers. */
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

  const WORDS = [
    '-a', '-b', '-f', '-x', '-ab', '-ba', '-af', '-fa', '-bfa', '-fFILE', '-aFILE', '-f=1', '-', '--', '---', '--=x',
    '--foo', '--foo=bar', '--foo=', '--foo=--', '--bar', '--bar=1', '--no-foo', '--no-bar', '--no-baz', '--baz', '--baz=x',
    '-1', '-0', '--x=-y', '-f-x', 'value', 'a b', 'ünï', '', '--__proto__', '--constructor=1'
  ]
  const CONFIGS: Array<{ name: string, config: Omit<NonNullable<Config>, 'args'> }> = [
    { name: 'none', config: {} },
    { name: 'loose', config: { strict: false } },
    { name: 'loose, tokens', config: { strict: false, tokens: true } },
    { name: 'booleans', config: { options: { a: bool, b: bool, foo: bool }, allowPositionals: true } },
    { name: 'strings', config: { options: { f: { type: 'string', short: 'f' }, foo: str, bar: { type: 'string', multiple: true } }, allowPositionals: true, tokens: true } },
    { name: 'mixed with aliases', config: { options: { alpha: { type: 'boolean', short: 'a' }, beta: { type: 'boolean', short: 'b', multiple: true }, file: { type: 'string', short: 'f', default: 'dflt' }, foo: bool }, allowPositionals: true } },
    { name: 'negation', config: { options: { foo: bool, bar: { type: 'boolean', multiple: true, default: [true] }, baz: str }, allowNegative: true, allowPositionals: true, tokens: true } },
    { name: 'negation, loose', config: { strict: false, allowNegative: true, tokens: true } }
  ]

  it('answers as Node does for 1,500 drawn argument lists', () => {
    const random = seeded(20241119)
    const wrong: string[] = []
    let refused = 0
    for (let n = 0; n < 1500; n++) {
      const { name, config } = CONFIGS[Math.floor(random() * CONFIGS.length)]!
      const args = Array.from({ length: Math.floor(random() * 6) }, () => WORDS[Math.floor(random() * WORDS.length)]!)
      const shim = outcomeOf(() => parseArgs({ ...config, args }))
      const node = outcomeOf(() => nodeParseArgs({ ...config, args } as Parameters<typeof nodeParseArgs>[0]))
      if (node.thrown !== undefined) refused++
      let same = JSON.stringify(shim.thrown) === JSON.stringify(node.thrown)
      if (same && node.result !== undefined) {
        try { expect(shim.result).toStrictEqual(node.result); expect(shapeOf(shim)).toEqual(shapeOf(node)) } catch { same = false }
      }
      if (!same) wrong.push(`${name} ${JSON.stringify(args)}: node ${JSON.stringify(node)}, shim ${JSON.stringify(shim)}`)
    }
    expect(wrong).toEqual([])
    // Both answers must be reached often, or agreeing with Node would prove little.
    expect(refused).toBeGreaterThan(200)
    expect(refused).toBeLessThan(1300)
  })
})

describe('parseArgs reads the process as Node does when it is given no args', () => {
  const held = { argv: process.argv, execArgv: process.execArgv }
  afterEach(() => { process.argv = held.argv; process.execArgv = held.execArgv })

  it.each([
    ['a script', ['node', 'script.js', '--foo', 'x'], []],
    ['node -e', ['node', '--foo', 'x'], ['-e', '0']],
    ['node --eval', ['node', '--foo', 'x'], ['--eval', '0']],
    ['node -p', ['node', '--foo', 'x'], ['-p', '0']],
    ['node --print', ['node', '--foo', 'x'], ['--print', '0']],
    ['no arguments at all', [], []],
    ['only the executable', ['node'], []]
  ])('%s', (_label, argv, execArgv) => {
    process.argv = argv as string[]
    process.execArgv = execArgv as string[]
    for (const config of [{ strict: false }, { strict: false, tokens: true }, { options: { foo: str }, allowPositionals: true }] as Config[]) {
      sameAsNode(config)
    }
  })
})

describe('the shape of parseArgs', () => {
  it('is an arrow function of no arguments, named parseArgs, as Node\'s is', () => {
    expect(parseArgs.length).toBe(nodeParseArgs.length)
    expect(parseArgs.name).toBe('parseArgs')
    expect('prototype' in parseArgs).toBe('prototype' in nodeParseArgs)
    expect(() => Reflect.construct(parseArgs, [])).toThrow(TypeError)
  })

  it('is the util module\'s member, on its default export and as a named one', () => {
    expect(utilParseArgs).toBe(parseArgs)
    expect(util.parseArgs).toBe(parseArgs)
  })

  it('answers a call with no config as one with an empty config', () => {
    expect(parseArgs()).toStrictEqual(nodeParseArgs())
    expect(Object.getPrototypeOf(parseArgs().values)).toBe(null)
  })

  it('keeps __proto__ out of the values and does not pollute Object.prototype', () => {
    const { values } = parseArgs({ args: ['--__proto__=1', '--__proto__'], strict: false })
    expect(Object.keys(values)).toEqual([])
    expect(({} as Record<string, unknown>)['1']).toBeUndefined()
    expect(Object.getPrototypeOf(values)).toBe(null)
  })

  it('does not change the config or its args', () => {
    const args = ['-ab', '--foo=1', 'x']
    const config = { args, options: { a: bool, b: bool, foo: str }, allowPositionals: true }
    parseArgs(config)
    expect(args).toEqual(['-ab', '--foo=1', 'x'])
    expect(config.options.foo).toEqual({ type: 'string' })
  })
})
