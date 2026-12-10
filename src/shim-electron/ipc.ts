// The IPC bus `seams.ts` declares: `ipcMain`, and one side per `webContents` holding that page's `ipcRenderer` and
// its `webContents.ipc`. Main and the pages are code of one tab (or of the tab and a hidden frame of the same
// origin), so a message is a call inside the page: no capability is involved and nothing reaches the broker. The two
// directions never meet, as in Electron: what a page sends reaches main-side listeners only, and what main sends to
// a `webContents` reaches that page's `ipcRenderer` only. `seams.ts` gives the order every member keeps; this file
// also gives what an app can read off Electron's own: its error messages, the `webContents` events `ipc-message` and
// `ipc-message-sync`, an `error` listener on every `ipcMain`, and `MessageChannelMain`.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import type {
  CreateIpcBus, IpcBus, IpcHandler, IpcInvokeEvent, IpcMainEvent, IpcMainLike, IpcRendererEvent, IpcRendererLike,
  IpcSide, ModuleFactory, RealmGlobal, RuntimeEnv, SenderFrame, WebContentsLike
} from './seams.js'

export type { IpcHandler } from './seams.js'

/** What every event of Electron's IPC also is: an `Event` of a frame. */
interface FrameEvent {
  readonly type: 'frame'
  defaultPrevented: boolean
  preventDefault (): void
}
/** What a main-side listener gets first: `ports` holds the ports an `ipcRenderer.postMessage` moved, and is empty otherwise. */
export type IpcEvent = IpcMainEvent & FrameEvent & { readonly ports: readonly MessagePortMain[] }
export type IpcListener = (event: IpcEvent, ...args: any[]) => void
/** What an `ipcRenderer` listener gets first: `ports` holds the ports a `webContents.postMessage` moved. */
export type PageEvent = IpcRendererEvent & { readonly ports: readonly MessagePort[] }

export type ElectronIpcMain = IpcMainLike
export interface ElectronIpcRenderer extends IpcRendererLike {
  /** As `send`, with one message and the page `MessagePort`s it moves, which main reads off `event.ports`. Reaches no `ipc-message` listener, as Electron's does not. */
  postMessage (channel: string, message: unknown, transfer?: readonly MessagePort[]): void
  /** Does nothing: only a `<webview>` guest's host hears it, and no page here is one. */
  sendToHost (channel: string, ...args: unknown[]): void
}
/** A side as this bus makes it: `IpcSide`, and `webContents.postMessage`, which reaches the page as `send` does, with `MessagePortMain`s turned back into the page's ports. */
export interface IpcSideWithPorts extends IpcSide {
  readonly ipcRenderer: ElectronIpcRenderer
  postMessage (channel: string, message: unknown, transfer?: readonly MessagePortMain[]): void
}

/** What the bus reads of the env. */
type BusEnv = Pick<RuntimeEnv, 'global' | 'task' | 'report'>
interface Bus extends IpcBus {
  readonly ipcMain: IpcMain
  join (sender: WebContentsLike, realm?: () => RealmGlobal | undefined): IpcSideWithPorts
}

const HANDLERS = Symbol('orivon.electron.ipcHandlers')

/**
 * `ipcMain`, and each `webContents.ipc`. As Electron's: `handle` and `handleOnce` are the object's own functions, so
 * a detached call works, and a listener on `error` keeps a message on the channel `error` from throwing.
 */
class IpcMain extends EventEmitter implements IpcMainLike {
  readonly [HANDLERS] = new Map<string, IpcHandler>()
  readonly handle: (channel: string, handler: IpcHandler) => void
  readonly handleOnce: (channel: string, handler: IpcHandler) => void

  constructor (name: string) {
    super()
    const handlers = this[HANDLERS]
    this.handle = (channel, handler) => {
      if (handlers.has(channel)) throw refuse(`${name}.handle('${channel}')`, 'invalid-usage', `Attempted to register a second handler for '${channel}'`)
      if (typeof handler !== 'function') throw new TypeError(`Expected handler to be a function, but found type '${typeof handler}'`)
      handlers.set(channel, handler)
    }
    this.handleOnce = (channel, handler) => {
      this.handle(channel, (event, ...args) => { this.removeHandler(channel); return handler(event, ...args) })
    }
    this.on('error', () => {})
  }

  removeHandler (channel: string): void { this[HANDLERS].delete(channel) }
}

// ---- Copies between realms

/** One message's values: its arguments, and the ports it moves. Copied as one value, so arguments that share an object still share it. */
interface Packet { readonly args: readonly unknown[], readonly ports: readonly unknown[] }
type Clone = (value: unknown, options: { transfer: unknown[] }) => unknown

