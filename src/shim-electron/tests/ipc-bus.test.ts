// The IPC bus of seams.ts (`createIpcBus`) against fakes of its neighbours. Each case reads an order log; tasks are
// drained by hand, so "a later task" is a line that comes after the caller's own.

import { describe, expect, it, vi } from 'vitest'
import { ElectronShimError } from '../errors.js'
import { createIpcBus, type IpcEvent } from '../ipc.js'
import { LOAD_EVENTS, type IpcInvokeEvent, type IpcMainEvent, type IpcMainLike, type IpcRendererEvent } from '../seams.js'
import { Contents, busWithTab } from './support/ipc-contents.js'
import { FAKE_FACTORIES, composeParts, fakeEnv, manualTasks } from './support/seam-fakes.js'

/** Settles `promise` into what it resolved or rejected with, so a rejection is handled before the tasks run. */
const settled = async (promise: Promise<unknown>): Promise<unknown> => await promise.then((value) => value, (error: unknown) => error)

describe('the two directions', () => {
  it('a page\'s send reaches its webContents, then webContents.ipc, then ipcMain, each message in a later task of its own, and no ipcRenderer listener', async () => {
    const { tasks, log, env, tab, bus } = busWithTab()
    tab.on('ipc-message', (_event: IpcEvent, channel: string, value: number) => { log.push(`webContents ipc-message ${channel} ${String(value)}`) })
    tab.ipc.on('note', (_event: IpcEvent, value: number) => { log.push(`webContents.ipc ${String(value)}`) })
    bus.ipcMain.on('note', (_event: IpcEvent, value: number) => { log.push(`ipcMain ${String(value)}`) })
    tab.ipcRenderer.on('note', () => { log.push('ipcRenderer heard its own send') })
    tab.ipcRenderer.send('note', 1)
    env.task(() => { log.push('a task asked between the two sends') })
    tab.ipcRenderer.send('note', 2)
    log.push('send returned')
    await tasks.drain()
    expect(log).toEqual([
      'send returned',
      'webContents ipc-message note 1', 'webContents.ipc 1', 'ipcMain 1',
      'a task asked between the two sends',
      'webContents ipc-message note 2', 'webContents.ipc 2', 'ipcMain 2'
    ])
  })

  it('webContents.send and event.reply reach that window\'s ipcRenderer only', async () => {
    const { tasks, log, bus, tab } = busWithTab()
    const other = new Contents(bus, 2, 'app://bundle/other.html')
    other.side.open()
    for (const [name, contents] of [['tab', tab], ['other', other]] as const) {
      contents.ipcRenderer.on('answer', (_event: IpcRendererEvent, value: string) => { log.push(`${name} ipcRenderer: ${value}`) })
      contents.ipc.on('answer', () => { log.push(`${name} webContents.ipc heard main`) })
    }
    bus.ipcMain.on('answer', () => { log.push('ipcMain heard main') })
    bus.ipcMain.on('ask', (event: IpcEvent, value: string) => { event.reply('answer', `reply to ${value}`) })
    other.ipcRenderer.send('ask', 'other')
    tab.send('answer', 'sent to tab')
    await tasks.drain()
    expect(log).toEqual(['tab ipcRenderer: sent to tab', 'other ipcRenderer: reply to other'])
  })

  it('a page\'s message is delivered by calling ipcMain.emit, read at each delivery, so an app that replaces it can relay every one', async () => {
    const { tasks, bus, tab } = busWithTab()
    const other = new Contents(bus, 2, 'app://bundle/other.html')
    other.side.open()
    const relayed: string[] = []
    other.ipcRenderer.on('relayed', (_event: IpcRendererEvent, channel: string, value: number) => { relayed.push(`${channel} ${String(value)}`) })
    bus.ipcMain.on('sync', (event: IpcEvent) => { event.returnValue = 'answered' })
    tab.ipcRenderer.send('note', 1)
    const emit = bus.ipcMain.emit
    bus.ipcMain.emit = function (this: IpcMainLike, channel: string | symbol, ...args: unknown[]): boolean {
      const [event, value] = args as [IpcEvent, unknown]
      if (event.sender === tab) other.send('relayed', channel, value)
      return emit.call(this, channel, ...args)
    }
    expect(tab.ipcRenderer.sendSync('sync', 2)).toBe('answered')
    tab.ipcRenderer.postMessage('port', 3)
    await tasks.drain()
    expect(relayed).toEqual(['note 1', 'sync 2', 'port 3'])
  })

  it('ipcRenderer.sendToHost is heard by the page\'s webContents as ipc-message-host, and by neither ipcMain nor the page', async () => {
    const { tasks, log, bus, tab } = busWithTab()
    bus.ipcMain.on('host', () => { log.push('ipcMain') })
    tab.ipcRenderer.on('host', () => { log.push('ipcRenderer') })
    const heard: unknown[] = []
    tab.on('ipc-message-host', (event: IpcEvent, ...rest: unknown[]) => { heard.push(event.sender === tab, ...rest) })
    const value = { n: 1 }
    expect(tab.ipcRenderer.sendToHost('host', value, 2)).toBeUndefined()
    value.n = 5
    await tasks.drain()
    expect([log, heard]).toEqual([[], [true, 'host', [{ n: 1 }, 2]]])
  })
})

