// `Console` against Node 24.11.1's own `Console` beside it: every method's text on stdout and on stderr, the warnings it
// emits, the clock it reads, the shape of a console and of its prototype, the errors its options raise. Only what Node's
// Console cannot be asked to do (a stream with no event methods, a Map iterator's entries, a stack) is held to written-out
// answers.

import { Console as NodeConsole } from 'node:console'
import { EventEmitter } from 'node:events'
import { Writable } from 'node:stream'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Console } from '../console-class.js'
import { cliTable } from '../console-table.js'
import { formatTime } from '../console-time.js'
import { subscribe, unsubscribe } from '../diagnostics-channel.js'

type AnyConsole = Console | InstanceType<typeof NodeConsole>
type Make = (out: Writable, err: Writable) => object
type Ctor = new (...args: any[]) => any

interface StreamOptions { isTTY?: boolean, colorDepth?: number }

/** A writable that keeps what it is given, real enough for Node's own Console (it listens for stream errors). */
function sink (options: StreamOptions = {}): Writable & { text: () => string } {
  const chunks: string[] = []
  const stream = new Writable({ write (chunk: Buffer, _encoding, done) { chunks.push(chunk.toString()); done() } })
  if (options.isTTY === true) Object.assign(stream, { isTTY: true, getColorDepth: () => options.colorDepth ?? 8 })
  return Object.assign(stream, { text: () => chunks.join('') })
}

/** A clock for `process.hrtime`, which both consoles read when they run. */
function clock (): { advance: (ms: number) => void } {
  let now = 0
  const split = (ms: number): [number, number] => [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)]
  vi.spyOn(process, 'hrtime').mockImplementation(((previous?: [number, number]) => {
    const [seconds, nanos] = split(now)
    if (previous === undefined) return [seconds, nanos]
    let ds = seconds - previous[0]
    let dn = nanos - previous[1]
    if (dn < 0) { ds -= 1; dn += 1e9 }
    return [ds, dn]
  }) as never)
  return { advance: (ms) => { now += ms } }
}

interface Written { out: string, err: string, warnings: unknown[][] }

/** What a console writes to `stdout` and to `stderr` for `scenario`, for ours and for Node's. */
function both (scenario: (console: AnyConsole, advance: (ms: number) => void) => void, make: Make = (out, err) => ({ stdout: out, stderr: err })): [Written, Written] {
  const run = (Class: Ctor): Written => {
    const warnings: unknown[][] = []
    vi.spyOn(process, 'emitWarning').mockImplementation(((...args: unknown[]) => { warnings.push(args) }) as never)
    const { advance } = clock()
    const out = sink()
    const err = sink()
    try {
      scenario(new Class(make(out, err)), advance)
    } finally { vi.restoreAllMocks() }
    return { out: out.text(), err: err.text(), warnings }
  }
  return [run(Console as never), run(NodeConsole as never)]
}

/** The error a call throws, as the three things a program reads of it. */
function thrown (build: () => unknown): unknown {
  try { build() } catch (error) { return { name: (error as Error).name, code: (error as { code?: string }).code, message: (error as Error).message } }
  return 'no error'
}

afterEach(() => { vi.restoreAllMocks() })

