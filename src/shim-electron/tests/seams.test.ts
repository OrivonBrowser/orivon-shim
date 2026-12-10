// The seams are types, so what this file proves is that they can be built: a fake of every part, written from
// seams.ts alone, type-checks where the real part is asked for, the fakes compose in the stated order, and one app
// start runs through them in the order the comments there give.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ElectronShimError } from '../errors.js'
import {
  BOOT_GLOBAL, HELD_KIND_ATTRIBUTE, HELD_SCRIPT_TYPE, LOAD_EVENTS, RUNTIME_GLOBAL,
  type BootConfig, type BootEnv, type BootStep, type BundleRole, type ElectronExports, type FrameJoin, type IpcMainEvent,
  type ModuleFactory, type ProcessLike, type RealmGlobal, type RuntimeApi, type RuntimeFactories, type RuntimeGlobal,
  type RuntimeEnv, type RuntimeParts
} from '../seams.js'
import {
  FAKE_FACTORIES, composeParts, createFakePageHost, fakeEnv, fakeIpcBus, fakePageHost, manualTasks
} from './support/seam-fakes.js'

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

/** A runtime over composed parts, as small as the type allows: a table of modules and the role's `process`. */
function fakeRuntimeApi (parts: RuntimeParts, modules: readonly ModuleFactory[]): RuntimeApi {
  const electron: ElectronExports = Object.assign(
    { app: parts.app.app, ipcMain: parts.ipc.ipcMain, ipcRenderer: parts.windows.ipcRenderer, BrowserWindow: parts.windows.BrowserWindow },
    ...modules.map((module) => module(parts))
  )
  const table = new Map<string, unknown>([['electron', electron], ['electron/main', electron], ['@electron/remote', electron]])
  const own = parts.global.process as ProcessLike
  const main: ProcessLike = Object.assign(Object.create(own) as ProcessLike, { type: 'browser', resourcesPath: '/orivon/app/.orivon/install', argv: [own.execPath] })
  const api: RuntimeApi = {
    parts,
    require: (specifier) => {
      const name = specifier.replace(/^node:/, '')
      if (!table.has(name)) throw Object.assign(new Error(`Cannot find module '${specifier}'`), { code: 'MODULE_NOT_FOUND' })
      return table.get(name)
    },
    define: (specifier, exports) => { table.set(specifier, exports) },
    process: (role: BundleRole) => role === 'main' ? main : own,
    adopt: (frame: FrameJoin): RuntimeGlobal => {
      const seat = parts.windows.adopt(frame)
      const env: BootEnv = { ...parts, config: CONFIG, global: frame.global, page: frame.page }
      return { env, runtime: { ...api, require: (specifier) => specifier === 'electron' ? { ...electron, ipcRenderer: seat.ipcRenderer } : api.require(specifier) } }
    }
  }
  return api
}

afterEach(() => { delete (globalThis as unknown as RealmGlobal)[BOOT_GLOBAL] })

