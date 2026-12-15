// What crosses realms on the IPC bus, and the MessagePorts that travel with a message. Every message is copied, as
// Electron's IPC copies it (`ipc-copy.test.ts` says what arrives). A hidden window's page lives in a frame's realm:
// what it sends is copied into this realm, and what it is sent or answered is copied with the frame's own
// `structuredClone`, so each side holds objects of its own realm.

import { describe, expect, it, vi } from 'vitest'
import { MessageChannelMain, MessagePortMain, createIpcBus, ipcModule, type IpcEvent } from '../ipc.js'
import type { IpcRendererEvent, RealmGlobal } from '../seams.js'
import { Contents, busWithTab } from './support/ipc-contents.js'
import { FAKE_FACTORIES, composeParts, fakeEnv, manualTasks } from './support/seam-fakes.js'

/** A realm whose `structuredClone` keeps each value it was asked to copy. */
function realm (): RealmGlobal & { copied: unknown[] } {
  const copied: unknown[] = []
  const clone = (value: unknown, options?: StructuredSerializeOptions): unknown => { copied.push(value); return structuredClone(value, options) }
  return { copied, structuredClone: clone as <T>(value: T) => T }
}

const settled = async (promise: Promise<unknown>): Promise<unknown> => await promise.then((value) => value, (error: unknown) => error)

function thrownBy (run: () => unknown): unknown {
  try { run() } catch (error) { return error }
  throw new Error('nothing was thrown')
}

/** The page's event, as this bus makes it: with the ports that came with the message. */
type PageEvent = IpcRendererEvent & { readonly ports: readonly MessagePort[] }

describe('one realm', () => {
  it('arguments and answers are copies there too, as Electron\'s are, never the sender\'s own objects', async () => {
    const { tasks, bus, tab } = busWithTab()
    const value = { list: [1, 2] }
    const seen: unknown[] = []
    bus.ipcMain.on('send', (_event: IpcEvent, arg: unknown) => { seen.push(arg) })
    bus.ipcMain.handle('invoke', (_event, arg: unknown) => { seen.push(arg); return arg })
    bus.ipcMain.on('sync', (event: IpcEvent, arg: unknown) => { seen.push(arg); event.returnValue = arg })
    tab.ipcRenderer.on('back', (_event: PageEvent, arg: unknown) => { seen.push(arg) })
    tab.ipcRenderer.send('send', value)
    const invoked = tab.ipcRenderer.invoke('invoke', value)
    const answered = tab.ipcRenderer.sendSync('sync', value)
    tab.send('back', value)
    await tasks.drain()
    expect(seen).toHaveLength(4)
    const all = [...seen, answered, await invoked]
    expect(all).toEqual(Array(6).fill(value))
    expect(all.some((each) => each === value)).toBe(false)
  })
})