describe('handlers', () => {
  it('invoke asks the sender\'s webContents.ipc handler first, then ipcMain\'s, and resolves with what it returns or resolves', async () => {
    const { tasks, bus, tab } = busWithTab()
    bus.ipcMain.handle('who', () => 'ipcMain')
    bus.ipcMain.handle('later', async () => await Promise.resolve('ipcMain, later'))
    tab.ipc.handle('who', () => 'webContents.ipc')
    const answers = Promise.all([tab.ipcRenderer.invoke('who'), tab.ipcRenderer.invoke('later')])
    await tasks.drain()
    expect(await answers).toEqual(['webContents.ipc', 'ipcMain, later'])
  })

  it('a second handle for one channel throws invalid-usage with Electron\'s message; removeHandler frees the channel', () => {
    const { bus, tab } = busWithTab()
    bus.ipcMain.handle('x', () => 1)
    let thrown: unknown
    try { bus.ipcMain.handle('x', () => 2) } catch (error) { thrown = error }
    expect(thrown).toBeInstanceOf(ElectronShimError)
    expect(thrown).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage', api: "ipcMain.handle('x')", message: "Attempted to register a second handler for 'x'" })
    expect(() => { tab.ipc.handle('x', () => 3) }).not.toThrow()
    bus.ipcMain.removeHandler('x')
    expect(() => { bus.ipcMain.handle('x', () => 4) }).not.toThrow()
  })

  it('invoke with no handler rejects with Electron\'s message for it, and main logs the error as Electron does', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, tab } = busWithTab()
    const missing = settled(tab.ipcRenderer.invoke('missing'))
    await tasks.drain()
    const error = await missing
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'Error', message: "Error invoking remote method 'missing': Error: No handler registered for 'missing'" })
    expect(errors).toHaveBeenCalledWith("Error occurred in handler for 'missing':", expect.objectContaining({ message: "No handler registered for 'missing'" }))
    errors.mockRestore()
  })

  it('handleOnce answers one invoke, then the channel has no handler', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, bus, tab } = busWithTab()
    bus.ipcMain.handleOnce('once', () => 'first')
    const answers = [settled(tab.ipcRenderer.invoke('once')), settled(tab.ipcRenderer.invoke('once'))]
    await tasks.drain()
    expect(await answers[0]).toBe('first')
    expect(await answers[1]).toMatchObject({ message: "Error invoking remote method 'once': Error: No handler registered for 'once'" })
    expect(() => { bus.ipcMain.handle('once', () => 'again') }).not.toThrow()
    errors.mockRestore()
  })

  it('invoke rejects with a new Error whose message is Electron\'s prefix and the text of what the handler threw or rejected with', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { tasks, bus, tab } = busWithTab()
    const thrown = new TypeError('bad input')
    bus.ipcMain.handle('throws', () => { throw thrown })
    bus.ipcMain.handle('rejects', async () => { await Promise.resolve(); throw new Error('later') })
    bus.ipcMain.handle('string', () => { throw 'plain text' as unknown as Error })
    const answers = ['throws', 'rejects', 'string'].map(async (channel) => await settled(tab.ipcRenderer.invoke(channel)))
    await tasks.drain()
    const [first, second, third] = await Promise.all(answers)
    expect(first).not.toBe(thrown)
    expect(first).toMatchObject({ name: 'Error', message: "Error invoking remote method 'throws': TypeError: bad input" })
    expect(second).toMatchObject({ name: 'Error', message: "Error invoking remote method 'rejects': Error: later" })
    expect(third).toMatchObject({ name: 'Error', message: "Error invoking remote method 'string': plain text" })
    expect(errors).toHaveBeenCalledWith("Error occurred in handler for 'throws':", thrown)
    errors.mockRestore()
  })

  it('handle and handleOnce are the object\'s own functions, as Electron\'s are, so a detached call works; a handler that is not a function is refused', async () => {
    const { tasks, bus, tab } = busWithTab()
    const { handle, handleOnce } = bus.ipcMain
    handle('a', () => 'a')
    handleOnce('b', () => 'b')
    const answers = Promise.all([tab.ipcRenderer.invoke('a'), tab.ipcRenderer.invoke('b')])
    await tasks.drain()
    expect(await answers).toEqual(['a', 'b'])
    expect(() => { bus.ipcMain.handle('c', 'not a function' as never) }).toThrow(new TypeError("Expected handler to be a function, but found type 'string'"))
  })

  it('ipcMain and webContents.ipc each keep a listener on error, so a message on the channel error throws nothing', async () => {
    const { tasks, log, env, bus, tab } = busWithTab()
    expect([bus.ipcMain.listenerCount('error'), tab.ipc.listenerCount('error')]).toEqual([1, 1])
    tab.ipcRenderer.send('error', 'nobody listens')
    await tasks.drain()
    expect(env.reported).toEqual([])
    bus.ipcMain.on('error', (_event: IpcEvent, value: string) => { log.push(`ipcMain error: ${value}`) })
    tab.ipcRenderer.send('error', 'heard')
    await tasks.drain()
    expect(env.reported).toEqual([])
    expect(log).toEqual(['ipcMain error: heard'])
  })
})

