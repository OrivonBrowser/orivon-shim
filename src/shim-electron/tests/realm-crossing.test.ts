// What crosses between the tab's realm and a hidden window's frame, between two realms that each have every built-in
// class of their own (`support/two-realms.ts`: `vm` contexts of Node, as a browser's tab and frame are). Every value
// that crosses is the receiver's own: data copied into its classes, a promise its own, and a function or another
// object a stand-in whose calls reach the original.

import { describe, expect, it } from 'vitest'
import { crossingOf } from '../realm-crossing.js'
import type { RealmGlobal } from '../seams.js'
import { bareRealm, type TestRealm } from './support/two-realms.js'

/** A tab and a frame, and the frame's crossing; `is(value, name)` answers whether `value` is an instance of the frame's class `name`. */
function realms (): { tab: TestRealm, frame: TestRealm, here: (value: unknown) => unknown, there: (value: unknown) => unknown, is: (value: unknown, name: string) => boolean } {
  const [tab, frame] = [bareRealm(), bareRealm()]
  const crossing = crossingOf(frame.global, tab.global)
  const is = (value: unknown, name: string): boolean => (frame.run(`(value) => value instanceof ${name}`) as (value: unknown) => boolean)(value)
  return { tab, frame, here: crossing.here, there: crossing.there, is }
}

describe('data', () => {
  it('is copied into the receiver\'s classes, and keeps what it shares and cycles through', () => {
    const { tab, here, is } = realms()
    const made = tab.run(`(() => {
      const shared = { n: 1 }
      const value = { list: [1, 'a', shared], shared, map: new Map([['k', shared]]), set: new Set([2]), when: new Date(5), pattern: /x/gi, none: null }
      value.self = value
      return value
    })()`) as Record<string, any>
    const copy = here(made) as Record<string, any>
    expect(copy).not.toBe(made)
    expect([is(copy, 'Object'), is(copy.list, 'Array'), is(copy.map, 'Map'), is(copy.set, 'Set'), is(copy.when, 'Date'), is(copy.pattern, 'RegExp')]).toEqual([true, true, true, true, true, true])
    expect([copy.list[2] === copy.shared, copy.map.get('k') === copy.shared, copy.self === copy]).toEqual([true, true, true])
    expect([copy.list[1], copy.shared.n, copy.when.getTime(), copy.pattern.flags, copy.none]).toEqual(['a', 1, 5, 'gi', null])
    // Each crossing makes a fresh copy: a later change of the original is not seen.
    made.shared.n = 2
    expect((here(made) as Record<string, any>).shared.n).toBe(2)
    expect(copy.shared.n).toBe(1)
  })

  it('crosses bytes as the receiver\'s, a view by its own bytes only, and a Buffer as the receiver\'s Buffer', () => {
    const { tab, frame, here, there, is } = realms()
    const define = "globalThis.Buffer = class Buffer extends Uint8Array { static from (buffer, offset, length) { return new Buffer(buffer, offset, length) } static isBuffer (value) { return value instanceof Buffer } }"
    tab.run(define)
    frame.run(define)
    const view = here(tab.run('new Uint8Array([9, 1, 2, 3, 9]).subarray(1, 4)')) as Uint8Array
    expect([is(view, 'Uint8Array'), Array.from(view), view.byteOffset, view.buffer.byteLength]).toEqual([true, [1, 2, 3], 0, 3])
    expect(is(here(tab.run('new ArrayBuffer(4)')), 'ArrayBuffer')).toBe(true)
    expect(is(here(tab.run('new DataView(new ArrayBuffer(2))')), 'DataView')).toBe(true)
    expect(Array.from(here(tab.run('new Float64Array([0.5])')) as Float64Array)).toEqual([0.5])
    const buffer = here(tab.run('Buffer.from(new Uint8Array([7]).buffer, 0, 1)'))
    expect([is(buffer, 'Buffer'), is(buffer, 'Uint8Array')]).toEqual([true, true])
    // The frame's own bytes cross into the tab as the tab's.
    const back = there(frame.run('new Uint8Array([4, 5])'))
    expect((tab.run('(value) => value instanceof Uint8Array') as (value: unknown) => boolean)(back)).toBe(true)
  })

  it('crosses an error as the receiver\'s error of the same class, with its message, stack and own properties', () => {
    const { tab, here, is } = realms()
    const error = here(tab.run("Object.assign(new TypeError('bad'), { code: 'ERR_X', errno: -2 })")) as TypeError & { code: string, errno: number }
    expect([is(error, 'TypeError'), is(error, 'Error'), error.message, error.code, error.errno]).toEqual([true, true, 'bad', 'ERR_X', -2])
    expect(error.stack).toContain('bad')
    const named = here(tab.run("class OrivonShimError extends Error { constructor (m) { super(m); this.name = 'OrivonShimError'; this.reason = 'denied' } }; new OrivonShimError('no')")) as Error & { reason: string }
    expect([is(named, 'Error'), named.name, named.reason, named.message]).toEqual([true, 'OrivonShimError', 'denied', 'no'])
    const inherited = here(tab.run("class Refused extends RangeError {}; Refused.prototype.name = 'Refused'; new Refused('r')")) as Error
    expect([is(inherited, 'RangeError'), inherited.name]).toEqual([true, 'Refused'])
  })
})

