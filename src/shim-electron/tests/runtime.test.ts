// The composition root: the parts built in the order seams.ts fixes, one `electron` module with every export name
// of Electron, each role's `process`, a hidden frame's runtime, and the three ways a realm gets its runtime.

import { describe, expect, it, vi } from 'vitest'
import EXPORT_DATA from '../generated/electron-exports.json'
import { createElectronRuntime, realmElectron, startPageRuntime, startSharedRuntime, type ElectronModule } from '../runtime.js'
import {
  LOAD_EVENTS, RUNTIME_GLOBAL,
  type BootConfig, type BootEnv, type BrowserWindowLike, type CreatePageHost, type IpcMainEvent, type ModuleFactory, type PageHost, type ProcessLike,
  type RealmGlobal, type RuntimeEnv, type RuntimeFactories, type RuntimeGlobal, type WindowModel
} from '../seams.js'
import { FAKE_FACTORIES, fakeAppCore, fakeEnv, fakeIpcBus, fakePageHost, fakeWindowModel, manualTasks } from './support/seam-fakes.js'
import type { Orivon } from '../../contracts/capability-api.js'

const CONFIG: BootConfig = {
  schema: 1,
  runtime: 'orivon-electron/runtime.1a2b.js',
  main: { url: 'orivon-electron/main.3c4d.js', format: 'iife' },
  preload: { url: 'orivon-electron/preload.5e6f.js', format: 'iife' },
  pages: [{ path: 'index.html', hidden: false, require: false }],
  processes: {},
  dev: false,
  files: null,
  identity: { electron: '44.0.0', chrome: '146.0.0.0', identify: true },
  appPath: '/orivon/app/.orivon/install/app',
  mainDirname: '/orivon/app/.orivon/install/app/dist'
}

const ELECTRON_SPECIFIERS = ['electron', 'electron/main', 'electron/renderer', 'electron/common', 'electron/utility', '@electron/remote', '@electron/remote/renderer']

function realmProcess (): ProcessLike {
  return { type: 'renderer', versions: { node: '24.11.1', electron: '44.0.0' }, argv: [], execPath: '/orivon/electron', env: {}, platform: 'linux' }
}

/** What an error thrown by `run` says about itself: an error is told by its name and reason, never by its class. */
function thrown (run: () => unknown): { name?: string, reason?: string, api?: string, code?: string, message?: string } {
  try { run() } catch (error) { return error as Record<string, string> }
  throw new Error('nothing was thrown')
}

function boot (given: Partial<RuntimeEnv> = {}): { env: BootEnv & { reported: unknown[] }, tasks: ReturnType<typeof manualTasks>, log: string[] } {
  const tasks = manualTasks()
  const log: string[] = []
  const env = fakeEnv(tasks, log, { config: CONFIG, global: { process: realmProcess() }, ...given }) as BootEnv & { reported: unknown[] }
  return { env, tasks, log }
}

