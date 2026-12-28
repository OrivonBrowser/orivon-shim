// Fakes of the parts `seams.ts` declares, for the unit tests of this folder: each does what the comments there
// say and nothing more, with no DOM and no timers. A part's own test imports the fakes of its neighbours and
// passes them where the real ones would go.

import { EventEmitter } from '../../emitter.js'
import { refuse } from '../../errors.js'
import type {
  AppCore, AppLike, BrowserWindowLike, CreateAppCore, CreateIpcBus, CreatePageHost, CreateWindowModel, Emitter, IpcBus,
  IpcHandler, IpcInvokeEvent, IpcMainEvent, IpcMainLike, IpcRendererEvent, IpcRendererLike, IpcSide, PageHost,
  RealmGlobal, RuntimeEnv, RuntimeFactories, RuntimeParts, SenderFrame, WebContentsLike, WindowModel
} from '../../seams.js'
import type { Orivon } from '../../../contracts/capability-api.js'

/** `RuntimeEnv.task` as a queue the test drains: every task runs in the order asked, with the microtasks it left settled before the next. */
export interface ManualTasks {
  task: (run: () => void) => void
  /** Runs tasks until none is left. */
  drain: () => Promise<void>
}

export function manualTasks (): ManualTasks {
  const queue: Array<() => void> = []
  const settle = async (): Promise<void> => { await new Promise<void>((resolve) => { setImmediate(resolve) }) }
  return {
    task: (run) => { queue.push(run) },
    drain: async () => {
      await settle()
      for (let run = queue.shift(); run !== undefined; run = queue.shift()) {
        run()
        await settle()
      }
    }
  }
}

/** An env over fakes: no boot config unless one is given, a page that is held, an `electron` module with no member, errors kept in `reported`. */
export function fakeEnv (tasks: ManualTasks, log: string[] = [], given: Partial<RuntimeEnv> = {}): RuntimeEnv & { reported: unknown[] } {
  const reported: unknown[] = []
  const electron = {}
  const base = {
    orivon: {} as Orivon,
    config: null,
    global: {} as RealmGlobal,
    task: tasks.task,
    report: (error: unknown) => { reported.push(error) },
    electron: () => electron,
    ...given
  }
  return { ...base, page: given.page ?? fakePageHost(base, log), reported }
}

/** A held page. Each step of `release()` writes its name to `log`, so a test reads one order across the parts. */
export function fakePageHost (env: Pick<RuntimeEnv, 'task'>, log: string[] = []): PageHost {
  const gate = (): { promise: Promise<void>, open: () => void } => {
    let open = (): void => {}
    const promise = new Promise<void>((resolve) => { open = resolve })
    return { promise, open }
  }
  const dom = gate()
  const painted = gate()
  const loaded = gate()
  let held = true
  const steps = [
    () => { log.push('page: preload') },
    () => { log.push('page: scripts') },
    () => { log.push('page: DOMContentLoaded'); dom.open() },
    () => { painted.open() },
    () => { log.push('page: load'); loaded.open() }
  ]
  // Two tasks between steps, as the real host leaves: what waited on a promise, and the tasks it asked for, run first.
  const next = (): void => {
    const step = steps.shift()
    if (step !== undefined) env.task(() => { env.task(() => { step(); next() }) })
  }
  return {
    get held () { return held },
    release: () => {
      if (!held) return
      held = false
      next()
    },
    whenDomReady: async () => { await dom.promise },
    whenPainted: async () => { await painted.promise },
    whenLoaded: async () => { await loaded.promise },
    paint: (backgroundColor) => { if (held) log.push(`page: paint ${backgroundColor}`) },
    showError: (error) => { log.push(`page: ${held ? 'overlay' : 'logged'} ${String(error)}`) }
  }
}
export const createFakePageHost: CreatePageHost = (env) => fakePageHost(env)

class FakeIpcMain extends EventEmitter implements IpcMainLike {
  readonly handlers = new Map<string, IpcHandler>()
  handle (channel: string, handler: IpcHandler): void {
    if (this.handlers.has(channel)) throw refuse(`ipcMain.handle('${channel}')`, 'invalid-usage', `'${channel}' has a handler`)
    this.handlers.set(channel, handler)
  }

