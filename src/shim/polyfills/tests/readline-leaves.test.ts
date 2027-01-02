// The pieces of `readline` that need no interface, each run beside Node 24.11.1's own: the cursor and clearing functions on the
// same stream writes, `emitKeypressEvents` on a stream fed every escape sequence of the key table (whole, byte by byte and
// cut at seeded places, with and without the escape timeout), the helpers of readline-utils.ts against Node's internals, and
// the history manager (`ReplHistory`) over seeded operations and over a history file on a real disk.

import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import nodeReadline from 'node:readline'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadShim, unloadShim } from '../../fs/tests/support/shim-on-disk.js'
import { clearLine, clearScreenDown, cursorTo, moveCursor } from '../readline-callbacks.js'
import { emitKeypressEvents } from '../readline-keypress.js'
import { kSawKeyPress } from '../readline-symbols.js'
import { charLengthAt, charLengthLeft, commonPrefix, CSI, reverseString } from '../readline-utils.js'
import { ReplHistory as ShimReplHistoryClass, type ReplHistory as ShimReplHistory, type ReplHistoryContext } from '../readline-history.js'
import { askNodeInternals, NODE_INTERNALS_AVAILABLE } from './support/node-internals.js'

const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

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

/** What a call did: its answer or what it threw, as an app reads an error. */
function outcome (run: () => unknown): unknown {
  try {
    return { returned: run() }
  } catch (error) {
    const { name, code, message } = error as { name: unknown, code: unknown, message: unknown }
    return { threw: { name, code, message } }
  }
}

// ---- cursorTo, moveCursor, clearLine, clearScreenDown -------------------------------------------------------------------

interface Writes {
  readonly writes: Array<[string, string]>
  readonly callbacks: unknown[]
  readonly stream: { write: (data: string, callback?: (error?: Error | null) => void) => boolean }
}

/** A stream that records what it is written and answers `answer` to every write. */
function recorder (answer: boolean): Writes {
  const writes: Array<[string, string]> = []
  const callbacks: unknown[] = []
  return {
    writes,
    callbacks,
    stream: { write (data, callback) { writes.push([data, typeof callback]); if (callback !== undefined) callback(null); return answer } }
  }
}

type Call = (stream: Writes['stream'] | null | undefined, done: (error?: unknown) => void) => unknown[]

const CURSOR_TO: Call[] = [
  (s) => [s, 5], (s) => [s, 5, 6], (s) => [s, 0, 0], (s) => [s, 0], (s) => [s, -3, -4], (s) => [s, 1.5, 2.5], (s) => [s, 1e21, 1],
  (s, done) => [s, 5, undefined, done], (s, done) => [s, 5, 6, done], (s, done) => [s, 5, done], (s, done) => [s, 'a', done],
  () => [null, 3], (_s, done) => [undefined, 3, 4, done], (_s, done) => [null, 3, done], () => [undefined, 'a', 'b'],
  (s) => [s, 'a'], (s) => [s, 'a', 'b'], (s) => [s, undefined, undefined], (s) => [s, undefined, 5], (s) => [s, null, 5], (s, done) => [s, undefined, 5, done],
  (s) => [s, NaN], (s) => [s, 1, NaN], (s) => [s, NaN, NaN], (s) => [s, '5', 6], (s) => [s, 5, '6'], (s) => [s, 1, 2, 'notAFunction'], (s) => [s, 1, 2, null],
  (s) => [s, 1, 2, 7], (s, done) => [s, 1, 2, done]
]
const MOVE_CURSOR: Call[] = [
  (s) => [s, 1, 0], (s) => [s, -1, 0], (s) => [s, 0, 1], (s) => [s, 0, -1], (s) => [s, 3, 4], (s) => [s, -3, -4], (s) => [s, 3, -4], (s) => [s, -3, 4],
  (s) => [s, 0, 0], (s) => [s, NaN, 0], (s) => [s, 0, NaN], (s) => [s, NaN, 2], (s) => [s, 1.5, -2.5], (s) => [s, '2', '3'], (s) => [s, undefined, 2],
  (s) => [s, 1], (s) => [s], (s, done) => [s, 2, 3, done], (s, done) => [s, 0, 0, done], () => [null, 1, 1], (_s, done) => [undefined, 1, 1, done],
  (_s, done) => [null, 0, 0, done], (s) => [s, 1, 1, 'x'], (s) => [s, 1, 1, null], (s) => [s, 1, 1, {}]
]
const CLEAR_LINE: Call[] = [
  (s) => [s, -1], (s) => [s, 0], (s) => [s, 1], (s) => [s, -5], (s) => [s, 5], (s) => [s, NaN], (s) => [s, undefined], (s) => [s, '1'], (s) => [s, '-1'], (s) => [s],
  (s, done) => [s, 1, done], (s, done) => [s, -1, done], (s, done) => [s, 0, done], () => [null, 1], (_s, done) => [undefined, 1, done], (s) => [s, 1, 'nope'], (s) => [s, 1, 5]
]
const CLEAR_SCREEN_DOWN: Call[] = [
  (s) => [s], (s, done) => [s, done], () => [null], (_s, done) => [null, done], (_s, done) => [undefined, done], (s) => [s, 'nope'], (s) => [s, 5], (s) => [s, null]
]