describe('a promise', () => {
  it('is the receiver\'s, and settles with what the original settles with, crossed', async () => {
    const { tab, here, is } = realms()
    const done = here(tab.run('Promise.resolve([new Uint8Array([1])])'))
    expect(is(done, 'Promise')).toBe(true)
    const list = await (done as Promise<unknown[]>)
    expect([is(list, 'Array'), is(list[0], 'Uint8Array')]).toEqual([true, true])
    const failed = here(tab.run("Promise.reject(Object.assign(new Error('gone'), { code: 'notFound' }))")) as Promise<unknown>
    const error = await failed.then(() => undefined, (reason: unknown) => reason) as Error & { code: string }
    expect([is(error, 'Error'), error.code]).toEqual([true, 'notFound'])
  })
})

describe('a function and an object with behaviour', () => {
  it('cross as stand-ins of the receiver, whose calls reach the original with each argument and answer crossed', () => {
    const { tab, here, is } = realms()
    const join = here(tab.run('(list, more) => { if (!(list instanceof Array)) throw new TypeError("not an array"); return list.concat(more) }')) as (list: unknown, more: unknown) => unknown
    expect([typeof join, is(join, 'Function'), is(join, 'Object')]).toEqual(['function', true, true])
    const joined = join([1], [2]) as unknown[]
    expect([is(joined, 'Array'), joined]).toEqual([true, [1, 2]])
    const thrown = (() => { try { join('x', []) } catch (error) { return error } })()
    expect([is(thrown, 'TypeError'), (thrown as Error).message]).toEqual([true, 'not an array'])
    // One stand-in per original.
    const original = tab.run('globalThis.f = () => 1; f')
    expect(here(original)).toBe(here(original))
  })

  it('reach the original\'s members, its prototype chain, and its listeners, which a stand-in removes again', () => {
    const { tab, here, there, is } = realms()
    tab.run(`
      class Emitter {
        constructor () { this.listeners = new Map(); this.made = 'tab' }
        on (name, listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]); return this }
        off (name, listener) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter((kept) => kept !== listener)); return this }
        emit (name, ...args) { for (const listener of this.listeners.get(name) ?? []) listener(...args); return (this.listeners.get(name) ?? []).length }
        get size () { return this.listeners.size }
      }
      globalThis.Emitter = Emitter
      globalThis.emitter = new Emitter()
    `)
    const emitter = here(tab.global.emitter) as { on: Function, off: Function, emit: Function, made: string, size: number, extra?: unknown }
    expect([is(emitter, 'Object'), emitter.made]).toEqual([true, 'tab'])
    const Emitter = here(tab.global.Emitter) as new () => unknown
    expect(emitter instanceof Emitter).toBe(true)
    const heard: unknown[] = []
    const listener = (value: unknown): void => { heard.push(value) }
    expect(emitter.on('x', listener)).toBe(emitter)
    // The tab's own code calls the listener with its own bytes; the listener hears the frame's.
    tab.run("emitter.emit('x', new Uint8Array([3]))")
    expect([heard.length, is(heard[0], 'Uint8Array')]).toEqual([1, true])
    emitter.off('x', listener)
    expect(tab.run("emitter.emit('x', 1)")).toBe(0)
    expect(emitter.size).toBe(1)
    // A write through the stand-in reaches the original, the value crossed.
    emitter.extra = [1]
    expect((tab.run('(value) => value instanceof Array') as (value: unknown) => boolean)(tab.run('emitter.extra'))).toBe(true)
    expect(there(emitter)).toBe(tab.global.emitter)
    // A constructor's stand-in makes stand-ins.
    const made = new Emitter() as { made: string }
    expect([made.made, made instanceof Emitter]).toEqual(['tab', true])
    // An object that inherits from a stand-in reads the original's members, and keeps what is assigned to it.
    const child = Object.create(emitter) as { made: string, size: number, mine?: number }
    expect([child.made, child.size, Object.prototype.toString.call(child)]).toEqual(['tab', emitter.size, '[object Object]'])
    child.mine = 1
    expect([Object.prototype.hasOwnProperty.call(child, 'mine'), tab.run('emitter.mine')]).toEqual([true, undefined])
  })
})