describe('createElectronRuntime', () => {
  it('builds the parts in the order seams.ts fixes, then calls each module factory once with them, in order', () => {
    const { env } = boot()
    const order: string[] = []
    const seen: unknown[] = []
    const first: ModuleFactory = (parts) => { order.push('first'); seen.push(parts); return { Menu: 'first', shared: 'first' } }
    const second: ModuleFactory = (parts) => { order.push('second'); seen.push(parts); return { shared: 'second' } }
    const factories: RuntimeFactories = {
      ipc: (given) => { order.push('ipc'); expect(given).toMatchObject({ page: env.page, global: env.global }); return fakeIpcBus(given) },
      app: (given) => { order.push('app'); return fakeAppCore(given) },
      windows: (given) => { order.push('windows'); expect(given.ipc.ipcMain).toBeDefined(); expect(given.app.app).toBeDefined(); return fakeWindowModel(given) },
      modules: [first, second]
    }
    const runtime = createElectronRuntime(env, factories)
    expect(order).toEqual(['ipc', 'app', 'windows', 'first', 'second'])
    expect(seen).toEqual([runtime.parts, runtime.parts])
    expect(runtime.parts).toMatchObject({ orivon: env.orivon, config: CONFIG, global: env.global, page: env.page, task: env.task })
    const electron = runtime.require('electron') as ElectronModule
    expect(electron.Menu).toBe('first')
    expect(electron.shared).toBe('second')
  })

  it('answers one electron module for every specifier of it, holding the parts', () => {
    const { env } = boot()
    const runtime = createElectronRuntime(env, FAKE_FACTORIES)
    const electron = runtime.require('electron') as ElectronModule
    for (const specifier of ELECTRON_SPECIFIERS) expect(runtime.require(specifier)).toBe(electron)
    expect(electron.app).toBe(runtime.parts.app.app)
    expect(electron.ipcMain).toBe(runtime.parts.ipc.ipcMain)
    expect(electron.ipcRenderer).toBe(runtime.parts.windows.ipcRenderer)
    expect(electron.BrowserWindow).toBe(runtime.parts.windows.BrowserWindow)
  })

  it("gives every part and module the realm's electron module through the env: a throw while they are composed, the module from then on", () => {
    const { env } = boot()
    const early: unknown[] = []
    const reads: Array<() => Record<string, unknown>> = []
    const tooEarly = (given: RuntimeEnv): void => {
      reads.push(given.electron)
      early.push(thrown(() => given.electron()))
    }
    const runtime = createElectronRuntime(env, {
      ipc: (given) => { tooEarly(given); return fakeIpcBus(given) },
      app: (given) => { tooEarly(given); return fakeAppCore(given) },
      windows: (given) => { tooEarly(given); return fakeWindowModel(given) },
      modules: [(parts) => { tooEarly(parts); return { session: { defaultSession: 'the one session' } } }]
    })
    expect(early).toHaveLength(4)
    for (const error of early) expect(error).toMatchObject({ name: 'ElectronShimError', reason: 'invalid-usage', api: 'electron' })
    const electron = runtime.require('electron')
    for (const read of reads) expect(read()).toBe(electron)
    expect(runtime.parts.electron()).toBe(electron)
    expect(runtime.parts.electron().session).toEqual({ defaultSession: 'the one session' })
  })

  it('a module factory replaces a part of the same name', () => {
    const { env } = boot()
    const app = { stand: 'in' }
    const runtime = createElectronRuntime(env, { ...FAKE_FACTORIES, modules: [() => ({ app })] })
    expect((runtime.require('electron') as ElectronModule).app).toBe(app)
  })

  it('has every export name of Electron; one no part implements can be read and passed around, and throws by name when used', () => {
    const electron = createElectronRuntime(boot().env, FAKE_FACTORIES).require('electron') as ElectronModule
    for (const { name } of EXPORT_DATA.exports) {
      expect(Object.hasOwn(electron, name), name).toBe(true)
      expect(electron[name], name).toBeDefined()
    }
    const { net, WebContentsView, session } = electron
    expect([typeof net, typeof WebContentsView]).toEqual(['object', 'function'])
    expect(electron.net).toBe(net)
    expect(() => net.request).not.toThrow()
    expect(thrown(() => net.request('https://example.com'))).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'net.request' })
    expect(thrown(() => session.fromPartition('persist:x'))).toMatchObject({ name: 'ElectronShimError', api: 'session.fromPartition' })
    expect(thrown(() => new WebContentsView())).toMatchObject({ name: 'ElectronShimError', reason: 'unimplemented', api: 'WebContentsView' })
    expect(thrown(() => WebContentsView())).toMatchObject({ name: 'ElectronShimError', api: 'WebContentsView' })
    expect(thrown(() => WebContentsView.fromId(1))).toMatchObject({ name: 'ElectronShimError', api: 'WebContentsView.fromId' })
    expect(WebContentsView.name).toBe('WebContentsView')
    class Own extends WebContentsView {}
    expect(thrown(() => new Own())).toMatchObject({ name: 'ElectronShimError', api: 'WebContentsView' })
    expect({} instanceof WebContentsView).toBe(false)
  })

  it('a name Electron does not have reads undefined, and the module is what `await` answers', async () => {
    const electron = createElectronRuntime(boot().env, FAKE_FACTORIES).require('electron') as ElectronModule
    expect(electron.someLaterApi).toBeUndefined()
    expect('someLaterApi' in electron).toBe(false)
    expect(electron.then).toBeUndefined()
    expect(electron.__esModule).toBeUndefined()
    expect(await Promise.resolve(electron)).toBe(electron)
  })

  it('answers a defined module by its bare and its node: name; anything else throws MODULE_NOT_FOUND by name', () => {
    const runtime = createElectronRuntime(boot().env, FAKE_FACTORIES)
    const fs = { readFileSync: () => 'text' }
    runtime.define('fs', fs)
    expect(runtime.require('fs')).toBe(fs)
    expect(runtime.require('node:fs')).toBe(fs)
    expect(thrown(() => runtime.require('cluster'))).toMatchObject({ name: 'ElectronShimError', code: 'MODULE_NOT_FOUND' })
  })

  it("answers each role's console: the realm's own, and for main one the page's does not hear", () => {
    const printed: string[] = []
    const page = { log: (...args: unknown[]) => { printed.push(args.join(' ')) }, warn: () => {}, Console: class {} } as unknown as Console
    const runtime = createElectronRuntime(boot().env, FAKE_FACTORIES)
    runtime.define('console', page)
    expect(runtime.console('page')).toBe(page)
    expect(runtime.console('preload')).toBe(page)
    const main = runtime.console('main')
    expect(runtime.console('main')).toBe(main)
    expect(main.Console).toBe(page.Console)

    // An app that forwards each line of main's to its window, whose page prints it.
    const direct = main.log
    main.log = (...args: unknown[]) => { direct(...args); page.log('[main]', ...args) }
    const heard: string[] = []
    const own = page.log
    page.log = (...args: unknown[]) => { heard.push(args.join(' ')); own(...args) }
    main.log('started')
    expect(printed).toEqual(['started', '[main] started'])
    expect(heard).toEqual(['[main] started'])
  })

  it("answers each role's process: the realm's own for page and preload, and main's own object over it", () => {
    const { env } = boot()
    const own = env.global.process as ProcessLike
    const runtime = createElectronRuntime(env, FAKE_FACTORIES)
    expect(runtime.process('page')).toBe(own)
    expect(runtime.process('preload')).toBe(own)
    expect(runtime.process('process')).toBe(own)
    const main = runtime.process('main')
    expect(runtime.process('main')).toBe(main)
    expect(Object.getPrototypeOf(main)).toBe(own)
    expect([main.type, main.argv, main.resourcesPath, own.type]).toEqual(['browser', ['/orivon/electron'], '/orivon/app/.orivon/install', 'renderer'])
    own.versions.chrome = '146.0.0.0'
    expect(main.versions.chrome).toBe('146.0.0.0')
  })

  it("main's resourcesPath is the folder above the path app.getAppPath() answers, with no boot as with one", () => {
    const moved: RuntimeFactories['app'] = (env) => {
      const core = fakeAppCore(env)
      Object.assign(core.app, { getAppPath: () => '/orivon/app/elsewhere/app/' })
      return core
    }
    expect(createElectronRuntime(boot().env, { ...FAKE_FACTORIES, app: moved }).process('main').resourcesPath).toBe('/orivon/app/elsewhere')
    const page = startPageRuntime(FAKE_FACTORIES, openPageHost([]), { orivon: {} as Orivon, process: realmProcess() })
    expect(page.parts.app.app.getAppPath()).toBe('/orivon/app')
    expect(page.process('main').resourcesPath).toBe('/orivon')
  })

  it('leaves main without a type where identity is off, and names a realm with no process', () => {
    const { type: _type, ...untyped } = realmProcess()
    const quiet = createElectronRuntime(boot({ config: { ...CONFIG, identity: { ...CONFIG.identity, identify: false } }, global: { process: untyped } }).env, FAKE_FACTORIES)
    expect(quiet.process('main').type).toBeUndefined()
    expect(quiet.process('main').argv).toEqual(['/orivon/electron'])
    const bare = createElectronRuntime(boot({ global: {} }).env, FAKE_FACTORIES)
    expect(thrown(() => bare.process('page'))).toMatchObject({ name: 'ElectronShimError', api: 'process', message: expect.stringContaining('which Orivon gives a Web3site\'s tab before any of its scripts run') })
  })

  it("composes a hidden frame's own runtime, seated by the tab's: its own modules and process, and the frame's own ipcRenderer and current window", () => {
    const { env, tasks } = boot()
    const framePage = fakePageHost(tasks)
    const frameGlobal: RealmGlobal = { process: realmProcess(), parent: env.global }
    const frameEnv: BootEnv = { ...env, global: frameGlobal, page: framePage }
    let seatIpc: unknown
    /** The hidden window the frame is the page of. */
    const hidden = { id: 2, webContents: { id: 2 } } as unknown as BrowserWindowLike
    const windows: RuntimeFactories['windows'] = (given) => {
      const model = fakeWindowModel(given)
      const adopt: WindowModel['adopt'] = (frame) => {
        expect(frame).toEqual({ global: frameGlobal, page: framePage })
        const side = given.ipc.join(model.tab, () => frame.global)
        seatIpc = side.ipcRenderer
        return { window: hidden, ipcRenderer: side.ipcRenderer }
      }
      return { ...model, adopt }
    }
    /** What the remote module adds to `electron`, answering for the tab as it does in the tab's realm. */
    const current: ModuleFactory = () => ({ getCurrentWindow: () => 'the first window', getCurrentWebContents: () => "the tab's webContents", getGlobal: () => "main's global" })
    env.global[RUNTIME_GLOBAL] = { env, runtime: null }
    const runtime = startSharedRuntime({ ...FAKE_FACTORIES, windows, modules: [current] }, env.global)
    const fs = {}
    runtime.define('fs', fs)

    // As the runtime script evaluated in the frame composes it, over the env the frame's boot left.
    frameGlobal[RUNTIME_GLOBAL] = { env: frameEnv, runtime: null }
    const frame = startSharedRuntime(FAKE_FACTORIES, frameGlobal)
    expect(frameGlobal[RUNTIME_GLOBAL]?.runtime).toBe(frame)
    expect(seatIpc).toBeDefined()
    expect(frame.parts).toMatchObject({ orivon: env.orivon, config: CONFIG, global: frameGlobal, page: framePage })
    const tab = runtime.require('electron') as ElectronModule
    const own = frame.require('electron') as ElectronModule
    expect(own).not.toBe(tab)
    for (const specifier of ELECTRON_SPECIFIERS) expect(frame.require(specifier)).toBe(own)
    expect(own.ipcRenderer).toBe(seatIpc)
    expect(own.app).toBe(tab.app)
    expect(own.net).toBe(tab.net)
    expect(own.remote).toBe(own)
    expect(frame.parts.electron()).toBe(own)
    // In the frame the current window is the frame's own; in the tab it stays the first one.
    expect([own.getCurrentWindow(), own.getCurrentWebContents()]).toEqual([hidden, hidden.webContents])
    expect([own.remote.getCurrentWindow(), own.remote.getCurrentWebContents()]).toEqual([hidden, hidden.webContents])
    expect([tab.getCurrentWindow(), tab.getCurrentWebContents()]).toEqual(['the first window', "the tab's webContents"])
    // Main's globals are the tab's realm's, from a frame as from the tab.
    expect(own.getGlobal).toBe(tab.getGlobal)
    // What a frame's preload exposes lands on the frame's window, never on the tab's.
    const api = { ping: () => 'pong' }
    own.contextBridge.exposeInMainWorld('api', api)
    expect([frameGlobal.api, env.global.api]).toEqual([api, undefined])
    // The frame's modules are its own: what the tab's runtime script defined is not among them, and the reverse.
    expect(thrown(() => frame.require('node:fs'))).toMatchObject({ code: 'MODULE_NOT_FOUND' })
    const frameFs = {}
    frame.define('fs', frameFs)
    expect([frame.require('node:fs'), runtime.require('node:fs')]).toEqual([frameFs, fs])
    expect(frame.process('page')).toBe(frameGlobal.process)
    expect(Object.getPrototypeOf(frame.process('main'))).toBe(frameGlobal.process)
    expect(frame.process('main').type).toBe('browser')
    expect(frame.parts.app).toBe(runtime.parts.app)
  })

  it('a frame no window waits for throws, as the window model says', () => {
    const { env, tasks } = boot()
    const runtime = createElectronRuntime(env, FAKE_FACTORIES)
    expect(thrown(() => runtime.adopt({ global: {}, page: fakePageHost(tasks) }))).toMatchObject({ name: 'ElectronShimError' })
  })

  it('one start through the runtime runs in the order of the reference run in tests/seams.test.ts', async () => {
    const { env, tasks, log } = boot()
    const runtime = createElectronRuntime(env, FAKE_FACTORIES)
    const { app, ipcMain, ipcRenderer, BrowserWindow } = runtime.require('electron') as ElectronModule
    app.on('browser-window-created', (_event: unknown, window: { id: number }) => { log.push(`app: browser-window-created ${String(window.id)}`) })
    app.on('ready', () => { log.push('app: ready') })
    ipcMain.on('hello', (event: IpcMainEvent, name: string) => { log.push(`main: hello ${name}`); event.reply('welcome', name) })
    void app.whenReady().then(() => {
      log.push('main: whenReady')
      const window = new BrowserWindow({ backgroundColor: '#123456' })
      void window.loadURL('app://bundle/index.html').then(() => { log.push('main: loadURL resolved') })
      for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : window.webContents).once(event, () => { log.push(`${on}: ${event}`) })
      window.webContents.send('early', 1)
    })
    ipcRenderer.on('early', (_event: unknown, value: number) => { log.push(`renderer: early ${String(value)}`) })

    await runtime.parts.app.load()
    runtime.parts.app.ready()
    await tasks.drain()
    expect(log).toEqual([
      'app: ready', 'main: whenReady', 'page: paint #123456', 'app: browser-window-created 1', 'webContents: did-start-loading',
      'page: preload', 'page: scripts', 'page: DOMContentLoaded', 'webContents: dom-ready', 'renderer: early 1', 'window: ready-to-show',
      'page: load', 'webContents: did-frame-finish-load', 'webContents: did-finish-load', 'webContents: did-stop-loading', 'main: loadURL resolved'
    ])
  })
})