const FUNCTIONS: Array<[string, (...args: any[]) => unknown, (...args: any[]) => unknown, Call[]]> = [
  ['cursorTo', cursorTo as never, nodeReadline.cursorTo as never, CURSOR_TO],
  ['moveCursor', moveCursor as never, nodeReadline.moveCursor as never, MOVE_CURSOR],
  ['clearLine', clearLine as never, nodeReadline.clearLine as never, CLEAR_LINE],
  ['clearScreenDown', clearScreenDown as never, nodeReadline.clearScreenDown as never, CLEAR_SCREEN_DOWN]
]

/** One call of `fn`, with a fresh recording stream: what it wrote, answered or threw, and what its callback was given. */
async function observe (fn: (...args: any[]) => unknown, call: Call, answer: boolean, useStream: boolean): Promise<unknown> {
  const recorded = recorder(answer)
  const doneWith: unknown[] = []
  const args = call(useStream ? recorded.stream : null, (error) => { doneWith.push(error) })
  const result = outcome(() => fn(...args))
  await sleep(0)
  return { result, writes: recorded.writes, doneWith }
}

describe.each(FUNCTIONS)('%s', (name, shim, node, calls) => {
  it('writes, answers and refuses what Node does, for a stream that takes the write and for one that does not', async () => {
    for (const answer of [true, false]) {
      for (const [index, call] of calls.entries()) {
        const mine = await observe(shim, call, answer, true)
        const theirs = await observe(node, call, answer, true)
        expect(mine, `${name} case ${index} (write answers ${String(answer)})`).toEqual(theirs)
      }
    }
  })

  it('is a function of Node\'s name and length', () => {
    expect(shim.name).toBe(node.name)
    expect(shim.length).toBe(node.length)
  })
})

describe('the sequences the cursor functions write', () => {
  it('are the escape sequences Node writes', () => {
    const { stream, writes } = recorder(true)
    cursorTo(stream, 4)
    cursorTo(stream, 4, 2)
    moveCursor(stream, -2, 0)
    moveCursor(stream, 2, 0)
    moveCursor(stream, 0, -3)
    moveCursor(stream, 0, 3)
    clearLine(stream, -1)
    clearLine(stream, 1)
    clearLine(stream, 0)
    clearScreenDown(stream)
    expect(writes.map(([text]) => text)).toEqual(['\x1b[5G', '\x1b[3;5H', '\x1b[2D', '\x1b[2C', '\x1b[3A', '\x1b[3B', '\x1b[1K', '\x1b[0K', '\x1b[2K', '\x1b[0J'])
  })
})

// ---- emitKeypressEvents ---------------------------------------------------------------------------------------------

type EmitKeypressEvents = (stream: EventEmitter, iface?: object) => void
const nodeEmit = nodeReadline.emitKeypressEvents as unknown as EmitKeypressEvents
const shimEmit = emitKeypressEvents as unknown as EmitKeypressEvents

/** The value of the first own symbol of `iface` whose description is `description`. */
function symbolValue (iface: object, description: string): unknown {
  const symbol = Object.getOwnPropertySymbols(iface).find((candidate) => candidate.description === description)
  return symbol === undefined ? undefined : (iface as Record<symbol, unknown>)[symbol]
}