describe('Console, the methods', () => {
  const data = { a: 1, b: 'two', c: [1, 2, { d: 3 }], e: new Map([['k', { v: 1 }]]), f: new Set([1, 'x']), g: null, h: undefined, i: () => {}, j: Symbol('s'), k: 10n }

  it.each([
    ['log, info, debug and dirxml write to stdout, warn and error to stderr', (c: AnyConsole) => { c.log('a %s', 'b', 1); c.info({ x: [1, 2] }); c.debug('d'); c.dirxml('x', { y: 1 }); c.warn('w'); c.error(new Error('e').message, 2) }],
    ['every format specifier', (c: AnyConsole) => { c.log('%s %d %i %f %j %o %O %c %% %x', 'str', '42.5', '42.5', '1.5', { j: 1 }, { o: [1] }, { O: new Map([[1, 2]]) }, 'css', 'extra'); c.error('%s', data) }],
    ['objects of every kind', (c: AnyConsole) => { c.log(data); c.error(data); c.log(new Map([[{ a: 1 }, new Set([1])]]), [1, , 3], new Date(0), /re/g, 12345678901234567890n, -0, 'a\nb') }],
    ['a long value breaks the line at 80 columns, and a deep one at depth 2', (c: AnyConsole) => { c.log({ a: 'x'.repeat(60), b: 'y'.repeat(60), c: { d: { e: { f: { g: 1 } } } } }); c.log(Array.from({ length: 120 }, (_, i) => i)) }],
    ['dir inspects with the options it is given, and never calls inspect.custom', (c: AnyConsole) => { c.dir({ a: { b: { c: {} } } }, { depth: 0 }); c.dir({ plain: 1, list: [1, 2], [inspect.custom]: () => 'custom' }); c.dir('s', { colors: true }); c.dir(data, { showHidden: true, compact: false }) }],
    ['group indents every line, including the lines of a multi-line message, until groupEnd', (c: AnyConsole) => { c.group('outer'); c.log('a\nb'); c.group(); c.error('deep'); c.groupEnd(); c.groupCollapsed('c'); c.groupEnd(); c.groupEnd(); c.groupEnd(); c.log('flat'); c.group('%s', 'fmt', { o: 1 }); c.table([1]); c.groupEnd() }],
    ['count and countReset, and the warning for a label that is not there', (c: AnyConsole) => { c.count(); c.count(); c.count('x'); c.count(5 as never); c.countReset(); c.count(); c.countReset('never'); c.countReset(5 as never); c.count(undefined); c.count(null as never) }],
    ['assert prints only a failed assertion, with or without a message', (c: AnyConsole) => { c.assert(true, 'no'); c.assert(false); c.assert(false, 'bad %s', 'thing'); (c.assert as (...args: unknown[]) => void)(0, { a: 1 }); (c.assert as (...args: unknown[]) => void)(null, 1, 2); c.assert(undefined, '') }],
    ['a method works detached from its console', (c: AnyConsole) => { const { log, group, groupEnd, count } = c; group('g'); log('detached'); count(); groupEnd() }],
    ['clear does nothing on a stream that is no terminal', (c: AnyConsole) => { c.clear(); c.log('after') }]
  ])('%s, as Node\'s does', (_name, scenario) => {
    const [mine, node] = both(scenario)
    expect(mine).toEqual(node)
    expect(mine.out + mine.err).not.toBe('')
  })

  it('a repeated time, a missing label and a label that is not a string are the warnings and lines Node writes', () => {
    const [mine, node] = both((c, advance) => {
      c.time(); c.time(); advance(12.5); c.timeLog(); c.timeLog('default', 'a', { b: 2 }); c.timeEnd(); c.timeEnd(); c.timeLog('missing'); c.time('t'); (c.timeEnd as (...args: unknown[]) => void)('t', 'ignored'); c.time(5 as never); c.timeEnd('5')
    })
    expect(mine).toEqual(node)
    expect(mine.warnings).toEqual([["Label 'default' already exists for console.time()"], ["No such label 'default' for console.timeEnd()"], ["No such label 'missing' for console.timeLog()"]])
    expect(mine.out).toBe('default: 12.5ms\ndefault: 12.5ms a { b: 2 }\ndefault: 12.5ms\nt: 0ms\n5: 0ms\n')
  })

  it.each([0, 0.0004, 0.5, 1.2345, 999.9996, 1000, 1500, 12345.6789, 59999.9996, 60000, 61500, 125250.5, 3599999.9996, 3600000, 3723456.789, 90061001.5, 360000000.25])('formats %s milliseconds as Node does', (elapsed) => {
    const [mine, node] = both((c, advance) => { c.time('t'); advance(elapsed); c.timeEnd('t') })
    expect(mine.out).toBe(node.out)
    expect(formatTime(elapsed)).toBe(node.out.replace(/^t: /, '').trimEnd())
  })

  it('a Symbol label throws, as the coercion of a label does in Node', () => {
    const message = (Class: Ctor): unknown => thrown(() => { new Class(sink()).time(Symbol('s')) })
    expect(message(Console as never)).toEqual(message(NodeConsole as never))
    expect(message(Console as never)).toMatchObject({ name: 'TypeError', message: expect.stringMatching(/Symbol/) })
  })

  it('trace prints Trace, the formatted message, and the stack beneath it', () => {
    const lines = (Class: Ctor): string[] => {
      const err = sink()
      new Class({ stdout: sink(), stderr: err }).trace('where %s', 'here', { a: 1 })
      return err.text().trimEnd().split('\n')
    }
    const [mine, node] = [lines(Console as never), lines(NodeConsole as never)]
    expect(mine[0]).toBe(node[0])
    expect(mine[0]).toBe('Trace: where here { a: 1 }')
    expect(mine.slice(1).length).toBeGreaterThan(0)
    expect(mine.slice(1).every((line) => /^\s+at /.test(line))).toBe(true)
    expect(mine.slice(1).join('\n')).not.toMatch(/at trace /)
    const bare = (Class: Ctor): string => {
      const none = sink()
      new Class({ stdout: sink(), stderr: none }).trace()
      return none.text().split('\n')[0]!
    }
    expect(bare(Console as never)).toBe(bare(NodeConsole as never))
  })
})