describe('startSharedRuntime', () => {
  it("composes from the boot's env and writes the runtime beside it, once", () => {
    const { env } = boot()
    const slot: RuntimeGlobal = { env, runtime: null }
    const global: RealmGlobal = { [RUNTIME_GLOBAL]: slot }
    const runtime = startSharedRuntime(FAKE_FACTORIES, global)
    expect(slot.runtime).toBe(runtime)
    expect(runtime.parts.page).toBe(env.page)
    expect(startSharedRuntime(FAKE_FACTORIES, global)).toBe(runtime)
  })

  it('names a page where no boot left an env', () => {
    expect(thrown(() => startSharedRuntime(FAKE_FACTORIES, {}))).toMatchObject({ name: 'ElectronShimError', api: RUNTIME_GLOBAL })
  })
})

/** A page host of a page with nothing held, as `page-hold.ts` builds it for a `config` of `null`. */
function openPageHost (log: string[]): CreatePageHost {
  return (env) => {
    log.push(`page host: config ${String(env.config)}`)
    const host: PageHost = {
      held: false,
      release: () => {},
      whenDomReady: async () => {},
      whenPainted: async () => {},
      whenLoaded: async () => {},
      paint: () => {},
      showError: (error) => { log.push(`showError ${String(error)}`) }
    }
    return host
  }
}