/** What a stream, made to emit keypress events by `emit`, emits for the chunks, and what it leaves on `iface` after each. */
async function keypresses (emit: EmitKeypressEvents, chunks: Array<string | Uint8Array>, options: { escapeCodeTimeout?: number, wait?: number } = {}): Promise<unknown> {
  const stream = new EventEmitter()
  const iface: Record<string, unknown> = options.escapeCodeTimeout === undefined ? {} : { escapeCodeTimeout: options.escapeCodeTimeout }
  emit(stream, iface)
  const events: unknown[] = []
  stream.on('keypress', (text: unknown, key: object) => { events.push([text, { ...key }]) })
  const states: unknown[] = []
  for (const chunk of chunks) {
    stream.emit('data', typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    states.push([iface.isCompletionEnabled, symbolValue(iface, '_sawKeyPress')])
  }
  if (options.wait !== undefined) await sleep(options.wait)
  return { events, states }
}

/** Every key of Node's key table, as the sequences a terminal sends: whole, so each ends the key it starts. */
function keySequences (): string[] {
  const sequences: string[] = []
  for (let code = 0; code < 0x80; code++) {
    const ch = String.fromCharCode(code)
    sequences.push(ch, `\x1b${ch}`, `\x1b\x1b${ch}`)
  }
  const bodies: string[] = []
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz') {
    bodies.push(letter)
    for (let digit = 0; digit <= 9; digit++) bodies.push(`${digit}${letter}`, `1;${digit}${letter}`, `${digit};${digit}${letter}`)
  }
  for (const number of [...Array.from({ length: 30 }, (_, i) => i), 99, 100, 199, 200, 201, 202, 999]) {
    for (const final of ['~', '^', '$']) {
      bodies.push(`${number}${final}`)
      for (let digit = 0; digit <= 9; digit += 3) bodies.push(`${number};${digit}${final}`)
    }
  }
  bodies.push('1;', '1;5', ';5A', '99;99X', '12345~', '1234', '5;', '[', '[A', '[[A', '[5~', '3;')
  for (const prefix of ['\x1b[', '\x1bO', '\x1b[[', '\x1b\x1b[', '\x1b\x1bO', '\x1b\x1b[[']) for (const body of bodies) sequences.push(prefix + body)
  sequences.push('\x1b[200~', '\x1b[201~', 'hello\x1b[200~pasted\x1b[201~', '\x1b[1;5H\x1b[1;2P', '\x1b[24;5~x', '\x1b[Z', '\x1bOQ\x1b[A\x1bb')
  return sequences
}

/** The sequences whose last character is an escape wait for a timeout; the others are complete when written. */
const WHOLE = keySequences().filter((sequence) => !sequence.endsWith('\x1b'))