/** Electron's errors for a value it cannot copy: what a page sends or answers, and what `webContents.send` sends. */
const NOT_CLONED = 'An object could not be cloned.'
const NOT_SERIALIZED = 'Failed to serialize arguments'

/** The `structuredClone` of `realm`, which makes objects of that realm; this realm's own where it has none. */
function clonerOf (realm: RealmGlobal | undefined): Clone {
  const clone = realm?.structuredClone as Clone | undefined
  if (clone === undefined) return (value, options) => structuredClone(value, options as StructuredSerializeOptions)
  return (value, options) => clone.call(realm, value, options)
}

/** `packet` copied with `clone`, its ports moved; a value that cannot be copied throws `failure` as a plain `Error`, as Electron's does. */
function carry (clone: Clone, packet: Packet, failure: string): Packet {
  try {
    return clone(packet, { transfer: [...packet.ports] }) as Packet
  } catch {
    throw new Error(failure)
  }
}

// ---- Ports

const PORT = Symbol('orivon.electron.port')
const STARTED = Symbol('orivon.electron.portStarted')

/** The page port inside `value` when it is a `MessagePortMain`. */
const portOf = (value: unknown): MessagePort | undefined => value instanceof MessagePortMain ? value[PORT] : undefined

/** A page's transfer list, as Electron's renderer checks it: an array of `MessagePort`s, or nothing. */
function pagePorts (transfer: unknown): MessagePort[] {
  if (transfer === undefined) return []
  const isPort = (value: unknown): boolean => typeof value === 'object' && value !== null && portOf(value) === undefined &&
    typeof (value as MessagePort).postMessage === 'function' && typeof (value as MessagePort).start === 'function'
  if (!Array.isArray(transfer) || !transfer.every(isPort)) throw new TypeError('Invalid value for transfer')
  return transfer as MessagePort[]
}

/**
 * Electron's `MessagePortMain`, over one of the page's own `MessagePort`s: main holds a port as this, a page as the
 * `MessagePort` itself. Messages wait until `start()`; then each arrives as `message` with `{ data, ports }`, its
 * ports read as `MessagePortMain`s. `close` is emitted when the page's port reports its channel closed, which it does
 * where the browser fires `close` on a `MessagePort`.
 */
export class MessagePortMain extends EventEmitter {
  readonly [PORT]: MessagePort
  [STARTED] = false

  constructor (port: MessagePort) {
    super()
    this[PORT] = port
    port.addEventListener('close', () => { this.emit('close') })
  }

  start (): void {
    if (this[STARTED]) return
    this[STARTED] = true
    this[PORT].addEventListener('message', (event: MessageEvent) => {
      this.emit('message', { data: event.data as unknown, ports: event.ports.map((port) => new MessagePortMain(port)) })
    })
    this[PORT].start()
  }

  postMessage (message: unknown, transfer: readonly unknown[] = []): void {
    this[PORT].postMessage(message, transfer.map((value) => portOf(value) ?? value) as Transferable[])
  }

  close (): void { this[PORT].close() }
}

/** Electron's `MessageChannelMain`: two entangled `MessagePortMain`s over a `MessageChannel` of the page. */
export class MessageChannelMain {
  readonly port1: MessagePortMain
  readonly port2: MessagePortMain

  constructor () {
    const channel = new MessageChannel()
    this.port1 = new MessagePortMain(channel.port1)
    this.port2 = new MessagePortMain(channel.port2)
  }
}

// ---- Events

/** The event of a `handle` handler: the sender and its frame, read as the message is delivered. */
function invokeEvent (sender: WebContentsLike): IpcInvokeEvent & FrameEvent {
  const frame = sender.mainFrame
  const event: IpcInvokeEvent & FrameEvent = {
    type: 'frame', sender, senderFrame: frame, frameId: frame.routingId, processId: frame.processId,
    defaultPrevented: false,
    preventDefault: () => { event.defaultPrevented = true }
  }
  return event
}

/**
 * The event of a main-side listener. On a `send` its `returnValue` is a field. On a `sendSync`, `answer` takes it,
 * as Electron's does: the first value set answers, and reading it back answers `undefined`.
 */
function mainEvent (sender: WebContentsLike, reply: IpcMainEvent['reply'], ports: readonly MessagePortMain[], answer?: (value: unknown) => void): IpcEvent {
  const frame: SenderFrame = sender.mainFrame
  let kept: unknown
  const event: IpcEvent = {
    type: 'frame', sender, senderFrame: frame, frameId: frame.routingId, processId: frame.processId, ports, reply,
    defaultPrevented: false,
    preventDefault: () => { event.defaultPrevented = true },
    get returnValue () { return answer === undefined ? kept : undefined },
    set returnValue (value: unknown) { if (answer === undefined) kept = value; else answer(value) }
  }
  return event
}