  handleOnce (channel: string, handler: IpcHandler): void {
    this.handle(channel, (event, ...args) => { this.handlers.delete(channel); return handler(event, ...args) })
  }

  removeHandler (channel: string): void { this.handlers.delete(channel) }
}

/** The bus of `seams.ts`: two directions that do not meet, one task per message, a queue towards a page until `open()`. */
export const fakeIpcBus: CreateIpcBus = (env) => {
  const ipcMain = new FakeIpcMain()
  const bus: IpcBus = {
    ipcMain,
    join (sender, realm) {
      const own = (env.global.structuredClone ?? structuredClone) as <T>(value: T) => T
      const toMain = <T>(value: T): T => realm === undefined ? value : own(value)
      const toPage = <T>(value: T): T => realm === undefined ? value : (realm()?.structuredClone ?? own)(value)
      const ipc = new FakeIpcMain()
      const waiting: Array<() => void> = []
      const queued: Array<() => void> = []
      let opened = false
      const emit = (emitter: Emitter, channel: string, ...args: unknown[]): void => {
        try { emitter.emit(channel, ...args) } catch (error) { env.report(error) }
      }
      /** One message towards main: it waits its turn, and `sendSync` runs every one still waiting first. */
      const post = (run: () => void): void => {
        waiting.push(run)
        env.task(() => { const at = waiting.indexOf(run); if (at !== -1) { waiting.splice(at, 1); run() } })
      }
      const toRenderer = (channel: string, args: unknown[]): void => {
        const event: IpcRendererEvent = { sender: ipcRenderer, ports: [] }
        const deliver = (): void => { env.task(() => { emit(ipcRenderer, channel, event, ...args.map(toPage)) }) }
        if (opened) deliver()
        else queued.push(deliver)
      }
      const mainEvent = (): IpcMainEvent => ({
        sender,
        senderFrame: sender.mainFrame,
        frameId: sender.mainFrame.routingId,
        processId: sender.mainFrame.processId,
        reply: (channel, ...args) => { toRenderer(channel, args) },
        returnValue: undefined,
        ports: []
      })
      const ipcRenderer: IpcRendererLike = Object.assign(new EventEmitter(), {
        send: (channel: string, ...args: unknown[]): void => {
          const copies = args.map(toMain)
          post(() => { const event = mainEvent(); emit(ipc, channel, event, ...copies); emit(ipcMain, channel, event, ...copies) })
        },
        invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
          const copies = args.map(toMain)
          return await new Promise((resolve, reject) => {
            post(() => {
              const handler = ipc.handlers.get(channel) ?? ipcMain.handlers.get(channel)
              if (handler === undefined) { reject(refuse(`ipcRenderer.invoke('${channel}')`, 'invalid-usage', `'${channel}' has no handler`)); return }
              const event: IpcInvokeEvent = mainEvent()
              new Promise((resolve) => { resolve(handler(event, ...copies)) }).then((value) => { resolve(toPage(value)) }, reject)
            })
          })
        },
        sendSync: (channel: string, ...args: unknown[]): unknown => {
          for (let run = waiting.shift(); run !== undefined; run = waiting.shift()) run()
          let answered = false
          let answer: unknown
          const event: IpcMainEvent = {
            ...mainEvent(),
            get returnValue () { return answer },
            set returnValue (value: unknown) { answered = true; answer = value }
          }
          const copies = args.map(toMain)
          emit(ipc, channel, event, ...copies)
          emit(ipcMain, channel, event, ...copies)
          if (!answered) throw refuse(`ipcRenderer.sendSync('${channel}')`, 'invalid-usage', `no listener on '${channel}' set event.returnValue`)
          return toPage(answer)
        },
        postMessage: (channel: string, message: unknown): void => { ipcRenderer.send(channel, message) },
        sendToHost: (): void => {}
      })
      const side: IpcSide = {
        ipcRenderer,
        ipc,
        send: (channel, ...args) => { toRenderer(channel, args) },
        postMessage: (channel, message) => { toRenderer(channel, [message]) },
        open: () => {
          opened = true
          for (const deliver of queued.splice(0)) deliver()
        },
        relay: () => {},
        flush: () => {},
        reset: () => {
          ipcRenderer.removeAllListeners()
          opened = false
        }
      }
      return side
    }
  }
  return bus
}