describe('Console, the options', () => {
  const nested = { a: { b: { c: { d: 1 } } }, list: [1, 'two', null, undefined], map: new Map([['k', 1]]) }
  const tty = (colorDepth: number): Make => (out, err) => ({ stdout: Object.assign(out, { isTTY: true, getColorDepth: () => colorDepth }), stderr: Object.assign(err, { isTTY: true, getColorDepth: () => colorDepth }) })

  it.each([
    ['colorMode true', { colorMode: true }],
    ['colorMode false', { colorMode: false }],
    ['colorMode auto', { colorMode: 'auto' }],
    ['inspectOptions for both streams', { inspectOptions: { depth: 0, compact: false } }],
    ['inspectOptions with colors, and no colorMode', { inspectOptions: { colors: true, breakLength: 40 } }],
    ['groupIndentation 4', { groupIndentation: 4 }],
    ['groupIndentation 0', { groupIndentation: 0 }],
    ['groupIndentation 1000', { groupIndentation: 1000 }]
  ])('%s', (_name, options) => {
    const scenario = (c: AnyConsole): void => { c.log(nested, '%o', nested); c.error(nested); c.dir(nested); c.group('g'); c.log('in', { a: 1 }); c.table([{ a: 1, b: { c: 2 } }]); c.groupEnd() }
    const [mine, node] = both(scenario, (out, err) => ({ stdout: out, stderr: err, ...options }))
    expect(mine).toEqual(node)
    expect(mine.out).not.toBe('')
  })

  it('colours what a terminal stream would take, by its colour depth, when colorMode is auto', () => {
    const scenario = (c: AnyConsole): void => { c.log(nested, 'plain', 5); c.error({ e: true }) }
    for (const depth of [1, 4, 8, 24]) {
      const [mine, node] = both(scenario, tty(depth))
      expect(mine).toEqual(node)
      if (process.env.FORCE_COLOR === undefined) expect(mine.out.includes('\u001b[')).toBe(depth > 2)
    }
  })

  it('takes a Map of inspect options per stream, and colours the one that does not say', () => {
    const scenario = (c: AnyConsole): void => { c.log(nested); c.error(nested) }
    const maps: Make = (out, err) => ({ stdout: out, stderr: err, inspectOptions: new Map([[out, { depth: 0 }], [err, { compact: false, colors: true }]]) })
    const [mine, node] = both(scenario, maps)
    expect(mine).toEqual(node)
    expect(mine.err.includes('\u001b[')).toBe(true)
  })

  it('writes the colour it chose into the options object it was given, as Node does', () => {
    const options = {}
    new Console({ stdout: sink(), inspectOptions: options }).log('x')
    const theirs = {}
    new NodeConsole({ stdout: sink(), inspectOptions: theirs }).log('x')
    expect(Object.keys(options)).toEqual(Object.keys(theirs))
    expect(options).toEqual(theirs)
    expect(Object.keys(options)).toEqual(['colors'])
  })

  it('takes the positional form, (stdout, stderr, ignoreErrors)', () => {
    const [out, err] = [sink(), sink()]
    const positional = new Console(out, err)
    positional.log('o')
    positional.error('e')
    expect([out.text(), err.text()]).toEqual(['o\n', 'e\n'])
    const failing = Object.assign(new EventEmitter(), { write: () => { throw new Error('closed') } })
    expect(() => { new Console(failing, failing, false).log('x') }).toThrow('closed')
    expect(() => { new Console(failing, failing).log('x') }).not.toThrow()
  })
})

