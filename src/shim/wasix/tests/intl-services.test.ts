// Every operation of the engine's Intl (guest/local/intl-services.ts), asked as a program asks, with a memory and no
// program around it: each answer is what this process's own Intl gives for the same thing.

import { afterEach, describe, expect, it } from 'vitest'
import { GuestMemory } from '../../wasi/memory.js'
import { E } from '../errno.js'
import { intlFunctions, Op } from '../guest/local/intl.js'
import { Kind, TextOp } from '../guest/local/intl-services.js'
import type { Guest } from '../guest/types.js'

type IntlCall = (op: number, handle: number, at: number, length: number, out: number, capacity: number) => number

class Program {
  readonly memory = new WebAssembly.Memory({ initial: 4, maximum: 16, shared: true })
  readonly aborted: unknown[] = []
  readonly #call: IntlCall

  constructor () {
    const memory = new GuestMemory()
    memory.bind(this.memory)
    const guest = { run: { memory: this.memory }, memory, abort: (error: unknown) => { this.aborted.push(error) } } as unknown as Guest
    this.#call = intlFunctions(guest).intl as unknown as IntlCall
  }

  /** Where a text for a call was put: `in` at 0, the second one at 128 KiB. */
  #put (text: string, at: number): number {
    const units = new Uint16Array(this.memory.buffer, at, text.length)
    for (let index = 0; index < text.length; index++) units[index] = text.charCodeAt(index)
    return at
  }

  #text (at: number, length: number): string {
    return Array.from(new Uint16Array(this.memory.buffer, at, length), (unit) => String.fromCharCode(unit)).join('')
  }

  number (op: number, handle: number, text = '', length = text.length): number {
    return this.#call(op, handle, this.#put(text, 0), length, 0, 0)
  }

  open (kind: number, options?: object, ...locales: string[]): number {
    return this.number(Op.OPEN, kind, JSON.stringify({ locales: { ...locales }, options }))
  }

  /** The text a call answers, or minus an errno. It waits for the second call when it is longer than `room`. */
  ask (op: number, handle: number, text = '', room = 60_000): string | number {
    const out = 131_072
    const length = this.#call(op, handle, this.#put(text, 0), text.length, out, room)
    if (length < 0) return length
    if (length > room) expect(this.#call(Op.ANSWER, 0, 0, 0, out, 60_000)).toBe(length)
    return this.#text(out, length)
  }

  text (op: number, handle: number, ...args: unknown[]): string | number {
    return this.ask(Op.FIRST_TEXT + op, handle, JSON.stringify(args))
  }

  offset (op: number, seconds: number): number {
    return this.#call(op, Math.floor(seconds / 2 ** 32), seconds | 0, 0, 0, 0) - 100_000
  }

  /** What the engine said when an operation threw. */
  words (): unknown {
    return JSON.parse(this.ask(Op.ANSWER, 0) as string)
  }
}

const json = (value: unknown): string => JSON.stringify(value)