const isAsync = (listener: unknown): boolean => Object.prototype.toString.call(listener) === '[object AsyncFunction]'

// ---- The bus

export const createIpcBus: CreateIpcBus = (env) => createBus(env)

function createBus (env: BusEnv): Bus {
  const ipcMain = new IpcMain('ipcMain')
  return { ipcMain, join: (sender, realm) => joinSide(env, ipcMain, sender, realm) }
}

function joinSide (env: BusEnv, ipcMain: IpcMain, sender: WebContentsLike, realm?: () => RealmGlobal | undefined): IpcSideWithPorts {
  const ipc = new IpcMain('webContents.ipc')
  /** Messages towards main not yet delivered, oldest first: each waits for its own task, or for a `sendSync`. */
  const waiting: Array<() => void> = []
  /** Deliveries towards the page made before `open()`; `null` once it has run. */
  let queued: Array<() => void> | null = []

  const guard = (emitter: { emit: (event: string, ...args: unknown[]) => boolean }, event: string, ...args: unknown[]): void => {
    try { emitter.emit(event, ...args) } catch (error) { env.report(error) }
  }
  const post = (run: () => void): void => {
    waiting.push(run)
    env.task(() => {
      const at = waiting.indexOf(run)
      if (at === -1) return
      waiting.splice(at, 1)
      run()
    })
  }
  /** What the page sends, as main holds it: the same values in one realm, copies made in this one from another. */
  const toMain = (packet: Packet): Packet => realm === undefined ? packet : carry(clonerOf(env.global), packet, NOT_CLONED)
  /** One answer of main's, as the page holds it. */
  const answerToPage = (value: unknown): unknown => realm === undefined ? value : carry(clonerOf(realm()), { args: [value], ports: [] }, NOT_CLONED).args[0]

  /** Delivers to main: the sender's own event when there is one, then `webContents.ipc`, then `ipcMain`, each `emit` read now. */
  const deliver = (own: string | null, channel: string, event: IpcEvent, args: readonly unknown[]): void => {
    if (own !== null) guard(sender, own, event, channel, ...args)
    guard(ipc, channel, event, ...args)
    guard(ipcMain, channel, event, ...args)
  }

  /** Sends to the page. Copied at once into the frame's realm, or into this one until the frame exists, so a value that cannot be copied throws here. */
  const toPage = (channel: string, packet: Packet, failure: string): void => {
    const there = realm?.()
    let copy = realm === undefined ? packet : carry(clonerOf(there ?? env.global), packet, failure)
    const deliverToPage = (): void => {
      env.task(() => {
        if (realm !== undefined && there === undefined) {
          const now = realm()
          try { if (now !== undefined) copy = carry(clonerOf(now), copy, failure) } catch (error) { env.report(error); return }
        }
        const event: PageEvent = { sender: ipcRenderer, ports: copy.ports as MessagePort[] }
        guard(ipcRenderer, channel, event, ...copy.args)
      })
    }
    if (queued === null) deliverToPage()
    else queued.push(deliverToPage)
  }
  const reply = (channel: string, ...args: unknown[]): void => { toPage(channel, { args, ports: [] }, NOT_SERIALIZED) }

  /** Calls the channel's handler, the sender's `webContents.ipc` one first, and settles the invoke as Electron's renderer does. */
  const answerInvoke = (channel: string, args: readonly unknown[], resolve: (value: unknown) => void, reject: (error: Error) => void): void => {
    const failed = (error: unknown): void => {
      console.error(`Error occurred in handler for '${channel}':`, error)
      reject(new Error(`Error invoking remote method '${channel}': ${String(error)}`))
    }
    const handler = ipc[HANDLERS].get(channel) ?? ipcMain[HANDLERS].get(channel)
    if (handler === undefined) {
      failed(new Error(`No handler registered for '${channel}'`))
      return
    }
    new Promise((settle) => { settle(handler(invokeEvent(sender), ...args)) }).then((value) => {
      try { resolve(answerToPage(value)) } catch (error) { failed(error) }
    }, failed)
  }

  const sendSync = (channel: string, ...args: unknown[]): unknown => {
    const { args: copies } = toMain({ args, ports: [] })
    for (let run = waiting.shift(); run !== undefined; run = waiting.shift()) run()
    const listeners = [...ipc.listeners(channel), ...ipcMain.listeners(channel)]
    const heard = listeners.length + sender.listenerCount('ipc-message-sync')
    let answered = false
    let answer: unknown
    deliver('ipc-message-sync', channel, mainEvent(sender, reply, [], (value) => {
      if (answered) return
      answer = answerToPage(value)
      answered = true
    }), copies)
    if (answered) return answer
    const api = `ipcRenderer.sendSync('${channel}')`
    if (heard === 0) {
      throw refuse(api, 'invalid-usage', `no listener is registered for '${channel}' on ipcMain or on this window's webContents.ipc. ` +
        'Register one before calling sendSync; it answers by setting event.returnValue.')
    }
    throw refuse(api, 'invalid-usage', listeners.some(isAsync)
      ? `the listener on '${channel}' is async and returned before setting event.returnValue; sendSync is answered ` +
        'synchronously, so set event.returnValue before the first await, or call ipcRenderer.invoke instead.'
      : `no listener on '${channel}' set event.returnValue. Set it (to undefined, for an empty answer) before the listener returns.`)
  }

  const ipcRenderer: ElectronIpcRenderer = Object.assign(new EventEmitter(), {
    send (channel: string, ...args: unknown[]): void {
      const { args: copies } = toMain({ args, ports: [] })
      post(() => { deliver('ipc-message', channel, mainEvent(sender, reply, []), copies) })
    },
    async invoke (channel: string, ...args: unknown[]): Promise<unknown> {
      const { args: copies } = toMain({ args, ports: [] })
      return await new Promise((resolve, reject) => { post(() => { answerInvoke(channel, copies, resolve, reject) }) })
    },
    sendSync,
    postMessage (channel: string, message: unknown, transfer?: readonly MessagePort[]): void {
      const packet = toMain({ args: [message], ports: pagePorts(transfer) })
      post(() => { deliver(null, channel, mainEvent(sender, reply, packet.ports.map((port) => new MessagePortMain(port as MessagePort))), packet.args) })
    },
    sendToHost (): void {}
  })

  return {
    ipcRenderer,
    ipc,
    send: reply,
    postMessage: (channel, message, transfer) => {
      if (transfer !== undefined && !Array.isArray(transfer)) throw new Error('Invalid value for transfer')
      const ports = (transfer ?? []).map((value) => {
        const port = portOf(value)
        if (port === undefined) throw new Error('Invalid value for transfer')
        return port
      })
      toPage(channel, { args: [message], ports }, NOT_CLONED)
    },
    open: () => {
      const deliveries = queued
      queued = null
      for (const deliverToPage of deliveries ?? []) deliverToPage()
    }
  }
}