/** `app` with nothing to fetch: `load()` resolves at once. Its app path is the boot config's, and the private folder where there is none. */
export const fakeAppCore: CreateAppCore = (env) => {
  let ready = false
  let resolveReady = (): void => {}
  const whenReady = new Promise<void>((resolve) => { resolveReady = resolve })
  const app: AppLike = Object.assign(new EventEmitter(), {
    getAppPath: () => env.config?.appPath ?? '/orivon/app',
    isReady: () => ready,
    whenReady: async () => { await whenReady }
  })
  const core: AppCore = {
    app,
    load: async () => {},
    sandboxed: () => false,
    ready: () => {
      if (ready) return
      ready = true
      resolveReady()
      app.emit('ready', {}, {})
    },
    windowCreated: (window) => { app.emit('browser-window-created', {}, window) },
    windowClosed: () => {}
  }
  return core
}

/** One window, the tab's, loaded through the env's page host in the order of `LOAD_EVENTS`. A second window throws, as with one page. */
export const fakeWindowModel: CreateWindowModel = (env) => {
  const windows: BrowserWindowLike[] = []
  let address = ''

  class FakeWebContents extends EventEmitter implements WebContentsLike {
    readonly id = 1
    readonly mainFrame: SenderFrame = { get url () { return address }, routingId: 1, processId: 1 }
    readonly side: IpcSide = env.ipc.join(this)
    readonly ipc = this.side.ipc
    opener: Parameters<WebContentsLike['setWindowOpenHandler']>[0] | undefined
    getURL (): string { return address }
    send (channel: string, ...args: unknown[]): void { this.side.send(channel, ...args) }
    setWindowOpenHandler (handler: Parameters<WebContentsLike['setWindowOpenHandler']>[0]): void { this.opener = handler }
    async loadFile (path: string): Promise<void> { await this.loadURL(`file://${env.config?.appPath ?? ''}/${path}`) }
    async loadURL (url: string): Promise<void> {
      address = url
      await new Promise<void>((resolve) => { env.task(resolve) })
      this.emit('did-start-loading')
      env.page.release()
      await env.page.whenDomReady()
      this.side.open()
      this.emit('dom-ready')
      await env.page.whenPainted()
      windows[0]?.emit('ready-to-show')
      await env.page.whenLoaded()
      this.emit('did-frame-finish-load', {}, true, 1, 1)
      this.emit('did-finish-load')
      this.emit('did-stop-loading')
    }
  }
  const tab = new FakeWebContents()

  class FakeBrowserWindow extends EventEmitter implements BrowserWindowLike {
    readonly id: number
    readonly webContents: WebContentsLike = tab
    constructor (options: { backgroundColor?: string, title?: string } = {}) {
      super()
      if (windows.length > 0) throw refuse('BrowserWindow', 'desktop-shell', `window ${String(windows.length + 1)} (${options.title ?? 'untitled'}) has no page`)
      this.id = windows.push(this)
      if (options.backgroundColor !== undefined) env.page.paint(options.backgroundColor)
      env.app.windowCreated(this)
    }

    async loadURL (url: string): Promise<void> { await tab.loadURL(url) }
    async loadFile (path: string): Promise<void> { await tab.loadFile(path) }
  }

  const model: WindowModel = {
    BrowserWindow: FakeBrowserWindow,
    tab,
    ipcRenderer: tab.side.ipcRenderer,
    all: () => windows,
    adopt: () => { throw refuse('BrowserWindow', 'not-built', 'the fake window model has no hidden frames') }
  }
  return model
}

export const FAKE_FACTORIES: RuntimeFactories = { ipc: fakeIpcBus, app: fakeAppCore, windows: fakeWindowModel, modules: [] }

/** The parts built in the order `RuntimeParts` states, each from what came before it. */
export function composeParts (env: RuntimeEnv, factories: Pick<RuntimeFactories, 'ipc' | 'app' | 'windows'> = FAKE_FACTORIES): RuntimeParts {
  const ipc = factories.ipc(env)
  const app = factories.app(env)
  const windows = factories.windows({ ...env, ipc, app })
  return { ...env, ipc, app, windows }
}