describe('a function that copies its arguments itself, as each send of IPC does', () => {
  it('is handed the caller\'s own values through its stand-in, never stand-ins of them; its answer and its error still cross', () => {
    const [tab, frame] = [bareRealm(), bareRealm()]
    const crossing = crossingOf(frame.global, tab.global)
    const side = tab.run(`({
      seen: [],
      send (value) { this.seen.push(value); return [value] },
      fail () { throw new TypeError('refused') },
      other (value) { this.seen.push(value) }
    })`) as { seen: unknown[], send: Function, fail: Function, other: Function }
    for (const original of [side.send, side.fail]) crossing.copiesItsArguments(original)
    const standIn = crossing.standIn(side) as { send: (value: unknown) => unknown, fail: () => never, other: (value: unknown) => void }
    const instance = frame.run('new (class Field { constructor () { this.bytes = new Uint8Array(1) } get () {} })()')
    const answer = standIn.send(instance) as unknown[]
    standIn.other(instance)
    expect(side.seen[0]).toBe(instance)
    expect(side.seen[1]).not.toBe(instance)
    expect([(frame.run('(value) => value instanceof Array') as (value: unknown) => boolean)(answer), answer[0] === instance]).toEqual([true, true])
    const thrown = (() => { try { standIn.fail() } catch (error) { return error } })()
    expect([(frame.run('(value) => value instanceof TypeError') as (value: unknown) => boolean)(thrown), (thrown as Error).message]).toEqual([true, 'refused'])
  })
})

describe('an object that holds a function or a getter', () => {
  it('is a live stand-in, as each part of orivon crosses: a change of the original shows, and its calls answer the receiver\'s values', async () => {
    const { tab, here, is } = realms()
    tab.run("globalThis.api = { version: 1, fs: { limit: 1, readFile: async (path) => { if (path !== 'a') throw Object.assign(new Error('no ' + path), { code: 'notFound' }); return new Uint8Array([1, 2]) } } }")
    // The object around it holds no function of its own: data, copied.
    const api = here(tab.global.api) as { version: number, fs: { limit: number, readFile: (path: string) => Promise<Uint8Array> } }
    expect([is(api, 'Object'), api.version, is(api.fs, 'Object')]).toEqual([true, 1, true])
    tab.run('api.fs.limit = 2')
    expect(api.fs.limit).toBe(2)
    expect(here(tab.run('api.fs'))).toBe(api.fs)
    const bytes = await api.fs.readFile('a')
    expect([is(bytes, 'Uint8Array'), Array.from(bytes)]).toEqual([true, [1, 2]])
    const error = await api.fs.readFile('b').then(() => undefined, (reason: unknown) => reason) as Error & { code: string }
    expect([is(error, 'Error'), error.code]).toEqual([true, 'notFound'])
  })
})

describe('a frozen object that holds a function, as each handle the browser answers is', () => {
  it('is spread, listed and stringified as its original is, and answers the same value to every read', () => {
    const { tab, here, is } = realms()
    tab.run("globalThis.handle = Object.freeze({ id: 'a', cert: Object.freeze({ cn: 'x', raw: new Uint8Array([1]) }), list: Object.freeze([1, 2]), close () {} })")
    const handle = here(tab.global.handle) as { id: string, cert: { cn: string, raw: Uint8Array }, list: number[], close: () => void }
    const spread = { ...handle }
    expect([spread.id, spread.cert.cn, is(spread.cert.raw, 'Uint8Array'), spread.list.length]).toEqual(['a', 'x', true, 2])
    expect(Object.getOwnPropertyDescriptor(handle, 'cert')?.value).toBe(handle.cert)
    expect(handle.cert).toBe(handle.cert)
    expect(Object.keys(handle)).toEqual(['id', 'cert', 'list', 'close'])
    expect(JSON.parse(JSON.stringify(handle))).toEqual({ id: 'a', cert: { cn: 'x', raw: { 0: 1 } }, list: [1, 2] })
  })
})

describe('what crosses as it is', () => {
  it('is a value already the receiver\'s, a primitive, and what a structured clone keeps whole (a Blob, a MessagePort)', () => {
    const { frame, here } = realms()
    const mine = frame.run('({ a: [1] })')
    expect(here(mine)).toBe(mine)
    for (const primitive of [1, 'a', true, null, undefined, 2n, Symbol.for('s')]) expect(here(primitive)).toBe(primitive)
    const blob = new Blob(['a'])
    expect(here(blob)).toBe(blob)
  })

  it('is everything between two globals of one realm', () => {
    const tab: RealmGlobal = {}
    const crossing = crossingOf({}, tab)
    const value = { list: [1] }
    expect([crossing.here(value), crossing.there(value), crossing.standIn(value)]).toEqual([value, value, value])
    expect(crossing.here(value)).toBe(value)
  })
})

describe('a stream', () => {
  it('is a stream of the receiver\'s, whose chunks cross', async () => {
    const { tab, frame, here, is } = realms()
    frame.global.ReadableStream = ReadableStream
    tab.global.chunks = tab.run('[new Uint8Array([1]), new Uint8Array([2, 3])]')
    tab.global.ReadableStream = ReadableStream
    const stream = here(tab.run('new ReadableStream({ start (controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close() } })')) as ReadableStream<Uint8Array>
    expect(stream).toBeInstanceOf(ReadableStream)
    const read: Uint8Array[] = []
    for await (const chunk of stream) read.push(chunk)
    expect(read.map((chunk) => [is(chunk, 'Uint8Array'), Array.from(chunk)])).toEqual([[true, [1]], [true, [2, 3]]])
  })
})
