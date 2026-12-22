// What a message on the IPC bus carries, against what Electron's IPC carries. Electron serializes the arguments of a
// message, and an answer, with the structured clone algorithm in the sender, and the receiver gets a copy of its own:
// an instance of a class as a plain object of its own enumerable data, its prototype and methods gone; a `Buffer` as
// a `Uint8Array`; another typed array, a `Map`, a `Set`, a `Date` and a `RegExp` as theirs; an error of its class,
// with its message and its stack and no other property. What it cannot copy (a function, a promise, a symbol, a weak
// collection, an object of the platform) throws Electron's error at the sender. Here main and the tab's page are one
// realm, and the copy is made all the same. A hidden window's page is another realm (`hidden-ipc-copy.test.ts`);
// which realm's classes a copy is made of is proven in a browser, as the test's `structuredClone` is the test's own.

import { Buffer } from 'buffer/'
import { describe, expect, it, vi } from 'vitest'
import type { IpcEvent } from '../ipc.js'
import { copyPacket, NOT_SERIALIZED } from '../ipc-copy.js'
import type { IpcRendererEvent } from '../seams.js'
import { busWithTab } from './support/ipc-contents.js'

/** As WebTorrent's: an instance of a class with a method, holding its bytes. */
class BitField {
  grow: number
  buffer: Uint8Array
  constructor (bits: number) {
    this.grow = 8
    this.buffer = new Uint8Array(bits / 8)
  }

  get (index: number): boolean { return ((this.buffer[index >> 3] ?? 0) & (128 >> (index % 8))) !== 0 }
}

type Progress = Record<string, any>

/** A progress message as WebTorrent's hidden window sends one, with one value of each kind beside it. */
function progress (): Progress {
  const bitfield = new BitField(16)
  bitfield.buffer[0] = 0b1010_0000
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3]
  return {
    bitfield,
    again: bitfield,
    bytes: Buffer.from('ab'),
    floats: new Float32Array([1.5]),
    names: new Map([['a', 1]]),
    tags: new Set(['x']),
    when: new Date(5),
    pattern: /a/gi,
    failure: Object.assign(new TypeError('bad'), { code: 'E_BAD' }),
    sparse,
    big: 10n,
    notANumber: Number.NaN
  }
}

/** `copy` is what Electron's IPC makes of `original`, a `progress()`. */
function expectCopy (copy: Progress, original: Progress): void {
  expect(copy).not.toBe(original)
  const bitfield = copy.bitfield as Record<string, unknown>
  expect(bitfield).not.toBe(original.bitfield)
  expect(Object.getPrototypeOf(bitfield)).toBe(Object.prototype)
  expect('get' in bitfield).toBe(false)
  expect(Object.keys(bitfield)).toEqual(['grow', 'buffer'])
  expect(bitfield.grow).toBe(8)
  expect(Object.getPrototypeOf(bitfield.buffer)).toBe(Uint8Array.prototype)
  expect(Array.from(bitfield.buffer as Uint8Array)).toEqual([0b1010_0000, 0])
  expect(copy.again).toBe(bitfield)
  expect(Object.getPrototypeOf(copy.bytes)).toBe(Uint8Array.prototype)
  expect(Array.from(copy.bytes as Uint8Array)).toEqual([97, 98])
  expect(Object.getPrototypeOf(copy.floats)).toBe(Float32Array.prototype)
  expect(Array.from(copy.floats as Float32Array)).toEqual([1.5])
  expect([...(copy.names as Map<string, number>)]).toEqual([['a', 1]])
  expect([...(copy.tags as Set<string>)]).toEqual(['x'])
  expect((copy.when as Date).getTime()).toBe(5)
  expect([(copy.pattern as RegExp).source, (copy.pattern as RegExp).flags]).toEqual(['a', 'gi'])
  const failure = copy.failure as TypeError & { code?: string }
  expect(failure).toBeInstanceOf(TypeError)
  expect([failure.message, failure.code]).toEqual(['bad', undefined])
  expect(failure.stack).toContain('bad')
  expect([copy.sparse.length, 1 in copy.sparse, copy.sparse[2]]).toEqual([3, false, 3])
  expect([copy.big, copy.notANumber]).toEqual([10n, Number.NaN])
}