describe('another realm', () => {
  it('what the frame sends is copied with this realm\'s structuredClone; what it is sent or answered, with the frame\'s', async () => {
    const main = realm()
    const frame = realm()
    const { tasks, bus, tab: hidden } = busWithTab({ global: main }, () => frame)
    const value = { list: [1, 2] }
    const inMain: unknown[] = []
    bus.ipcMain.on('send', (_event: IpcEvent, arg: unknown) => { inMain.push(arg) })
    bus.ipcMain.handle('invoke', (_event, arg: unknown) => { inMain.push(arg); return { answer: 'invoke' } })
    bus.ipcMain.on('sync', (event: IpcEvent, arg: unknown) => { inMain.push(arg); event.returnValue = { answer: 'sync' } })
    const inFrame: unknown[] = []
    hidden.ipcRenderer.on('back', (_event: PageEvent, arg: unknown) => { inFrame.push(arg) })
    const back = { back: true }

    hidden.ipcRenderer.send('send', value)
    const invoked = hidden.ipcRenderer.invoke('invoke', value)
    expect(hidden.ipcRenderer.sendSync('sync', value)).toEqual({ answer: 'sync' })
    hidden.send('back', back)
    await tasks.drain()

    expect(await invoked).toEqual({ answer: 'invoke' })
    expect(inMain).toEqual([value, value, value])
    expect(inMain.some((each) => each === value)).toBe(false)
    expect(inFrame).toEqual([back])
    expect(inFrame[0]).not.toBe(back)
    expect([main.copied.length, frame.copied.length]).toEqual([3, 3])
  })

  it('arguments that share an object still share it after the copy: a message is copied as one value, as Electron serializes it', async () => {
    const { tasks, bus, tab: hidden } = busWithTab({ global: realm() }, () => realm())
    const shared = { n: 1 }
    let pair: unknown[] = []
    bus.ipcMain.on('pair', (_event: IpcEvent, ...args: unknown[]) => { pair = args })
    hidden.ipcRenderer.send('pair', shared, shared)
    await tasks.drain()
    expect(pair[0]).toBe(pair[1])
    expect(pair[0]).not.toBe(shared)
  })

  it('a value that cannot be copied throws at the sender with Electron\'s message, or rejects the invoke', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, env, bus, tab: hidden } = busWithTab({ global: realm() }, () => realm())
    const fn = (): void => {}
    const notCloned = { name: 'Error', message: 'An object could not be cloned.' }
    expect(thrownBy(() => { hidden.ipcRenderer.send('x', fn) })).toMatchObject(notCloned)
    expect(thrownBy(() => hidden.ipcRenderer.sendSync('x', fn))).toMatchObject(notCloned)
    expect(thrownBy(() => { hidden.ipcRenderer.postMessage('x', fn) })).toMatchObject(notCloned)
    expect(thrownBy(() => { hidden.send('x', fn) })).toMatchObject({ name: 'Error', message: 'Failed to serialize arguments' })
    const invoked = settled(hidden.ipcRenderer.invoke('x', fn))
    bus.ipcMain.handle('answers-a-function', () => fn)
    const answered = settled(hidden.ipcRenderer.invoke('answers-a-function'))
    bus.ipcMain.on('sets-a-function', (event: IpcEvent) => { event.returnValue = fn })
    expect(thrownBy(() => hidden.ipcRenderer.sendSync('sets-a-function'))).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage' })
    await tasks.drain()
    expect(await invoked).toMatchObject(notCloned)
    expect(await answered).toMatchObject({ message: "Error invoking remote method 'answers-a-function': Error: An object could not be cloned." })
    expect(env.reported.map(String)).toEqual(['Error: An object could not be cloned.'])
    errors.mockRestore()
  })

  it('a message sent to a window before its frame exists is copied into the frame once it does', async () => {
    const tasks = manualTasks()
    const bus = createIpcBus(fakeEnv(tasks))
    let frame: (RealmGlobal & { copied: unknown[] }) | undefined
    const hidden = new Contents(bus, 2, 'app://bundle/hidden.html', () => frame)
    const early = { early: true }
    hidden.send('early', early)
    frame = realm()
    const seen: unknown[] = []
    hidden.ipcRenderer.on('early', (_event: PageEvent, value: unknown) => { seen.push(value) })
    hidden.side.open()
    await tasks.drain()
    expect(seen).toEqual([early])
    expect(seen[0]).not.toBe(early)
    expect(frame.copied).toHaveLength(1)
  })
})