describe('timing', () => {
  it('invoke waits its turn behind the messages sent before it; sendSync first delivers every message still waiting, then answers at once', async () => {
    const { tasks, log, bus, tab } = busWithTab()
    bus.ipcMain.on('a', () => { log.push('main: a') })
    bus.ipcMain.handle('b', () => { log.push('main: b'); return 'b' })
    bus.ipcMain.on('c', (event: IpcEvent) => { log.push('main: c'); event.returnValue = 'c' })
    tab.ipcRenderer.send('a')
    const b = tab.ipcRenderer.invoke('b')
    log.push('page: before sendSync')
    log.push(`page: sendSync answered ${String(tab.ipcRenderer.sendSync('c'))}`)
    expect(log).toEqual(['page: before sendSync', 'main: a', 'main: b', 'main: c', 'page: sendSync answered c'])
    await tasks.drain()
    expect(await b).toBe('b')
    expect(log).toHaveLength(5)
  })

  it('sendSync answers the first returnValue a listener sets, and reading it back answers undefined, as Electron\'s does; on a send it is a field', async () => {
    const { tasks, bus, tab } = busWithTab()
    const read: unknown[] = []
    tab.on('ipc-message-sync', (event: IpcEvent, channel: string) => { if (channel === 'get') event.returnValue = 'webContents' })
    tab.ipc.on('get', (event: IpcEvent) => { event.returnValue = 'webContents.ipc'; read.push(event.returnValue) })
    bus.ipcMain.on('get', (event: IpcEvent) => { event.returnValue = undefined })
    expect(tab.ipcRenderer.sendSync('get')).toBe('webContents')
    expect(read).toEqual([undefined])
    bus.ipcMain.on('kept', (event: IpcEvent) => { event.returnValue = 5; read.push(event.returnValue) })
    tab.ipcRenderer.send('kept')
    await tasks.drain()
    expect(read).toEqual([undefined, 5])
  })

  it('sendSync throws invalid-usage naming the channel when no listener answers, and tells no listener, a silent one and an async one apart', () => {
    const { bus, tab } = busWithTab()
    const thrownBy = (channel: string): ElectronShimError => {
      try { tab.ipcRenderer.sendSync(channel) } catch (error) { return error as ElectronShimError }
      throw new Error('sendSync answered')
    }
    expect(thrownBy('nobody')).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage', api: "ipcRenderer.sendSync('nobody')", message: expect.stringMatching(/no listener/) })
    const silent = vi.fn()
    bus.ipcMain.on('silent', silent)
    expect(thrownBy('silent').message).toMatch(/set event\.returnValue/)
    expect(silent).toHaveBeenCalledTimes(1)
    bus.ipcMain.on('late', async (event: IpcEvent) => { await Promise.resolve(); event.returnValue = 1 })
    expect(thrownBy('late').message).toMatch(/async/)
  })

  it('a listener that throws is reported and stops the listeners after it on that emitter; the next emitter and the next message are delivered', async () => {
    const { tasks, log, env, bus, tab } = busWithTab()
    tab.ipc.on('x', (_event: IpcEvent, value: number) => { throw new Error(`webContents.ipc failed on ${String(value)}`) })
    tab.ipc.on('x', () => { log.push('never: after the throw on the same emitter') })
    bus.ipcMain.on('x', (_event: IpcEvent, value: number) => { log.push(`ipcMain x ${String(value)}`) })
    tab.ipcRenderer.on('y', (_event: IpcRendererEvent, value: number) => { throw new Error(`ipcRenderer failed on ${String(value)}`) })
    tab.ipcRenderer.send('x', 1)
    tab.ipcRenderer.send('x', 2)
    tab.send('y', 1)
    tab.send('y', 2)
    await tasks.drain()
    expect(log).toEqual(['ipcMain x 1', 'ipcMain x 2'])
    expect(env.reported.map(String)).toEqual([
      'Error: webContents.ipc failed on 1', 'Error: webContents.ipc failed on 2', 'Error: ipcRenderer failed on 1', 'Error: ipcRenderer failed on 2'
    ])
  })

  it('a webContents.send before open() is queued; open() schedules the queue in order, ahead of what is sent later, each in a later task', async () => {
    const tasks = manualTasks()
    const log: string[] = []
    const bus = createIpcBus(fakeEnv(tasks, log))
    const tab = new Contents(bus, 1, 'app://bundle/index.html')
    tab.ipcRenderer.on('m', (_event: IpcRendererEvent, value: string) => { log.push(`page: m ${value}`) })
    bus.ipcMain.on('ask', (event: IpcEvent) => { log.push('main: ask'); event.reply('m', 'reply') })
    tab.send('m', '1')
    tab.ipcRenderer.send('ask')
    tab.send('m', '2')
    await tasks.drain()
    expect(log).toEqual(['main: ask'])
    tab.side.open()
    tab.send('m', '3')
    tab.side.open()
    log.push('open returned')
    await tasks.drain()
    expect(log).toEqual(['main: ask', 'open returned', 'page: m 1', 'page: m 2', 'page: m reply', 'page: m 3'])
  })
})