describe('startPageRuntime', () => {
  it('builds its own env over a page host that holds nothing, then loads the app and makes it ready', async () => {
    const log: string[] = []
    const reported: unknown[] = []
    const global: RealmGlobal = { orivon: {} as Orivon, process: realmProcess(), reportError: (error) => { reported.push(error) } }
    const runtime = startPageRuntime(FAKE_FACTORIES, openPageHost(log), global)
    expect(log).toEqual(['page host: config null'])
    expect(runtime.parts).toMatchObject({ orivon: global.orivon, config: null, global })
    expect(global[RUNTIME_GLOBAL]).toBeUndefined()
    await runtime.parts.app.app.whenReady()
    expect(runtime.parts.app.app.isReady()).toBe(true)
    expect(startPageRuntime(FAKE_FACTORIES, openPageHost(log), global)).toBe(runtime)
    expect(log).toHaveLength(1)

    runtime.parts.report(new Error('late'))
    expect(reported.map(String)).toEqual(['Error: late'])
    const order: string[] = []
    runtime.parts.task(() => { order.push('task') })
    order.push('after')
    await new Promise<void>((resolve) => { setTimeout(resolve, 5) })
    expect(order).toEqual(['after', 'task'])
  })

  it('answers the runtime a boot started, and names a page with no orivon', () => {
    const shared = createElectronRuntime(boot().env, FAKE_FACTORIES)
    const global: RealmGlobal = { [RUNTIME_GLOBAL]: { env: boot().env, runtime: shared } }
    expect(startPageRuntime(FAKE_FACTORIES, openPageHost([]), global)).toBe(shared)
    expect(thrown(() => startPageRuntime(FAKE_FACTORIES, openPageHost([]), {}))).toMatchObject({ name: 'ElectronShimError', message: expect.stringMatching(/window\.orivon, which only exists inside a Web3site's tab\./) })
  })

  it('a load that fails is reported, and the app is never ready', async () => {
    const reported: unknown[] = []
    const global: RealmGlobal = { orivon: {} as Orivon, process: realmProcess(), reportError: (error) => { reported.push(error) } }
    const failing: RuntimeFactories['app'] = (env) => ({ ...fakeAppCore(env), load: async () => { throw new Error('no manifest') } })
    const runtime = startPageRuntime({ ...FAKE_FACTORIES, app: failing }, openPageHost([]), global)
    await vi.waitFor(() => { expect(reported.map(String)).toEqual(['Error: no manifest']) })
    expect(runtime.parts.app.app.isReady()).toBe(false)
  })
})

describe('realmElectron', () => {
  it("answers the electron module of the realm's runtime: the boot's, else the page's own", () => {
    const shared = createElectronRuntime(boot().env, FAKE_FACTORIES)
    expect(realmElectron({ [RUNTIME_GLOBAL]: { env: boot().env, runtime: shared } })).toBe(shared.require('electron'))
    const global: RealmGlobal = { orivon: {} as Orivon, process: realmProcess() }
    const own = startPageRuntime(FAKE_FACTORIES, openPageHost([]), global)
    expect(realmElectron(global)).toBe(own.require('electron'))
    expect(thrown(() => realmElectron({}))).toMatchObject({ name: 'ElectronShimError', api: 'electron' })
  })
})