const settled = async (promise: Promise<unknown>): Promise<unknown> => await promise.then((value) => value, (error: unknown) => error)

function thrownBy (run: () => unknown): unknown {
  try { run() } catch (error) { return error }
  throw new Error('nothing was thrown')
}

describe('what arrives, as Electron\'s IPC copies it', () => {
  it('what the page sends reaches main as a copy: send, invoke, sendSync and postMessage', async () => {
    const { tasks, bus, tab } = busWithTab()
    const heard: Array<[string, Progress]> = []
    for (const channel of ['send', 'post']) bus.ipcMain.on(channel, (_event: IpcEvent, value: Progress) => { heard.push([channel, value]) })
    bus.ipcMain.handle('invoke', (_event, value: Progress) => { heard.push(['invoke', value]) })
    bus.ipcMain.on('sync', (event: IpcEvent, value: Progress) => { heard.push(['sync', value]); event.returnValue = null })
    const sent = progress()
    tab.ipcRenderer.send('send', sent)
    const invoked = tab.ipcRenderer.invoke('invoke', sent)
    tab.ipcRenderer.sendSync('sync', sent)
    tab.ipcRenderer.postMessage('post', sent)
    await tasks.drain()
    await invoked
    expect(heard.map(([channel]) => channel).sort()).toEqual(['invoke', 'post', 'send', 'sync'])
    for (const [, value] of heard) expectCopy(value, sent)
  })

  it('what main sends or answers reaches the page as a copy: webContents.send, event.reply, postMessage, an invoke\'s answer and a returnValue', async () => {
    const { tasks, bus, tab } = busWithTab()
    const answer = progress()
    bus.ipcMain.handle('invoke', () => answer)
    bus.ipcMain.on('sync', (event: IpcEvent) => { event.returnValue = answer })
    bus.ipcMain.on('ask', (event: IpcEvent) => { event.reply('reply', answer) })
    const heard: Progress[] = []
    for (const channel of ['send', 'reply', 'post']) tab.ipcRenderer.on(channel, (_event: IpcRendererEvent, value: Progress) => { heard.push(value) })
    const invoked = tab.ipcRenderer.invoke('invoke')
    const returned = tab.ipcRenderer.sendSync('sync') as Progress
    tab.ipcRenderer.send('ask')
    tab.send('send', answer)
    tab.side.postMessage('post', answer)
    await tasks.drain()
    await tasks.drain()
    expect(heard).toHaveLength(3)
    for (const value of [...heard, returned, await invoked as Progress]) expectCopy(value, answer)
  })

  it('arguments are copied as one value: what two of them share they still share, and a cycle is kept', async () => {
    const { tasks, bus, tab } = busWithTab()
    const shared: Record<string, unknown> = { n: 1 }
    shared.self = shared
    let args: unknown[] = []
    bus.ipcMain.on('pair', (_event: IpcEvent, ...given: unknown[]) => { args = given })
    tab.ipcRenderer.send('pair', shared, shared)
    await tasks.drain()
    const [first, second] = args as Array<Record<string, unknown>>
    expect([first === second, first === shared, first?.self === first]).toEqual([true, false, true])
  })
})