describe('Console, the errors of a stream', () => {
  const emitter = (write: (chunk: string, callback?: (error?: Error | null) => void) => unknown): EventEmitter & { write: typeof write } => Object.assign(new EventEmitter(), { write })

  it('ignores a stream that throws, and lets it through when ignoreErrors is false, as Node does', () => {
    const throwing = (): EventEmitter => emitter(() => { throw new Error('closed') })
    for (const Class of [Console, NodeConsole] as unknown as Ctor[]) {
      expect(() => { new Class({ stdout: throwing() }).log('x') }).not.toThrow()
      expect(() => { new Class({ stdout: throwing(), ignoreErrors: false }).log('x') }).toThrow('closed')
    }
  })

  it('removes the listener it adds, and leaves the stream\'s own', () => {
    const stream = emitter((_chunk, callback) => { callback?.(null) })
    new Console({ stdout: stream }).log('x')
    expect(stream.listenerCount('error')).toBe(0)
    const own = (): void => {}
    stream.on('error', own)
    new Console({ stdout: stream }).log('x')
    expect(stream.listeners('error')).toEqual([own])
  })

  it('an error the stream reports later through its callback finds a listener, so it is not an uncaught one', async () => {
    const stream = emitter((_chunk, callback) => { queueMicrotask(() => { callback?.(new Error('later')) }) })
    new Console({ stdout: stream }).log('x')
    await Promise.resolve()
    expect(stream.listenerCount('error')).toBe(1)
    expect(() => stream.emit('error', new Error('later'))).not.toThrow()
    expect(stream.listenerCount('error')).toBe(0)
  })

  it('looks the stream\'s write up when it writes', () => {
    const out = sink()
    const console = new Console({ stdout: out })
    const seen: string[] = []
    out.write = ((chunk: string) => { seen.push(chunk); return true }) as typeof out.write
    console.log('patched')
    expect(seen).toEqual(['patched\n'])
  })

  it('writes errors to stdout when it has no stderr', () => {
    const out = sink()
    new Console(out).error('both')
    expect(out.text()).toBe('both\n')
  })

  it('writes to a stream that has no event methods, a bare { write } or the page\'s process.stdout, where Node throws', () => {
    const chunks: string[] = []
    const bare = { write: (chunk: string) => { chunks.push(chunk) } }
    new Console(bare).log('to a stream')
    new Console({ stdout: bare, stderr: bare }).error('and again')
    expect(chunks).toEqual(['to a stream\n', 'and again\n'])
    expect(() => { new NodeConsole(bare as never).log('x') }).toThrow(/removeListener/)
    const failing = { write: () => { throw new Error('closed') } }
    expect(() => { new Console(failing).log('x') }).not.toThrow()
    expect(() => { new Console({ stdout: failing, ignoreErrors: false }).log('x') }).toThrow('closed')
  })

  it('clear writes the escape codes that move to the top and clear below, on a terminal that is not dumb', () => {
    const was = process.env.TERM
    process.env.TERM = 'xterm'
    try {
      const terminal: Make = (out, err) => ({ stdout: Object.assign(out, { isTTY: true }), stderr: err })
      const [mine, node] = both((c) => { c.clear(); c.log('after') }, terminal)
      expect(mine).toEqual(node)
      expect(mine.out).toBe('\u001b[1;1H\u001b[0Jafter\n')
      process.env.TERM = 'dumb'
      const dumb = both((c) => { c.clear() }, terminal)
      expect(dumb[0]).toEqual(dumb[1])
      expect(dumb[0].out).toBe('')
    } finally {
      if (was === undefined) delete process.env.TERM
      else process.env.TERM = was
    }
  })
})