describe('the seams of the Electron runtime', () => {
  it('names the two globals and the held-script marks a build writes', () => {
    expect([BOOT_GLOBAL, RUNTIME_GLOBAL, HELD_SCRIPT_TYPE, HELD_KIND_ATTRIBUTE]).toEqual(['__orivonElectronBoot', '__orivonElectron', 'orivon/held', 'data-orivon-type'])
  })

  it('boot.ts defines the boot function, which starts nothing in a realm that has no orivon', async () => {
    await import('../boot.js')
    const realm = globalThis as unknown as RealmGlobal
    const boot = realm[BOOT_GLOBAL]
    expect(typeof boot).toBe('function')
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    expect(boot?.(CONFIG)).toBeUndefined()
    await vi.waitFor(() => { expect(info).toHaveBeenCalledTimes(1) })
    expect(String(info.mock.calls[0]?.[0])).toContain('window.orivon')
    expect(realm[RUNTIME_GLOBAL]).toBeUndefined()
    info.mockRestore()
  })

  it('a fake of every part composes into the one object, each built from the parts before it', () => {
    const tasks = manualTasks()
    const env = fakeEnv(tasks)
    const factories: RuntimeFactories = FAKE_FACTORIES
    const parts: RuntimeParts = composeParts(env, factories)
    expect(parts.page).toBe(env.page)
    expect(parts.windows.ipcRenderer).toBeDefined()
    expect(parts.windows.all()).toEqual([])
    expect(parts.app.app.isReady()).toBe(false)
    expect(createFakePageHost({ orivon: env.orivon, config: null, global: env.global, task: tasks.task, report: env.report }).held).toBe(true)
  })

  it('one start runs in the stated order: main, ready, the window, one task, preload, scripts, the replayed events', async () => {
    const tasks = manualTasks()
    const log: string[] = []
    const parts = composeParts(fakeEnv(tasks, log, { config: CONFIG }))
    const { app } = parts.app
    const { ipcMain } = parts.ipc
    const { ipcRenderer, BrowserWindow } = parts.windows

    // What main does as its bundle is evaluated.
    const events: IpcMainEvent[] = []
    app.on('browser-window-created', (_event: unknown, window: { id: number }) => { log.push(`app: browser-window-created ${String(window.id)}`) })
    app.on('ready', () => { log.push('app: ready') })
    ipcMain.on('hello', (event: IpcMainEvent, name: string) => { events.push(event); log.push(`main: hello ${name}`); event.reply('welcome', name) })
    ipcMain.handle('add', (_event, a: number, b: number) => a + b)
    void app.whenReady().then(() => {
      log.push('main: whenReady')
      const window = new BrowserWindow({ backgroundColor: '#123456' })
      void window.loadURL('app://bundle/index.html').then(() => { log.push('main: loadURL resolved') })
      // Registered after loadURL, and still in time: the load waits one task.
      for (const { on, event } of LOAD_EVENTS) (on === 'window' ? window : window.webContents).once(event, () => { log.push(`${on}: ${event}`) })
      window.webContents.send('early', 1)
    })
    // What the preload does: it runs while the page is held, as the first step of the release.
    ipcRenderer.on('early', (_event: unknown, value: number) => { log.push(`renderer: early ${String(value)}`) })
    ipcRenderer.on('welcome', (_event: unknown, name: string) => { log.push(`renderer: welcome ${name}`) })

    await parts.app.load()
    expect(parts.page.held).toBe(true)
    parts.app.ready()
    expect(log).toEqual(['app: ready'])
    await tasks.drain()

    expect(log).toEqual([
      'app: ready',
      'main: whenReady',
      'page: paint #123456',
      'app: browser-window-created 1',
      'webContents: did-start-loading',
      'page: preload',
      'page: scripts',
      'page: DOMContentLoaded',
      'webContents: dom-ready',
      'renderer: early 1',
      'window: ready-to-show',
      'page: load',
      'webContents: did-frame-finish-load',
      'webContents: did-finish-load',
      'webContents: did-stop-loading',
      'main: loadURL resolved'
    ])
    expect(parts.page.held).toBe(false)

    // The two directions do not meet, a send is a later task, an invoke waits its turn behind it.
    log.length = 0
    const args = { name: 'page' }
    ipcRenderer.on('hello', () => { log.push('renderer heard its own send') })
    ipcRenderer.send('hello', args.name)
    const sum = ipcRenderer.invoke('add', 2, 3)
    expect(log).toEqual([])
    await tasks.drain()
    expect(await sum).toBe(5)
    expect(log).toEqual(['main: hello page', 'renderer: welcome page'])
    expect(events[0]?.sender).toBe(parts.windows.tab)
    expect(events[0]?.senderFrame.url).toBe('app://bundle/index.html')
    expect(events[0]?.frameId).toBe(parts.windows.tab.mainFrame.routingId)
    expect(parts.windows.all()).toHaveLength(1)
    expect(() => new BrowserWindow({})).toThrow(ElectronShimError)
  })

  it('sendSync answers at once, after the sends still waiting; a listener that throws is reported and the next message arrives', async () => {
    const tasks = manualTasks()
    const env = fakeEnv(tasks)
    const parts = composeParts(env)
    const order: string[] = []
    parts.windows.tab.ipc.on('first', () => { order.push('webContents.ipc: first') })
    parts.ipc.ipcMain.on('first', () => { order.push('ipcMain: first'); throw new Error('listener failed') })
    parts.ipc.ipcMain.on('second', () => { order.push('ipcMain: second') })
    parts.ipc.ipcMain.on('ask', (event: IpcMainEvent) => { order.push('ipcMain: ask'); event.returnValue = undefined })
    parts.windows.ipcRenderer.send('first')
    parts.windows.ipcRenderer.send('second')
    expect(parts.windows.ipcRenderer.sendSync('ask')).toBeUndefined()
    expect(order).toEqual(['webContents.ipc: first', 'ipcMain: first', 'ipcMain: second', 'ipcMain: ask'])
    expect(env.reported.map(String)).toEqual(['Error: listener failed'])
    expect(() => parts.windows.ipcRenderer.sendSync('nobody')).toThrow(ElectronShimError)
    await tasks.drain()
    expect(order).toHaveLength(4)
  })

  it('a side that joins from another realm gets copies, made in the receiving realm', async () => {
    const tasks = manualTasks()
    const env = fakeEnv(tasks)
    const bus = fakeIpcBus(env)
    const cloned: unknown[] = []
    const frame: RealmGlobal = { structuredClone: (value) => { cloned.push(value); return structuredClone(value) } }
    const sender = composeParts(env).windows.tab
    const side = bus.join(sender, () => frame)
    const seen: unknown[] = []
    bus.ipcMain.on('from-frame', (_event: unknown, value: unknown) => { seen.push(value) })
    side.ipcRenderer.on('to-frame', (_event: unknown, value: unknown) => { seen.push(value) })
    const sent = { list: [1, 2] }
    side.ipcRenderer.send('from-frame', sent)
    side.open()
    side.send('to-frame', sent)
    await tasks.drain()
    expect(seen).toEqual([sent, sent])
    expect(seen[0]).not.toBe(sent)
    expect(seen[1]).not.toBe(sent)
    expect(cloned).toEqual([sent])
  })

  it('an error shown while the page is held is an overlay, and a window that loads later still releases the page', async () => {
    const tasks = manualTasks()
    const log: string[] = []
    const page = fakePageHost(tasks, log)
    page.showError(new Error('main threw'))
    expect(page.held).toBe(true)
    page.release()
    page.release()
    await tasks.drain()
    await expect(Promise.all([page.whenDomReady(), page.whenPainted(), page.whenLoaded()])).resolves.toBeDefined()
    page.paint('#000')
    page.showError(new Error('late'))
    expect(log).toEqual(['page: overlay Error: main threw', 'page: preload', 'page: scripts', 'page: DOMContentLoaded', 'page: load', 'page: logged Error: late'])
  })

  it('a runtime over the parts answers one electron to every bundle and each role its process', () => {
    const tasks = manualTasks()
    const own: ProcessLike = { type: 'renderer', versions: { node: '24.11.1', electron: '44.0.0' }, argv: [], execPath: '', env: {}, platform: 'linux' }
    const env = fakeEnv(tasks, [], { config: CONFIG, global: { process: own } }) as RuntimeEnv & BootEnv
    const parts = composeParts(env)
    const menu: ModuleFactory = (given) => ({ Menu: class Menu {}, windows: () => given.windows.all().length })
    const identity: BootStep = (given) => { (given.global.process as ProcessLike).versions.chrome = given.config.identity.chrome }
    void identity(env)

    const global: RuntimeGlobal = { env, runtime: null }
    global.runtime = fakeRuntimeApi(parts, [menu])
    const realm: RealmGlobal = { ...env.global, [RUNTIME_GLOBAL]: global }
    const api = realm[RUNTIME_GLOBAL]?.runtime as RuntimeApi

    const electron = api.require('electron') as Record<string, unknown>
    expect(api.require('electron/main')).toBe(electron)
    expect(api.require('@electron/remote')).toBe(electron)
    expect(electron.ipcMain).toBe(parts.ipc.ipcMain)
    expect(typeof electron.Menu).toBe('function')
    api.define('fs', { readFileSync: () => 'text' })
    expect(api.require('node:fs')).toBe(api.require('fs'))
    expect(() => api.require('cluster')).toThrow(expect.objectContaining({ code: 'MODULE_NOT_FOUND' }))

    expect(api.process('page')).toBe(own)
    expect(api.process('preload')).toBe(own)
    const main = api.process('main')
    expect([main.type, main.argv, main.versions.chrome, own.type]).toEqual(['browser', [''], '146.0.0.0', 'renderer'])
    expect(Object.getPrototypeOf(main)).toBe(own)
    expect(() => api.adopt({ global: {}, page: fakePageHost(tasks) })).toThrow(ElectronShimError)
  })
})