describe('the objects a program opens', () => {
  it('formats numbers, in every form an argument has', () => {
    const program = new Program()
    const options = { style: 'currency', currency: 'EUR' } as const
    const own = new Intl.NumberFormat(['de'], options)
    const handle = program.open(Kind.NUMBER_FORMAT, options, 'de')
    expect(program.text(TextOp.FORMAT, handle, 1234.5)).toBe(own.format(1234.5))
    expect(program.text(TextOp.FORMAT, handle, { n: '-0' })).toBe(own.format(-0))
    expect(program.text(TextOp.FORMAT, handle, { n: 'NaN' })).toBe(own.format(NaN))
    expect(program.text(TextOp.FORMAT, handle, { b: '12345678901234567890' })).toBe(own.format(12345678901234567890n))
    expect(program.text(TextOp.FORMAT, handle, '12345678901234567890.12')).toBe(own.format('12345678901234567890.12' as unknown as number))
    expect(program.text(TextOp.PARTS, handle, 1.5)).toBe(json(own.formatToParts(1.5)))
    expect(program.text(TextOp.RANGE, handle, 1, 2)).toBe(own.formatRange(1, 2))
    expect(program.text(TextOp.RANGE_PARTS, handle, 1, 2)).toBe(json(own.formatRangeToParts(1, 2)))
    expect(program.text(TextOp.RESOLVED, handle)).toBe(json(own.resolvedOptions()))
  })

  it('formats dates, and now where none is given', () => {
    const program = new Program()
    const own = new Intl.DateTimeFormat(['it'], { dateStyle: 'full', timeZone: 'UTC' })
    const handle = program.open(Kind.DATE_TIME_FORMAT, { dateStyle: 'full', timeZone: 'UTC' }, 'it')
    expect(program.text(TextOp.FORMAT, handle, 0)).toBe(own.format(0))
    expect(program.text(TextOp.RANGE, handle, 0, 1e9)).toBe(own.formatRange(0, 1e9))
    const before = own.format()
    const now = program.text(TextOp.FORMAT, handle, null)
    expect([before, own.format()]).toContain(now)
  })

  it('answers for every other service', () => {
    const program = new Program()
    const plural = program.open(Kind.PLURAL_RULES, { type: 'ordinal' }, 'en')
    expect([1, 2, 3, 4].map((n) => program.text(TextOp.SELECT, plural, n))).toEqual(['one', 'two', 'few', 'other'])
    expect(program.text(TextOp.SELECT_RANGE, plural, 1, 2)).toBe('other')
    const relative = program.open(Kind.RELATIVE_TIME_FORMAT, { numeric: 'auto' }, 'ja')
    expect(program.text(TextOp.FORMAT, relative, -1, 'day')).toBe(new Intl.RelativeTimeFormat('ja', { numeric: 'auto' }).format(-1, 'day'))
    const list = program.open(Kind.LIST_FORMAT, {}, 'de')
    expect(program.text(TextOp.FORMAT, list, { l: { 0: 'a', 1: 'b', 2: 'c' } })).toBe('a, b und c')
    const names = program.open(Kind.DISPLAY_NAMES, { type: 'region', fallback: 'none' }, 'it')
    expect(program.text(TextOp.OF, names, 'DE')).toBe('Germania')
    expect(program.text(TextOp.OF, names, 'QX')).toBe('')
    const duration = program.open(Kind.DURATION_FORMAT, { style: 'long' }, 'en')
    expect(program.text(TextOp.FORMAT, duration, { o: { hours: 1, minutes: 30 } })).toBe('1 hour, 30 minutes')
    for (const kind of Object.values(Kind).filter((kind) => kind !== Kind.SEGMENTS)) {
      expect(program.ask(Op.SUPPORTED, kind, json({ locales: { 0: 'de-AT', 1: 'xx' } }))).toBe('["de-AT"]')
    }
  })

  it('refuses an operation on an object of another service', () => {
    const program = new Program()
    const names = program.open(Kind.DISPLAY_NAMES, { type: 'region' }, 'en')
    const segmenter = program.open(Kind.SEGMENTER, {}, 'en')
    for (const op of [TextOp.FORMAT, TextOp.PARTS, TextOp.RANGE, TextOp.SELECT, TextOp.PIECE_AT, TextOp.PIECES_FROM]) expect(program.text(op, names, 1)).toBe(-E.BADF)
    expect(program.text(TextOp.OF, segmenter, 'x')).toBe(-E.BADF)
    expect(program.number(Op.COMPARE, names)).toBe(-E.BADF)
    expect(program.number(Op.SEGMENT, names, 'abc')).toBe(-E.BADF)
    expect(program.number(Op.OPEN, Kind.SEGMENTS, '{}')).toBe(-E.NOSYS)
  })
})

describe('the pieces of a text', () => {
  const text = 'One two. '.repeat(100)
  const all = [...new Intl.Segmenter('en', { granularity: 'word' }).segment(text)]

  function walk (program: Program, segments: number, from = 0): Array<[string, boolean]> {
    const found: Array<[string, boolean]> = []
    for (let at = from; ;) {
      const batch = JSON.parse(program.ask(Op.FIRST_TEXT + TextOp.PIECES_FROM, segments, String(at)) as string) as Array<string | boolean>
      if (batch.length === 0) return found
      for (let index = 0; index < batch.length; index += 2) {
        found.push([batch[index] as string, batch[index + 1] as boolean])
        at += (batch[index] as string).length
      }
    }
  }

  it('come in batches, from any piece on, and one by one', () => {
    const program = new Program()
    const segments = program.number(Op.SEGMENT, program.open(Kind.SEGMENTER, { granularity: 'word' }, 'en'), text)
    const expected = all.map(({ segment, isWordLike }) => [segment, isWordLike])
    expect(walk(program, segments)).toEqual(expected)
    expect(walk(program, segments)).toEqual(expected)
    const middle = all[150] as Intl.SegmentData
    expect(walk(program, segments, middle.index)).toEqual(expected.slice(150))
    const at = (index: number): string | number => program.ask(Op.FIRST_TEXT + TextOp.PIECE_AT, segments, String(index))
    expect(at(5)).toBe('["two",4,true]')
    expect(at(text.length)).toBe('')
    expect(at(-1)).toBe('')
  })
})

