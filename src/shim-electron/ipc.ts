// The IPC bus `seams.ts` declares: `ipcMain`, and one side per `webContents` holding that page's `ipcRenderer` and
// its `webContents.ipc`. Main and the pages are code of one tab (or of the tab and a hidden frame of the same
// origin), so a message is a call inside the page: no capability is involved and nothing reaches the broker. The two
// directions never meet, as in Electron: what a page sends reaches main-side listeners only, and what main sends to
// a `webContents` reaches that page's `ipcRenderer` only. Every argument and answer is copied at the send as
// Electron's IPC copies it, in one realm as across two (`ipc-copy.ts`), so the receiver never holds the sender's
// object. `seams.ts` gives the order every member keeps; this file also gives what an app can read off Electron's own:
// its error messages, the `webContents` events `ipc-message` and `ipc-message-sync`, an `error` listener on every
// `ipcMain`, and `MessageChannelMain`.

import { draggingNow, watchDrags } from './start-drag.js'
import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { copyPacket, NOT_CLONED, NOT_SERIALIZED, type Packet } from './ipc-copy.js'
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
  /** From a `<webview>`'s guest, reaches the page that holds it: `ipc-message` on the element. From any other page nobody hears it, as in Electron. */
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
  /** What hears main in the place of `ipcRenderer`'s listeners (`IpcSide.relay`). */
  let relayed: Parameters<IpcSide['relay']>[0]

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
  /** The page's realm: the frame's for a window whose page is not the tab's, else main's own. */
  const page = (): RealmGlobal => realm?.() ?? env.global
  /** What the page sends, as main holds it: Electron's copy, made in main's realm from the page's own values. */
  const toMain = (packet: Packet): Packet => copyPacket(packet, env.global, page(), NOT_CLONED)
  /** One answer of main's, as the page holds it. */
  const answerToPage = (value: unknown): unknown => copyPacket({ args: [value], ports: [] }, page(), env.global, NOT_CLONED).args[0]

  /** Delivers to main: the sender's own event when there is one, then `webContents.ipc`, then `ipcMain`, each `emit` read now. */
  const deliver = (own: string | null, channel: string, event: IpcEvent, args: readonly unknown[]): void => {
    if (own !== null) guard(sender, own, event, channel, ...args)
    guard(ipc, channel, event, ...args)
    guard(ipcMain, channel, event, ...args)
  }

  /** Sends to the page. Copied at once into the page's realm, or into main's until the frame exists, so a value that cannot be copied throws here. */
  const toPage = (channel: string, packet: Packet, failure: string): void => {
    const there = realm?.()
    let copy = copyPacket(packet, there ?? env.global, env.global, failure)
    const deliverToPage = (): void => {
      env.task(() => {
        if (realm !== undefined && there === undefined) {
          const now = realm()
          try { if (now !== undefined) copy = copyPacket(copy, now, env.global, failure) } catch (error) { env.report(error); return }
        }
        if (relayed !== undefined) {
          relayed(channel, copy.args, copy.ports)
          return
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

  /** A destroyed window's page is gone in Electron: where its scripts still run here, main hears nothing more of them. */
  const gone = (): boolean => (sender as { isDestroyed?: () => boolean }).isDestroyed?.() === true

  const sendSync = (channel: string, ...args: unknown[]): unknown => {
    if (gone()) return undefined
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
      if (gone()) return
      const { args: copies } = toMain({ args, ports: [] })
      const run = (): void => { deliver('ipc-message', channel, mainEvent(sender, reply, []), copies) }
      if (!draggingNow()) { post(run); return }
      // Main hears a message sent during a `dragstart` inside it, which is where `startDrag` can work (`start-drag.ts`).
      for (let before = waiting.shift(); before !== undefined; before = waiting.shift()) before()
      run()
    },
    async invoke (channel: string, ...args: unknown[]): Promise<unknown> {
      if (gone()) return await new Promise(() => {})
      const { args: copies } = toMain({ args, ports: [] })
      return await new Promise((resolve, reject) => { post(() => { answerInvoke(channel, copies, resolve, reject) }) })
    },
    sendSync,
    postMessage (channel: string, message: unknown, transfer?: readonly MessagePort[]): void {
      if (gone()) return
      const packet = toMain({ args: [message], ports: pagePorts(transfer) })
      post(() => { deliver(null, channel, mainEvent(sender, reply, packet.ports.map((port) => new MessagePortMain(port as MessagePort))), packet.args) })
    },
    sendToHost (channel: string, ...args: unknown[]): void {
      const { args: copies } = toMain({ args, ports: [] })
      post(() => { guard(sender, 'ipc-message-host', mainEvent(sender, reply, []), channel, copies) })
    }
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
    relay: (to) => { relayed = to },
    reset: () => {
      ipcRenderer.removeAllListeners()
      queued ??= []
    },
    open: () => {
      watchDrags(page())
      const deliveries = queued
      queued = null
      for (const deliverToPage of deliveries ?? []) deliverToPage()
    }
  }
}

/** What this file adds to `electron`: `ipcMain` and `MessageChannelMain`. `ipcRenderer` is the window model's, one per realm. */
export const ipcModule: ModuleFactory = (parts) => ({ ipcMain: parts.ipc.ipcMain, MessageChannelMain })