describe('events', () => {
  it('flush has main hear what the page sent, before a task has run', () => {
    const { bus, tab } = busWithTab()
    const heard: string[] = []
    bus.ipcMain.on('note', (event: IpcMainEvent) => { heard.push(event.senderFrame.url) })
    tab.ipcRenderer.send('note')
    tab.side.flush()
    expect(heard).toHaveLength(1)
  })

  it('main\'s event: the sender, its frame with the live address, frameId, processId, reply, returnValue and ports; one object for every listener', async () => {
    const { tasks, bus, tab } = busWithTab()
    const events: IpcMainEvent[] = []
    tab.on('ipc-message', (event: IpcMainEvent) => { events.push(event) })
    tab.ipc.on('hello', (event: IpcMainEvent) => { events.push(event) })
    bus.ipcMain.on('hello', (event: IpcMainEvent) => { events.push(event) })
    tab.ipcRenderer.send('hello')
    tab.url = 'app://bundle/index.html#/settings'
    await tasks.drain()
    expect(events).toHaveLength(3)
    expect(events[1]).toBe(events[0])
    expect(events[2]).toBe(events[0])
    const event = events[0] as IpcEvent
    expect(event.sender).toBe(tab)
    expect(event.senderFrame).toBe(tab.mainFrame)
    expect(event.senderFrame.url).toBe('app://bundle/index.html#/settings')
    expect([event.frameId, event.processId, event.type, event.returnValue, event.ports]).toEqual([11, 101, 'frame', undefined, []])
    expect(typeof event.reply).toBe('function')
    expect(event.defaultPrevented).toBe(false)
    event.preventDefault()
    expect(event.defaultPrevented).toBe(true)
  })

  it('an invoke handler\'s event names the sender and its frame, and has no reply, returnValue or ports, as Electron\'s has none', async () => {
    const { tasks, bus, tab } = busWithTab()
    const events: IpcInvokeEvent[] = []
    bus.ipcMain.handle('who', (event) => { events.push(event); return 1 })
    const answer = tab.ipcRenderer.invoke('who')
    await tasks.drain()
    await answer
    expect(events[0]).toMatchObject({ sender: tab, senderFrame: tab.mainFrame, frameId: 11, processId: 101, type: 'frame' })
    expect(['reply', 'returnValue', 'ports'].filter((key) => key in (events[0] as object))).toEqual([])
  })

  it('the event a page receives: its own ipcRenderer as sender, and ports; one object for every listener', async () => {
    const { tasks, tab } = busWithTab()
    const events: IpcRendererEvent[] = []
    tab.ipcRenderer.on('hi', (event: IpcRendererEvent) => { events.push(event) })
    tab.ipcRenderer.on('hi', (event: IpcRendererEvent) => { events.push(event) })
    tab.send('hi')
    await tasks.drain()
    expect(events[1]).toBe(events[0])
    expect(events[0]).toEqual({ sender: tab.ipcRenderer, ports: [] })
  })
})