describe('what needs no object', () => {
  const ask = (op: number, text: string, handle = 0): string | number => new Program().ask(Op.FIRST_TEXT + op, handle, text)

  it('describes a locale', () => {
    expect(JSON.parse(ask(TextOp.LOCALE, json({ tag: 'en-Latn-us', options: { numeric: true, calendar: 'buddhist' } })) as string)).toMatchObject({
      tag: 'en-Latn-US-u-ca-buddhist-kn', language: 'en', script: 'Latn', region: 'US', baseName: 'en-Latn-US', calendar: 'buddhist', numeric: true
    })
    expect(ask(TextOp.MAXIMIZED, 'zh-TW')).toBe('zh-Hant-TW')
    expect(ask(TextOp.MINIMIZED, 'zh-Hant-TW')).toBe('zh-TW')
    expect(ask(TextOp.TEXT_INFO, 'ar')).toBe('{"direction":"rtl"}')
    expect(ask(TextOp.TIME_ZONES, 'it')).toBe('')
    expect(ask(TextOp.TIME_ZONES, 'it-IT')).toBe('["Europe/Rome"]')
    expect(ask(TextOp.DEFAULT_LOCALE, '')).toBe(new Intl.DateTimeFormat().resolvedOptions().locale)
    for (const op of [TextOp.CALENDARS, TextOp.COLLATIONS, TextOp.HOUR_CYCLES, TextOp.NUMBERING_SYSTEMS]) expect(Array.isArray(JSON.parse(ask(op, 'en-US') as string))).toBe(true)
    expect(ask(TextOp.VALUES, 'calendar')).toBe(json(Intl.supportedValuesOf('calendar')))
  })

  it('changes case for four languages and no name a program gives', () => {
    expect(ask(TextOp.UPPER, 'iı', 3)).toBe('İI')
    expect(ask(TextOp.LOWER, 'IİÌ', 3)).toBe('IİÌ'.toLocaleLowerCase('tr'))
    expect(ask(TextOp.UPPER, 'άνθρωπος', 1)).toBe('ΑΝΘΡΩΠΟΣ')
    expect(ask(TextOp.UPPER, 'i', 99)).toBe('I')
  })

  it('tells what the engine threw, and an answer that did not fit when it is asked for', () => {
    const program = new Program()
    expect(program.ask(Op.FIRST_TEXT + TextOp.VALUES, 0, 'constructor')).toBe(-E.INVAL)
    expect(program.words()).toEqual(['RangeError', 'Invalid key : constructor'])
    expect(program.text(TextOp.FORMAT, program.open(Kind.DATE_TIME_FORMAT), { n: 'NaN' })).toBe(-E.INVAL)
    expect(program.words()).toEqual(['RangeError', 'Invalid time value'])
    expect(program.ask(Op.FIRST_TEXT + TextOp.VALUES, 0, 'currency', 10)).toBe(json(Intl.supportedValuesOf('currency')))
  })
})

describe('local time', () => {
  const zone = process.env.TZ
  afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })

  /** What an offset has to be: a Date's own local fields, read as if they were UTC. */
  function offsetOf (date: Date): number {
    const local = new Date(0)
    local.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate())
    local.setUTCHours(date.getHours(), date.getMinutes(), date.getSeconds())
    return (local.getTime() - Math.floor(date.getTime() / 1000) * 1000) / 1000
  }

  it.each(['Europe/Rome', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'UTC'])('is that of the engine in %s', (name) => {
    process.env.TZ = name
    const program = new Program()
    // Around both changes of the clock of 2024, before there were zones, and near both ends of time.
    const times = [0, 1711846799, 1711846800, 1729990800, 1710054000, 1730613600, -2.2e9, -4e9, -62_167_219_200, -8.64e12 + 1e5, 8.64e12 - 1e5]
    for (const time of times) expect(program.offset(Op.OFFSET, time)).toBe(offsetOf(new Date(time * 1000)))
    for (const [month, day, hour, minute] of [[2, 31, 2, 30], [9, 27, 2, 30], [2, 10, 2, 30], [10, 3, 1, 30], [9, 6, 2, 15], [3, 7, 1, 45], [6, 1, 12, 0]] as const) {
      const local = Date.UTC(2024, month, day, hour, minute) / 1000
      expect(local - program.offset(Op.LOCAL_OFFSET, local)).toBe(new Date(2024, month, day, hour, minute).getTime() / 1000)
    }
    // Past the last time a Date can hold, the offset is the one there.
    expect(program.offset(Op.LOCAL_OFFSET, 8.64e12)).toBe(program.offset(Op.OFFSET, 8.64e12))
    const words = /\((.*)\)$/.exec(new Date(0).toString())?.[1]
    expect(program.ask(Op.FIRST_TEXT + TextOp.ZONE_NAME, 0, '0')).toBe(words)
  })
})