describe('Console.table', () => {
  const people = [{ name: 'Ada', age: 36, tags: ['math', 'engines', 'poetry', 'extra'] }, { name: 'Alan', age: 41, nested: { a: 1, b: 2, c: 3 } }, { age: 7 }]

  it.each<[string, unknown, string[]?]>([
    ['an array of objects', people],
    ['an array of objects and a column list', people, ['name', 'missing']],
    ['an object of objects', { first: { a: 1 }, second: { b: 2 }, 3: { c: 3 }, 1: { d: 4 } }],
    ['an array of primitives', [1, 'two', null, undefined, true, 10n, Symbol('s')]],
    ['primitives and objects mixed', [1, { a: 1 }, 'x', { b: 2 }]],
    ['primitives with a column list', [1, { a: 1 }, 'x'], ['a']],
    ['an array of arrays', [[1, 2], [3, 4, 5]]],
    ['a Map', new Map<unknown, unknown>([['k', 1], [{ o: 1 }, { v: 2 }], [3, [4]]])],
    ['a Set', new Set<unknown>([1, 'two', { three: 3 }])],
    ['an empty array', []],
    ['an empty object', {}],
    ['an empty Map', new Map()],
    ['a sparse array', Object.assign([], { 0: { a: 1 }, 3: { a: 4 } })],
    ['a typed array', new Uint8Array([1, 2, 3])],
    ['a Buffer', Buffer.from('ab')],
    ['wide characters and emoji', [{ cjk: '日本語', emoji: '😀😀', mixed: 'aé日' }, { cjk: 'x' }]],
    ['strings holding escapes and quotes', [{ s: "it's", t: 'a\nb', u: '"q"' }]],
    ['an object of functions and classes', { fn: function named () {}, arrow: () => {}, klass: class K {} }],
    ['a function with properties', [Object.assign(() => {}, { p: 1 })]],
    ['an object with a null prototype', [Object.assign(Object.create(null) as object, { a: 1 })]],
    ['a value that is no object', 'plain'],
    ['null', null],
    ['a number', 5]
  ])('draws %s as Node does', (_name, input, properties) => {
    const [mine, node] = both((c) => { (c.table as (a: unknown, b?: unknown) => void)(input, properties) })
    expect(mine).toEqual(node)
    expect(mine.out).not.toBe('')
  })

  it('draws with colours when the console colours, a grid of coloured cells', () => {
    const [mine, node] = both((c) => { c.table(people) }, (out, err) => ({ stdout: out, stderr: err, colorMode: true }))
    expect(mine).toEqual(node)
    expect(mine.out.includes('\u001b[')).toBe(true)
  })

  it('refuses properties that are not an array, and prints a primitive as log does', () => {
    const caught = (Class: Ctor): unknown => thrown(() => { new Class(sink()).table([], 'a') })
    expect(caught(Console as never)).toEqual(caught(NodeConsole as never))
    expect(caught(Console as never)).toMatchObject({ code: 'ERR_INVALID_ARG_TYPE' })
    const out = sink()
    new Console({ stdout: out }).table('plain')
    expect(out.text()).toBe('plain\n')
  })

  it('draws a Map or Set iterator as a table with no rows: its entries cannot be read without consuming it', () => {
    const out = sink()
    const iterator = new Map([['k', 1]]).entries()
    new Console({ stdout: out }).table(iterator)
    expect(out.text()).toBe(['┌───────────────────┬────────┐', '│ (iteration index) │ Values │', '├───────────────────┼────────┤', '└───────────────────┴────────┘', ''].join('\n'))
    expect([...iterator]).toEqual([['k', 1]])
  })

  it('cliTable pads each column to the widest cell by columns on screen, left-aligned, and fills a missing cell', () => {
    expect(cliTable(['(index)', 'a'], [['0', '1'], ['x']])).toBe([
      '┌─────────┬───┐',
      '│ (index) │ a │',
      '├─────────┼───┤',
      '│ 0       │ x │',
      '│ 1       │   │',
      '└─────────┴───┘'
    ].join('\n'))
    expect(cliTable(['日本'], [['a', '日本語']])).toBe(['┌────────┐', '│ 日本   │', '├────────┤', '│ a      │', '│ 日本語 │', '└────────┘'].join('\n'))
  })
})