describe('ports', () => {
  it('MessageChannelMain: an end main hands over with webContents.postMessage reaches the page as its own MessagePort, and the two ends talk', async () => {
    const { tasks, tab } = busWithTab()
    const { port1, port2 } = new MessageChannelMain()
    const received: Array<{ message: unknown, ports: readonly MessagePort[] }> = []
    tab.ipcRenderer.on('port', (event: PageEvent, message: unknown) => { received.push({ message, ports: event.ports }) })
    tab.side.postMessage('port', 'take this end', [port2])
    await tasks.drain()
    expect(received.map(({ message, ports }) => [message, ports.length])).toEqual([['take this end', 1]])
    const pagePort = received[0]?.ports[0] as MessagePort
    expect(pagePort).not.toBeInstanceOf(MessagePortMain)
    const heard = new Promise((resolve) => { port1.once('message', resolve) })
    port1.start()
    pagePort.postMessage({ from: 'page' })
    expect(await heard).toEqual({ data: { from: 'page' }, ports: [] })
    port1.close()
  })

  it('a MessagePortMain holds its messages until start(), and a port that comes with one arrives as a MessagePortMain', async () => {
    const a = new MessageChannelMain()
    const b = new MessageChannelMain()
    const heard: Array<{ data: unknown, ports: MessagePortMain[] }> = []
    a.port2.on('message', (event: { data: unknown, ports: MessagePortMain[] }) => { heard.push(event) })
    a.port1.postMessage('with a port', [b.port1])
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(heard).toEqual([])
    const arrived = new Promise((resolve) => { a.port2.once('message', resolve) })
    a.port2.start()
    await arrived
    expect(heard.map(({ data, ports }) => [data, ports.length])).toEqual([['with a port', 1]])
    const moved = heard[0]?.ports[0] as MessagePortMain
    expect(moved).toBeInstanceOf(MessagePortMain)
    const through = new Promise((resolve) => { b.port2.once('message', resolve) })
    b.port2.start()
    moved.postMessage('through the moved end')
    expect(await through).toEqual({ data: 'through the moved end', ports: [] })
    for (const port of [a.port1, a.port2, b.port2, moved]) port.close()
  })

  it('ipcRenderer.postMessage hands main its ports as MessagePortMain on event.ports, through webContents.ipc then ipcMain, the message a copy in one realm too', async () => {
    const { tasks, bus, tab } = busWithTab()
    const channel = new MessageChannel()
    const message = { hello: 'main' }
    const events: Array<[IpcEvent, unknown]> = []
    tab.ipc.on('ports', (event: IpcEvent, value: unknown) => { events.push([event, value]) })
    bus.ipcMain.on('ports', (event: IpcEvent, value: unknown) => { events.push([event, value]) })
    tab.ipcRenderer.postMessage('ports', message, [channel.port1])
    await tasks.drain()
    expect(events).toHaveLength(2)
    const [event, value] = events[0] as [IpcEvent, unknown]
    expect(events[1]?.[0]).toBe(event)
    expect([value, value === message, events[1]?.[1]]).toEqual([message, false, value])
    expect(event.ports).toHaveLength(1)
    expect(event.ports[0]).toBeInstanceOf(MessagePortMain)
    const heard = new Promise((resolve) => { channel.port2.onmessage = (received) => { resolve(received.data) } })
    event.ports[0]?.postMessage('from main')
    expect(await heard).toBe('from main')
    channel.port2.close()
  })

  it('a transfer list that is not ports throws as Electron\'s does', () => {
    const { tab } = busWithTab()
    const channel = new MessageChannel()
    const invalid = { message: 'Invalid value for transfer' }
    expect(thrownBy(() => { tab.ipcRenderer.postMessage('x', 1, 'not a list' as never) })).toMatchObject({ name: 'TypeError', ...invalid })
    expect(thrownBy(() => { tab.ipcRenderer.postMessage('x', 1, [{}] as never) })).toMatchObject({ name: 'TypeError', ...invalid })
    expect(thrownBy(() => { tab.side.postMessage('x', 1, [channel.port1] as never) })).toMatchObject({ name: 'Error', ...invalid })
    channel.port1.close()
  })

  it('ports cross into a frame\'s realm with their message, moved by the frame\'s structuredClone', async () => {
    const frame = realm()
    const { tasks, tab: hidden } = busWithTab({ global: realm() }, () => frame)
    const { port1, port2 } = new MessageChannelMain()
    const received: Array<[readonly MessagePort[], unknown]> = []
    hidden.ipcRenderer.on('port', (event: PageEvent, message: unknown) => { received.push([event.ports, message]) })
    hidden.side.postMessage('port', { note: 1 }, [port2])
    await tasks.drain()
    const [ports, message] = received[0] as [readonly MessagePort[], unknown]
    expect(message).toEqual({ note: 1 })
    expect(frame.copied).toHaveLength(1)
    const heard = new Promise((resolve) => { port1.once('message', resolve) })
    port1.start()
    ports[0]?.postMessage('from the frame')
    expect(await heard).toEqual({ data: 'from the frame', ports: [] })
    port1.close()
  })

  it('closing one end emits close on the other, where the platform reports a closed port', async () => {
    const { port1, port2 } = new MessageChannelMain()
    const closed = new Promise((resolve) => { port2.once('close', resolve) })
    port1.close()
    await expect(closed).resolves.toBeUndefined()
  })

  it('ipcModule adds ipcMain and MessageChannelMain to electron', () => {
    const parts = composeParts(fakeEnv(manualTasks()), { ...FAKE_FACTORIES, ipc: createIpcBus })
    const exports = ipcModule(parts)
    expect(Object.keys(exports)).toEqual(['ipcMain', 'MessageChannelMain'])
    expect(exports.ipcMain).toBe(parts.ipc.ipcMain)
    expect(exports.MessageChannelMain).toBe(MessageChannelMain)
  })
})