/** What this file adds to `electron`: `ipcMain` and `MessageChannelMain`. `ipcRenderer` is the window model's, one per realm. */
export const ipcModule: ModuleFactory = (parts) => ({ ipcMain: parts.ipc.ipcMain, MessageChannelMain })

// ---- A page with no window model

/** The address of the page this realm shows. */
const pageAddress = (): string => (globalThis as { location?: Location }).location?.href ?? ''

/** The page's own `webContents` where no window model made one: `event.sender`, which a reply reaches through. It loads nothing. */
class PageContents extends EventEmitter implements WebContentsLike {
  readonly id = 1
  readonly mainFrame: SenderFrame = { get url () { return pageAddress() }, routingId: 1, processId: 1 }
  readonly side: IpcSideWithPorts
  readonly ipc: IpcMainLike

  constructor (bus: Bus) {
    super()
    this.side = bus.join(this)
    this.ipc = this.side.ipc
  }

  getURL (): string { return pageAddress() }
  send (channel: string, ...args: unknown[]): void { this.side.send(channel, ...args) }
  setWindowOpenHandler (): void {}
  async loadURL (): Promise<void> { throw refuse('webContents.loadURL', 'desktop-shell', 'this page has no window to load another page in') }
  async loadFile (): Promise<void> { throw refuse('webContents.loadFile', 'desktop-shell', 'this page has no window to load another page in') }
}

/**
 * The bus of a page that imports `electron` and has no window model: the page is its own `webContents`, open from
 * the start; a task is the realm's `setImmediate` (`setTimeout` where it has none), and an error no caller is left
 * to catch goes to the realm's `reportError`.
 */
export function createIpc (): { ipcRenderer: ElectronIpcRenderer, ipcMain: ElectronIpcMain } {
  const global = globalThis as unknown as RealmGlobal
  const bus = createBus({
    global,
    task: (run) => { if (typeof global.setImmediate === 'function') global.setImmediate(run); else setTimeout(run, 0) },
    report: (error) => { if (typeof global.reportError === 'function') global.reportError(error); else console.error(error) }
  })
  const page = new PageContents(bus)
  page.side.open()
  return { ipcRenderer: page.side.ipcRenderer, ipcMain: bus.ipcMain }
}