describe('Console, the shape', () => {
  const [mine, node] = [new Console(sink()), new NodeConsole(sink())]
  type Member = { name: string, length: number }
  const methodsOf = (instance: AnyConsole): Array<[string, string, number]> => Object.keys(instance).map((key) => [key, (instance as unknown as Record<string, Member>)[key]!.name, (instance as unknown as Record<string, Member>)[key]!.length])

  it('has the same own properties, in the same order, with the same attributes as Node\'s', () => {
    expect(Object.keys(mine)).toEqual(Object.keys(node))
    expect(Object.getOwnPropertyNames(mine)).toEqual(Object.getOwnPropertyNames(node))
    expect(Reflect.ownKeys(mine).filter((key) => typeof key === 'symbol').map(String)).toEqual(Reflect.ownKeys(node).filter((key) => typeof key === 'symbol').map(String))
    for (const key of Object.getOwnPropertyNames(node)) {
      const [a, b] = [Object.getOwnPropertyDescriptor(mine, key)!, Object.getOwnPropertyDescriptor(node, key)!]
      expect([key, a.enumerable, a.writable, a.configurable]).toEqual([key, b.enumerable, b.writable, b.configurable])
    }
    expect(methodsOf(mine)).toEqual(methodsOf(node))
    expect(Object.prototype.toString.call(mine)).toBe('[object console]')
    expect(Object.getOwnPropertyDescriptor(mine, Symbol.toStringTag)).toEqual(Object.getOwnPropertyDescriptor(node, Symbol.toStringTag))
    expect(mine._times.size).toBe(0)
    expect(inspect(mine)).toBe(inspect(node))
  })

  it('keeps its methods on the prototype, named and counted as Node\'s are, and dirxml and groupCollapsed are log and group', () => {
    expect(Object.getOwnPropertyNames(Console.prototype)).toEqual(Object.getOwnPropertyNames(NodeConsole.prototype))
    for (const key of Object.keys(NodeConsole.prototype)) {
      const [a, b] = [(Console.prototype as unknown as Record<string, Member>)[key]!, (NodeConsole.prototype as unknown as Record<string, Member>)[key]!]
      expect([key, a.name, a.length]).toEqual([key, b.name, b.length])
      expect(Object.getOwnPropertyDescriptor(Console.prototype, key)).toMatchObject({ enumerable: true, writable: true, configurable: true })
    }
    expect(Console.prototype.dirxml).toBe(Console.prototype.log)
    expect(Console.prototype.groupCollapsed).toBe(Console.prototype.group)
    expect(Console.prototype.constructor).toBe(Console)
    expect(Reflect.ownKeys(Console.prototype).filter((key) => typeof key === 'symbol').map(String)).toEqual(expect.arrayContaining(['Symbol(kWriteToConsole)', 'Symbol(kGetInspectOptions)', 'Symbol(kFormatForStdout)', 'Symbol(kFormatForStderr)', 'Symbol(kBindProperties)', 'Symbol(kBindStreamsEager)']))
  })

  it('is a function named Console of length 1, whose own properties are Node\'s and which answers instanceof by a brand', () => {
    expect([Console.name, Console.length, typeof Console]).toEqual([NodeConsole.name, NodeConsole.length, 'function'])
    expect(Object.getOwnPropertyNames(Console)).toEqual(Object.getOwnPropertyNames(NodeConsole))
    const [a, b] = [Object.getOwnPropertyDescriptor(Console, Symbol.hasInstance)!, Object.getOwnPropertyDescriptor(NodeConsole, Symbol.hasInstance)!]
    expect([a.writable, a.enumerable, a.configurable]).toEqual([b.writable, b.enumerable, b.configurable])
    expect(mine instanceof Console).toBe(true)
    expect(({}) instanceof Console).toBe(false)
    expect(globalThis.console instanceof Console).toBe(true)
    expect(new NodeConsole(sink()) instanceof Console).toBe(false)
    expect(Console[Symbol.hasInstance](5)).toBeUndefined()
    expect(() => Console[Symbol.hasInstance](null)).toThrow(TypeError)
    const brand = Object.getOwnPropertySymbols(mine).find((symbol) => String(symbol) === 'Symbol(kIsConsole)')!
    expect(Console[Symbol.hasInstance]({ [brand]: true })).toBe(true)
  })

  it('is called with or without new, and by Reflect.construct, and a call is never made on the this it is given', () => {
    const out = sink()
    const called = (Console as unknown as (options: object) => AnyConsole)({ stdout: out })
    expect(called).toBeInstanceOf(Console)
    expect(Object.getPrototypeOf(called)).toBe(Console.prototype)
    const given = {}
    const result = (Console as unknown as { call: (self: object, options: object) => object }).call(given, { stdout: out })
    expect(result).not.toBe(given)
    expect(Object.keys(given)).toEqual([])
    expect(Reflect.construct(Console, [{ stdout: out }])).toBeInstanceOf(Console)
    called.log('via call')
    expect(out.text()).toBe('via call\n')
  })

  it('can be extended: a method overridden on the subclass is the one the others call', () => {
    const run = (Base: Ctor): string => {
      class Sub extends Base { log (...args: unknown[]): void { super.log('SUB', ...args) } }
      const out = sink()
      const sub = new Sub({ stdout: out })
      sub.log('hi')
      sub.count()
      sub.group('g')
      sub.info('i')
      sub.timeLog('none')
      sub.assert(false, 'x')
      expect(sub).toBeInstanceOf(Sub)
      expect(sub).toBeInstanceOf(Base)
      return out.text()
    }
    expect(run(Console as never)).toBe(run(NodeConsole as never))
  })
})