describe('the reference run of tests/seams.test.ts, with this bus in place of the fake', () => {
  it('gives the same order: main, ready, the window, one task, preload, scripts, the replayed events, and the messages', async () => {
    const tasks = manualTasks()
    const log: string[] = []
    const parts = composeParts(fakeEnv(tasks, log), { ...FAKE_FACTORIES, ipc: createIpcBus })
    const { app } = parts.app
    const { ipcMain } = parts.ipc
    const { ipcRenderer, BrowserWindow } = parts.windows

    const events: IpcMainEvent[] = []
    app.on('browser-window-created', (_event: unknown, window: { id: number }) => { log.push(`app: browser-window-created ${String(window.id)}`) })
    app.on('ready', () => { log.push('app: ready') })
    ipcMain.on('hello', (event: IpcMainEvent, name: string) => { events.push(event); log.push(`main: hello ${name}`); event.reply('welcome', name) })
    ipcMain.handle('add', (_event, a: number, b: number) => a + b)
    void app.whenReady().then(() => {
      log.push('main: whenReady')
      const window = new BrowserWindow({ backgroundColor: '#123456' })
      void window.loadURL('app://bundle/index.html').then(() => { log.push('main: loadURL resolved') })
      for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : window.webContents).once(event, () => { log.push(`${on}: ${event}`) })
      window.webContents.send('early', 1)
    })
    ipcRenderer.on('early', (_event: unknown, value: number) => { log.push(`renderer: early ${String(value)}`) })
    ipcRenderer.on('welcome', (_event: unknown, name: string) => { log.push(`renderer: welcome ${name}`) })

    await parts.app.load()
    parts.app.ready()
    await tasks.drain()
    expect(log).toEqual([
      'app: ready', 'main: whenReady', 'page: paint #123456', 'app: browser-window-created 1', 'webContents: did-start-loading',
      'page: preload', 'page: scripts', 'page: DOMContentLoaded', 'webContents: dom-ready', 'renderer: early 1', 'window: ready-to-show',
      'page: load', 'webContents: did-frame-finish-load', 'webContents: did-finish-load', 'webContents: did-stop-loading', 'main: loadURL resolved'
    ])

    log.length = 0
    ipcRenderer.on('hello', () => { log.push('renderer heard its own send') })
    ipcRenderer.send('hello', 'page')
    const sum = ipcRenderer.invoke('add', 2, 3)
    expect(log).toEqual([])
    await tasks.drain()
    expect(await sum).toBe(5)
    expect(log).toEqual(['main: hello page', 'renderer: welcome page'])
    expect(events[0]?.sender).toBe(parts.windows.tab)
    expect(events[0]?.senderFrame.url).toBe('app://bundle/index.html')
    expect(events[0]?.frameId).toBe(parts.windows.tab.mainFrame.routingId)
  })
})