describe('emitKeypressEvents', () => {
  it('emits what Node emits for every sequence of the key table written whole', async () => {
    const wrong: string[] = []
    for (const sequence of WHOLE) {
      const mine = await keypresses(shimEmit, [sequence])
      const theirs = await keypresses(nodeEmit, [sequence])
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) wrong.push(JSON.stringify(sequence))
      if (wrong.length > 10) break
    }
    expect(wrong).toEqual([])
    expect(WHOLE.length).toBeGreaterThan(5000)
  })

  it('names the keys Node names: arrows, function keys, modifiers, the paste markers', async () => {
    const named = async (text: string): Promise<unknown> => ((await keypresses(shimEmit, [text])) as { events: Array<[unknown, { name?: string, ctrl: boolean, meta: boolean, shift: boolean }]> }).events.map(([, key]) => [key.name, key.ctrl, key.meta, key.shift])
    expect(await named('\x1b[A\x1b[B\x1b[C\x1b[D')).toEqual([['up', false, false, false], ['down', false, false, false], ['right', false, false, false], ['left', false, false, false]])
    expect(await named('\x1b[1;5A')).toEqual([['up', true, false, false]])
    expect(await named('\x1b[1;3C')).toEqual([['right', false, true, false]])
    expect(await named('\x1bOP\x1b[15~\x1b[24~')).toEqual([['f1', false, false, false], ['f5', false, false, false], ['f12', false, false, false]])
    expect(await named('\x1b[200~\x1b[201~')).toEqual([['paste-start', false, false, false], ['paste-end', false, false, false]])
    expect(await named('\x03\x1bx\x1b[Z')).toEqual([['c', true, false, false], ['x', false, true, false], ['tab', false, false, true]])
  })

  it('emits what Node emits when the same bytes arrive one at a time and cut at seeded places', async () => {
    const random = seeded(2511)
    const wrong: string[] = []
    for (const [index, sequence] of WHOLE.entries()) {
      if (index % 7 !== 0) continue
      const bytes = Buffer.from(sequence)
      const cuts: Array<string | Uint8Array> = []
      for (let at = 0; at < bytes.length;) {
        const end = Math.min(bytes.length, at + 1 + Math.floor(random() * 3))
        cuts.push(bytes.subarray(at, end))
        at = end
      }
      const single = Array.from(bytes, (byte) => Uint8Array.of(byte))
      for (const chunks of [cuts, single]) {
        const mine = await keypresses(shimEmit, chunks)
        const theirs = await keypresses(nodeEmit, chunks)
        if (JSON.stringify(mine) !== JSON.stringify(theirs)) wrong.push(JSON.stringify(sequence))
      }
      if (wrong.length > 10) break
    }
    expect(wrong).toEqual([])
  })

  it('decodes a multi-byte character cut between chunks, and a character of two UTF-16 units, as Node does', async () => {
    for (const text of ['\u20ac', '\u{1f600}', 'a\u00e9b', '\u{1f468}\u200d\u{1f469}', '\u0301a']) {
      const bytes = Buffer.from(text)
      const single = Array.from(bytes, (byte) => Uint8Array.of(byte))
      expect(await keypresses(shimEmit, single)).toEqual(await keypresses(nodeEmit, single))
      expect(await keypresses(shimEmit, [bytes])).toEqual(await keypresses(nodeEmit, [bytes]))
    }
  })

  it('waits escapeCodeTimeout for what follows a lone escape, as Node does', async () => {
    const cases: Array<{ chunks: string[], escapeCodeTimeout?: number, wait: number }> = [
      { chunks: ['\x1b'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['\x1b'], wait: 30 },
      { chunks: ['\x1b\x1b'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['\x1b', 'a'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['\x1b[', 'A'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['\x1b[', '1;'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['x\x1b'], escapeCodeTimeout: 20, wait: 100 },
      { chunks: ['\x1b', 'x\x1b'], escapeCodeTimeout: 20, wait: 100 }
    ]
    for (const { chunks, escapeCodeTimeout, wait } of cases) {
      const options = { ...(escapeCodeTimeout === undefined ? {} : { escapeCodeTimeout }), wait }
      expect(await keypresses(shimEmit, chunks, options), JSON.stringify(chunks)).toEqual(await keypresses(nodeEmit, chunks, options))
    }
  })

  it('takes the stream\'s data only while someone listens for keypress, as Node does', () => {
    const states = (emit: EmitKeypressEvents): unknown[] => {
      const stream = new EventEmitter()
      const counts = (): number[] => [stream.listenerCount('data'), stream.listenerCount('newListener'), stream.listenerCount('keypress')]
      const seen: unknown[] = [counts()]
      emit(stream)
      seen.push(counts())
      emit(stream)
      seen.push(counts())
      const listener = (): void => {}
      stream.on('keypress', listener)
      seen.push(counts())
      stream.removeListener('keypress', listener)
      stream.emit('data', Buffer.from('a'))
      seen.push(counts())
      stream.on('keypress', listener)
      seen.push(counts())
      const early = new EventEmitter()
      early.on('keypress', listener)
      emit(early)
      seen.push([early.listenerCount('data'), early.listenerCount('newListener')])
      return seen
    }
    expect(states(shimEmit)).toEqual(states(nodeEmit))
  })

  it('restarts its reader after a keypress listener throws, as Node does', async () => {
    const run = async (emit: EmitKeypressEvents): Promise<unknown> => {
      const stream = new EventEmitter()
      emit(stream)
      const seen: unknown[] = []
      let throwOnce = true
      stream.on('keypress', (text: unknown) => { seen.push(text); if (throwOnce) { throwOnce = false; throw new Error('listener') } })
      const first = outcome(() => stream.emit('data', Buffer.from('\x1b[A')))
      stream.emit('data', Buffer.from('b\x1b[B'))
      await sleep(0)
      return { first, seen }
    }
    expect(await run(shimEmit)).toEqual(await run(nodeEmit))
  })

  it('records on the interface under kSawKeyPress whether the last chunk was one character', () => {
    const iface: Record<symbol, unknown> = {}
    const stream = new EventEmitter()
    shimEmit(stream, iface)
    stream.on('keypress', () => {})
    stream.emit('data', Buffer.from('a'))
    expect(iface[kSawKeyPress]).toBe(true)
    stream.emit('data', Buffer.from('ab'))
    expect(iface[kSawKeyPress]).toBe(false)
  })

  it('works on a real stream, which hands it chunks later', async () => {
    const run = async (emit: EmitKeypressEvents): Promise<unknown> => {
      const input = new PassThrough()
      emit(input)
      const seen: unknown[] = []
      input.on('keypress', (text: unknown, key: { name?: string }) => { seen.push([text, key.name]) })
      input.write('ab\x1b[A')
      input.write('\u20ac')
      await sleep(30)
      return seen
    }
    expect(await run(shimEmit)).toEqual(await run(nodeEmit))
  })
})

// ---- readline-utils.ts -----------------------------------------------------------------------------------------------------

describe.skipIf(!NODE_INTERNALS_AVAILABLE)('readline-utils.ts, against Node\'s internal/readline/utils', () => {
  const strings = ['', 'a', 'abc', '\u{1f600}', 'a\u{1f600}b', '\u{1f600}\u{1f600}', '\u00e9', 'e\u0301', '\ud83d', '\ude00', '\ud83dx', 'x\ude00', '\u4e2d\u6587', 'a\r\nb\rc']

  it('measures the character left of and at an index as Node does', () => {
    const cases: Array<[string, number]> = []
    for (const text of strings) for (let i = -2; i <= text.length + 2; i++) cases.push([text, i])
    const expected = askNodeInternals<Array<[number, number]>>(`
      const { charLengthAt, charLengthLeft } = require('internal/readline/utils')
      return input.map(([text, i]) => [charLengthAt(text, i), charLengthLeft(text, i)])
    `, cases)
    expect(cases.map(([text, i]) => [charLengthAt(text, i), charLengthLeft(text, i)])).toEqual(expected)
  })

  it('finds the common prefix and reverses a line as Node does', () => {
    const lists = [[], ['a'], ['abc', 'abd'], ['b', 'a', 'c'], ['same', 'same'], ['prefix', 'pre', 'prefab'], ['', 'a'], ['\u{1f600}x', '\u{1f600}y'], ['a', 'ab', 'abc'], ['zeta', 'alpha', 'alp']]
    const lines: Array<[string, string?, string?]> = [['a\rb\rc'], ['abc'], [''], ['a\nb\nc', '\n', '\r'], ['a\rb', '\r', '\n'], ['one\r', '\r', '|'], ['\rx'], ['a||b||c', '||', '--'], ['a\nb', '\n']]
    const expected = askNodeInternals<{ prefixes: string[], reversed: string[] }>(`
      const { commonPrefix, reverseString } = require('internal/readline/utils')
      return { prefixes: input.lists.map((list) => commonPrefix(list)), reversed: input.lines.map((args) => reverseString(...args)) }
    `, { lists, lines })
    expect(lists.map((list) => commonPrefix(list))).toEqual(expected.prefixes)
    expect(lines.map(([line, from, to]) => (from === undefined ? reverseString(line) : to === undefined ? reverseString(line, from) : reverseString(line, from, to)))).toEqual(expected.reversed)
  })

  it('builds the escape sequences Node builds', () => {
    const expected = askNodeInternals<unknown>(`
      const { CSI } = require('internal/readline/utils')
      return [CSI.kEscape, CSI.kClearToLineBeginning, CSI.kClearToLineEnd, CSI.kClearLine, CSI.kClearScreenDown, CSI\`\${3}G\`, CSI\`\${4};\${5}H\`, CSI\`plain\`, Object.keys(CSI)]
    `, null)
    expect([CSI.kEscape, CSI.kClearToLineBeginning, CSI.kClearToLineEnd, CSI.kClearLine, CSI.kClearScreenDown, CSI`${3}G`, CSI`${4};${5}H`, CSI`plain`, Object.keys(CSI)]).toEqual(expected)
  })
})

// ---- ReplHistory -----------------------------------------------------------------------------------------------------------

/** Node's own `ReplHistory`, which every Node `Interface` builds as `historyManager`. */
function nodeReplHistory (): new (context: ReplHistoryContext, options: object) => ShimReplHistory {
  const rl = nodeReadline.createInterface({ input: new PassThrough() })
  const { constructor } = (rl as unknown as { historyManager: object }).historyManager
  rl.close()
  return constructor as never
}

/** An interface as the history manager sees it: a line, an emitter, and what it was told to write. */
class FakeContext extends EventEmitter {
  line = ''
  closed = false
  historySize?: number
  readonly written: string[] = []
  readonly paused: string[] = []
  _historyPrev = (): string => 'original'
  _writeToOutput (text: string): void { this.written.push(text) }
  _refreshLine (): void { this.written.push('<refresh>') }
  pause (): this { this.paused.push('pause'); return this }
  resume (): this { this.paused.push('resume'); return this }
}

type HistoryClass = new (context: ReplHistoryContext, options: object) => ShimReplHistory

async function loadShimHistory (): Promise<HistoryClass> {
  return (await import('../readline-history.js')).ReplHistory as unknown as HistoryClass
}

/** A seeded run of operations on a history manager, with what each answered and what the manager held after. */
function operate (History: HistoryClass, options: object, seed: number, steps: number, contextSize?: number): unknown[] {
  const context = new FakeContext()
  if (contextSize !== undefined) context.historySize = contextSize
  const events: unknown[] = []
  context.on('history', (history: string[]) => { events.push([...history]) })
  const history = new History(context as unknown as ReplHistoryContext, options)
  const random = seeded(seed)
  const lines = ['ls', 'cd ..', 'a\nb', 'a\nb\nc', ' ', '', 'ls', 'git status', 'x\ry', 'ls -l', '  trimmed  ', 'git commit']
  const searches: Array<string | null | undefined> = ['', 'l', 'git', 'a', 'zzz', undefined, null]
  const log: unknown[] = []
  for (let step = 0; step < steps; step++) {
    const roll = random()
    if (roll < 0.4) {
      context.line = lines[Math.floor(random() * lines.length)] as string
      log.push(['add', context.line, history.addHistory(random() < 0.3, random() < 0.2)])
    } else if (roll < 0.7) {
      const search = searches[Math.floor(random() * searches.length)]
      context.line = random() < 0.3 ? (lines[Math.floor(random() * lines.length)] as string) : context.line
      log.push(['prev', search, history.canNavigateToPrevious(), history.navigateToPrevious(search)])
    } else {
      const search = searches[Math.floor(random() * searches.length)]
      log.push(['next', search, history.canNavigateToNext(), history.navigateToNext(search)])
    }
    log.push([[...history.history], history.index, history.size, history.isFlushing])
  }
  return [log, events]
}

describe('ReplHistory', () => {
  const Node = nodeReplHistory()
  const Shim = ShimReplHistoryClass as unknown as HistoryClass

  afterEach(async () => { await unloadShim() })

  it('keeps and walks the lines as Node does, for the options an interface passes', () => {
    const variants: Array<[object, number?]> = [
      [{}], [{ size: 3 }], [{ size: 0 }], [{ size: 1 }], [{ removeHistoryDuplicates: true }], [{ removeHistoryDuplicates: true, size: 4 }],
      [{ history: ['old two', 'old one'] }], [{ history: ['ls', 'cd ..', 'git status'], removeHistoryDuplicates: true }], [{}, 2], [{ size: 5 }, 2], [{ history: [], size: 100 }]
    ]
    for (const [options, contextSize] of variants) {
      for (const seed of [1, 2, 3]) {
        const mine = operate(Shim, structuredClone(options), seed, 80, contextSize)
        const theirs = operate(Node, structuredClone(options), seed, 80, contextSize)
        expect(mine, `${JSON.stringify(options)} seed ${seed}`).toEqual(theirs)
      }
    }
  })

  it('refuses the options Node refuses, in Node\'s words', () => {
    for (const options of [{ history: 'ls' }, { history: {} }, { history: null }, { size: -1 }, { size: 'x' }, { size: NaN }, { size: null }, { size: 1.5 }, { history: [], size: -0 }]) {
      const make = (History: HistoryClass) => (): unknown => { const made = new History(new FakeContext() as unknown as ReplHistoryContext, options); return [made.size, made.history, made.index] }
      expect(outcome(make(Shim)), JSON.stringify(options)).toEqual(outcome(make(Node)))
    }
  })

  it('answers with no history file when none is asked for, as Node does', () => {
    const run = (History: HistoryClass, filePath: string): unknown => {
      const context = new FakeContext()
      const history = new History(context as unknown as ReplHistoryContext, { filePath })
      const ready: unknown[] = []
      history.initialize((error, ready_) => { ready.push([error, ready_ === (context as unknown)]) })
      const first = context._historyPrev()
      context.line = 'x'
      const second = context._historyPrev()
      return { ready, first, second, written: context.written, paused: context.paused }
    }
    expect(run(Shim, '')).toEqual(run(Node, ''))
  })

  describe('with a history file', () => {
    /** One scenario on a history file: what the file held and what the manager did, on Node's own `fs` and on the shim's. */
    async function scenario (side: 'node' | 'shim', initial: string | undefined, options: object, lines: string[], filePath = 'history.txt'): Promise<unknown> {
      let directory: string | undefined
      let path = filePath
      let History: HistoryClass
      let read: () => Promise<string | undefined>
      if (side === 'node') {
        directory = mkdtempSync(join(tmpdir(), 'orivon-readline-history-'))
        path = join(directory, filePath)
        if (initial !== undefined) writeFileSync(path, initial)
        History = Node
        read = async () => { try { return readFileSync(path, 'utf8') } catch { return undefined } }
      } else {
        const loaded = await loadShim()
        if (initial !== undefined) await loaded.disk.orivon.fs.writeFile(filePath, new TextEncoder().encode(initial))
        History = await loadShimHistory()
        read = async () => { try { return await loaded.disk.readRealFile(filePath) } catch { return undefined } }
      }
      try {
        const context = new FakeContext()
        const history = new History(context as unknown as ReplHistoryContext, { filePath: path, ...options })
        const ready: unknown[] = []
        const done = new Promise<void>((resolve) => { history.initialize((error) => { ready.push(error); resolve() }) })
        await Promise.race([done, sleep(2000)])
        const loadedHistory = [...history.history]
        const afterReady = await read()
        for (const line of lines) {
          context.line = line
          history.addHistory(false, false)
          context.emit('line', line)
          await sleep(60)
          // A loaded machine takes its time over the write; what is compared is what stands once it is done.
          await vi.waitFor(() => { expect(history.isFlushing).toBe(false) }, { timeout: 30_000, interval: 10 })
        }
        const afterLines = await read()
        const flushing = history.isFlushing
        context.emit('exit')
        await sleep(40)
        return { ready: ready.length, loadedHistory, afterReady, afterLines, flushing, paused: context.paused, written: context.written, listeners: context.eventNames().map(String).sort() }
      } finally {
        if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
        if (side === 'shim') await unloadShim()
      }
    }

    const both = async (initial: string | undefined, options: object, lines: string[], filePath?: string): Promise<[unknown, unknown]> => {
      return [await scenario('shim', initial, options, lines, filePath), await scenario('node', initial, options, lines, filePath)]
    }

    it('loads the file, keeps it level with the history and flushes after each line, as Node does', async () => {
      const [shim, node] = await both('third\nsecond\nfirst\n', {}, ['fourth', 'fifth'])
      expect(shim).toEqual(node)
      expect((node as { loadedHistory: string[] }).loadedHistory).toEqual(['third', 'second', 'first', ''])
      expect((node as { afterLines: string }).afterLines).toBe('fifth\nfourth\nthird\nsecond\nfirst\n')
    })

    it('starts a file that is not there, and keeps only as many lines as the size, as Node does', async () => {
      const [fresh, freshNode] = await both(undefined, {}, ['one', 'two'])
      expect(fresh).toEqual(freshNode)
      const [sized, sizedNode] = await both('c\nb\na\n', { size: 2 }, ['d'])
      expect(sized).toEqual(sizedNode)
      const [crlf, crlfNode] = await both('b\r\n\r\na\r\n', {}, ['c'])
      expect(crlf).toEqual(crlfNode)
    })

    it('says so and goes on without a file when it cannot open one, as Node does', async () => {
      const [shim, node] = await both(undefined, {}, ['one'], 'missing-folder/history.txt')
      expect(shim).toEqual(node)
      expect((node as { written: string[] }).written.join('')).toContain('Could not open history file.')
    })
  })
})