describe('Console, the errors of its arguments', () => {
  const stream = (): Writable => sink()
  const cases: Array<[string, (C: Ctor) => unknown]> = [
    ['no argument', (C) => new C()],
    ['null', (C) => new C(null)],
    ['an empty object', (C) => new C({})],
    ['a string', (C) => new C('x')],
    ['a number', (C) => new C(5)],
    ['stdout with no write', (C) => new C({ stdout: {} })],
    ['stderr with no write', (C) => new C({ stdout: stream(), stderr: {} })],
    ['colorMode "yes"', (C) => new C({ stdout: stream(), colorMode: 'yes' })],
    ['colorMode 1', (C) => new C({ stdout: stream(), colorMode: 1 })],
    ['colorMode null', (C) => new C({ stdout: stream(), colorMode: null })],
    ['groupIndentation "a"', (C) => new C({ stdout: stream(), groupIndentation: 'a' })],
    ['groupIndentation -1', (C) => new C({ stdout: stream(), groupIndentation: -1 })],
    ['groupIndentation 1001', (C) => new C({ stdout: stream(), groupIndentation: 1001 })],
    ['groupIndentation 1.5', (C) => new C({ stdout: stream(), groupIndentation: 1.5 })],
    ['groupIndentation null', (C) => new C({ stdout: stream(), groupIndentation: null })],
    ['inspectOptions a string', (C) => new C({ stdout: stream(), inspectOptions: 'x' })],
    ['inspectOptions null', (C) => new C({ stdout: stream(), inspectOptions: null })],
    ['inspectOptions an array', (C) => new C({ stdout: stream(), inspectOptions: [] })],
    ['inspectOptions with colors beside colorMode', (C) => new C({ stdout: stream(), inspectOptions: { colors: true }, colorMode: 'auto' })],
    ['a Map of inspectOptions with colors beside colorMode', (C) => new C({ stdout: stream(), inspectOptions: new Map([[1, { colors: true }]]), colorMode: false })]
  ]

  it.each(cases)('%s throws what Node throws', (_name, make) => {
    const mine = thrown(() => make(Console as never))
    expect(mine).not.toBe('no error')
    expect(mine).toEqual(thrown(() => make(NodeConsole as never)))
  })
})

describe('Console, diagnostics_channel', () => {
  it('publishes the arguments of log, info, debug, warn and error to the channel of that name, when something subscribed', () => {
    const seen: Array<[string, unknown]> = []
    const names = ['log', 'info', 'debug', 'warn', 'error'] as const
    const listeners = names.map((name) => { const listener = (message: unknown): void => { seen.push([name, [...(message as unknown[])]]) }; subscribe(`console.${name}`, listener); return [name, listener] as const })
    try {
      const console = new Console({ stdout: sink(), stderr: sink() })
      for (const name of names) console[name]('a', name, 1)
      expect(seen).toEqual(names.map((name) => [name, ['a', name, 1]]))
    } finally {
      for (const [name, listener] of listeners) unsubscribe(`console.${name}`, listener)
    }
  })
})