describe('what Electron refuses', () => {
  /** What Electron's structured clone cannot copy, each as an argument of its own. */
  const refused: ReadonlyArray<[string, () => unknown]> = [
    ['a function', () => () => {}],
    ['an object holding a function', () => ({ run () {} })],
    ['an instance of a class holding a function of its own', () => Object.assign(new BitField(8), { onDone: () => {} })],
    ['a promise', () => Promise.resolve(1)],
    ['a symbol', () => Symbol('s')],
    ['a WeakMap', () => new WeakMap()],
    ['an object of the platform, which main cannot decode', platformObject]
  ]

  for (const [name, make] of refused) {
    it(`${name}: a page's send, sendSync and postMessage throw Electron's error, and its invoke rejects with it`, async () => {
      const { bus, tab } = busWithTab()
      bus.ipcMain.on('x', (event: IpcEvent) => { event.returnValue = null })
      const notCloned = { name: 'Error', message: 'An object could not be cloned.' }
      expect(thrownBy(() => { tab.ipcRenderer.send('x', make()) })).toMatchObject(notCloned)
      expect(thrownBy(() => tab.ipcRenderer.sendSync('x', make()))).toMatchObject(notCloned)
      expect(thrownBy(() => { tab.ipcRenderer.postMessage('x', { value: make() }) })).toMatchObject(notCloned)
      expect(await settled(tab.ipcRenderer.invoke('x', 1, make()))).toMatchObject(notCloned)
    })

    it(`${name}: main's webContents.send and event.reply throw Electron's error for it, and webContents.postMessage its other one`, async () => {
      const { tasks, bus, tab } = busWithTab()
      let replied: unknown
      bus.ipcMain.on('ask', (event: IpcEvent) => { replied = thrownBy(() => { event.reply('answer', make()) }) })
      expect(thrownBy(() => { tab.send('x', [make()]) })).toMatchObject({ name: 'Error', message: 'Failed to serialize arguments' })
      expect(thrownBy(() => { tab.side.postMessage('x', make()) })).toMatchObject({ name: 'Error', message: 'An object could not be cloned.' })
      tab.ipcRenderer.send('ask')
      await tasks.drain()
      expect(replied).toMatchObject({ name: 'Error', message: 'Failed to serialize arguments' })
    })
  }

  it('an answer main cannot copy rejects the invoke as Electron\'s does, and a returnValue it cannot copy throws where main sets it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, bus, tab } = busWithTab()
    bus.ipcMain.handle('answers-a-function', () => () => {})
    let thrown: unknown
    bus.ipcMain.on('sets-a-function', (event: IpcEvent) => {
      thrown = thrownBy(() => { event.returnValue = () => {} })
      event.returnValue = 'set after'
    })
    const answered = settled(tab.ipcRenderer.invoke('answers-a-function'))
    expect(tab.ipcRenderer.sendSync('sets-a-function')).toBe('set after')
    await tasks.drain()
    expect(await answered).toMatchObject({ message: "Error invoking remote method 'answers-a-function': Error: An object could not be cloned." })
    expect(thrown).toMatchObject({ name: 'Error', message: 'An object could not be cloned.' })
    errors.mockRestore()
  })

  it('nothing of a refused message is delivered', async () => {
    const { tasks, bus, tab } = busWithTab()
    const heard: unknown[] = []
    bus.ipcMain.on('x', (_event: IpcEvent, value: unknown) => { heard.push(value) })
    thrownBy(() => { tab.ipcRenderer.send('x', 1, () => {}) })
    tab.ipcRenderer.send('x', 2)
    await tasks.drain()
    expect(heard).toEqual([2])
  })
})

/**
 * An object of a class the platform makes, as a `Blob`, a `DOMMatrix` or a DOM node is in a browser: its prototype's
 * `constructor` is the engine's own code (here a bound function, whose source the engine hides as it hides a
 * `Blob`'s). Electron's main has no such classes, so its IPC refuses one even where the page's own `structuredClone`
 * would copy it; the test's `structuredClone` would copy this one as `{ size: 0 }`.
 */
function platformObject (): object {
  const prototype = { constructor: function Blob () {}.bind(null) }
  return Object.assign(Object.create(prototype) as object, { size: 0 })
}

describe('a message to a page that is only shown in the tab, which is no realm of the app\'s', () => {
  it('is copied by the browser\'s own function, which takes no other object as its `this`', () => {
    const native = globalThis.structuredClone
    vi.stubGlobal('structuredClone', function (this: unknown, value: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
      return native(value)
    })
    try {
      expect(copyPacket({ args: ['SET_PROGRESS', { value: 40 }], ports: [] }, { location: {} } as never, undefined, NOT_SERIALIZED).args).toEqual(['SET_PROGRESS', { value: 40 }])
    } finally { vi.unstubAllGlobals() }
  })
})
