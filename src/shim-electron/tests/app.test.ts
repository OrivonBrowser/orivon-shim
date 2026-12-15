import { describe, expect, it, vi } from 'vitest'
import { createAppCore, USER_DATA_PATH, type ElectronApp } from '../app.js'
import { ElectronShimError } from '../errors.js'
import { LOAD_EVENTS, type BootConfig, type IpcMainEvent, type RealmGlobal, type RuntimeEnv } from '../seams.js'
import { realPage } from './support/real-page.js'
import { composeParts, fakeEnv, fakeIpcBus, fakeWindowModel, manualTasks, type ManualTasks } from './support/seam-fakes.js'
import type { Manifest } from '../../contracts/manifest.js'
import type { Orivon } from '../../contracts/capability-api.js'
import type { OrivonApp } from '../../contracts/app.js'

const MANIFEST: Manifest = {
  orivonApiVersion: 0,
  id: 'com.example.app',
  name: 'Example App',
  version: '1.2.3',
  entry: 'index.html',
  capabilities: {}
}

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
  mainDirname: '/orivon/app/.orivon/install/app'
}

const EXEC_PATH = '/orivon/app/.orivon/toy'
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/146.0.0.0 Electron/44.0.0 Safari/537.36'

function realm (language = 'pt-BR', languages: readonly string[] = ['pt-BR', 'en-US']): RealmGlobal {
  return {
    navigator: { language, languages, userAgent: USER_AGENT } as unknown as Navigator,
    process: { type: 'renderer', versions: { node: '24.11.1' }, argv: [], execPath: EXEC_PATH, env: {}, platform: 'linux' }
  }
}

interface FakeOptions {
  readonly manifest?: Manifest
  /** What `<appPath>/package.json` holds; left out, there is no such file. */
  readonly packageJson?: unknown
}

/** The slice of `Orivon` the app core reads: `app`, and `fs` for its folders and the app's `package.json`. */
function fakeOrivon (options: FakeOptions = {}): { orivon: Orivon, app: OrivonApp, made: string[], read: string[] } {
  const made: string[] = []
  const read: string[] = []
  const app: OrivonApp = {
    manifest: vi.fn(async () => options.manifest ?? MANIFEST),
    grants: async () => [],
    requestGrant: async () => false,
    onOpenUrl: () => () => {},
    requestSchemeHandler: vi.fn(async () => false),
    isSchemeHandler: async () => false
  }
  const fs = {
    mkdir: vi.fn(async (path: string) => { made.push(path) }),
    readFile: vi.fn(async (path: string) => {
      read.push(path)
      if (!('packageJson' in options)) throw Object.assign(new Error(`no file at ${path}`), { code: 'notFound' })
      const text = typeof options.packageJson === 'string' ? options.packageJson : JSON.stringify(options.packageJson)
      return new TextEncoder().encode(text)
    })
  }
  return { orivon: { app, fs } as unknown as Orivon, app, made, read }
}

interface Setup {
  readonly env: RuntimeEnv & { reported: unknown[] }
  readonly core: ReturnType<typeof createAppCore>
  readonly app: ElectronApp
  readonly fake: ReturnType<typeof fakeOrivon>
  readonly tasks: ManualTasks
  readonly log: string[]
}

function setup (options: FakeOptions & { config?: BootConfig | null, global?: RealmGlobal } = {}): Setup {
  const tasks = manualTasks()
  const log: string[] = []
  const fake = fakeOrivon(options)
  const env = fakeEnv(tasks, log, { orivon: fake.orivon, config: options.config === undefined ? CONFIG : options.config, global: options.global ?? realm() })
  const core = createAppCore(env)
  return { env, core, app: core.app as ElectronApp, fake, tasks, log }
}

/** Every event of `app` that a tab never fires. */
const NEVER_FIRED = ['window-all-closed', 'before-quit', 'will-quit', 'quit', 'activate', 'second-instance', 'open-file', 'browser-window-focus', 'render-process-gone']

const PATHS: Readonly<Record<string, string>> = {
  home: '/orivon/app',
  appData: '/orivon/app',
  userData: '/orivon/app',
  sessionData: '/orivon/app',
  temp: '/orivon/app/tmp',
  desktop: '/orivon/app/Desktop',
  documents: '/orivon/app/Documents',
  downloads: '/orivon/app/Downloads',
  music: '/orivon/app/Music',
  pictures: '/orivon/app/Pictures',
  videos: '/orivon/app/Videos',
  logs: '/orivon/app/logs',
  crashDumps: '/orivon/app/Crashpad',
  exe: EXEC_PATH,
  module: EXEC_PATH,
  assets: '/orivon/app/.orivon'
}

function thrown (call: () => unknown): ElectronShimError {
  try { call() } catch (error) { return error as ElectronShimError }
  throw new Error('expected a throw')
}

describe('app before ready', () => {
  it("answers a main's module-top calls at once, keeps every listener, then fires will-finish-launching, ready and whenReady in that order", async () => {
    const { core, app, log, tasks } = setup({ packageJson: { name: 'toy', productName: 'Toy App', version: '9.9.9' } })
    await core.load()

    // What a real main does at module top, long before ready.
    const answers = {
      ready: app.isReady(),
      userData: app.getPath('userData'),
      downloads: app.getPath('downloads'),
      documents: app.getPath('documents'),
      appPath: app.getAppPath(),
      name: app.getName(),
      version: app.getVersion(),
      packaged: app.isPackaged,
      lock: app.requestSingleInstanceLock(),
      locale: app.getLocale(),
      systemLocale: app.getSystemLocale(),
      languages: app.getPreferredSystemLanguages(),
      country: app.getLocaleCountryCode(),
      switchValue: app.commandLine.getSwitchValue('proxy-server'),
      protocol: app.setAsDefaultProtocolClient('toy'),
      isDefault: app.isDefaultProtocolClient('toy'),
      userAgent: app.userAgentFallback
    }
    app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
    app.commandLine.appendArgument('--enable-features=Thing')
    app.setAppLogsPath()
    app.setAppUserModelId('com.example.toy')
    app.userAgentFallback = 'Toy/1.0'
    app.disableHardwareAcceleration()
    app.enableSandbox()
    app.setAboutPanelOptions({ applicationName: 'Toy' })
    app.setLoginItemSettings({ openAtLogin: true })
    app.focus()
    app.hide()
    app.show()
    for (const event of NEVER_FIRED) app.on(event, () => { log.push(`app: ${event}`) })
    app.on('browser-window-created', () => { log.push('app: browser-window-created') })
    app.on('will-finish-launching', () => { log.push('app: will-finish-launching') })
    app.on('ready', (event: { preventDefault: unknown }, info: unknown) => { log.push(`app: ready ${typeof event.preventDefault} ${JSON.stringify(info)}`) })
    app.once('ipcReady', () => { log.push('app: ipcReady') })
    void app.whenReady().then(() => { log.push('main: whenReady'); app.emit('ipcReady'); app.emit('ipcReady') })

    expect(answers).toEqual({
      ready: false,
      userData: '/orivon/app',
      downloads: '/orivon/app/Downloads',
      documents: '/orivon/app/Documents',
      appPath: '/orivon/app/.orivon/install/app',
      name: 'Toy App',
      version: '1.2.3',
      packaged: true,
      lock: true,
      locale: 'pt-BR',
      systemLocale: 'pt-BR',
      languages: ['pt-BR', 'en-US'],
      country: 'BR',
      switchValue: '',
      protocol: false,
      isDefault: false,
      userAgent: USER_AGENT
    })
    expect(app.commandLine.hasSwitch('autoplay-policy')).toBe(true)
    expect(app.userAgentFallback).toBe('Toy/1.0')
    expect(log).toEqual([])

    core.ready()
    expect(log).toEqual(['app: will-finish-launching', 'app: ready function {}'])
    expect(app.isReady()).toBe(true)
    await tasks.drain()
    expect(log).toEqual(['app: will-finish-launching', 'app: ready function {}', 'main: whenReady', 'app: ipcReady'])
    for (const event of NEVER_FIRED) expect(app.listenerCount(event), event).toBe(1)
  })

  it('whenReady is one promise, resolved as ready() is called, after the ready listeners ran; a second ready() does nothing', async () => {
    const { core, app, log } = setup()
    const promise = app.whenReady()
    expect(app.whenReady()).toBe(promise)
    app.on('ready', () => { log.push('ready') })
    void promise.then(() => { log.push('whenReady') })
    await core.load()
    core.ready()
    core.ready()
    await promise
    expect(log).toEqual(['ready', 'whenReady'])
  })

  it("a ready listener's throw leaves ready() with the app ready all the same; a later throw is reported", async () => {
    const { core, app, env } = setup()
    const late = vi.fn()
    app.on('will-finish-launching', () => { throw new Error('first') })
    app.on('ready', () => { throw new Error('second') })
    app.on('ready', late)
    await core.load()
    expect(() => { core.ready() }).toThrow('first')
    expect(app.isReady()).toBe(true)
    await expect(app.whenReady()).resolves.toBeUndefined()
    expect(env.reported.map(String)).toEqual(['Error: second'])
    expect(late).not.toHaveBeenCalled()
  })

  it('load() fetches the manifest once and is the same promise on every call', async () => {
    const { core, fake } = setup()
    expect(core.load()).toBe(core.load())
    await core.load()
    expect(fake.app.manifest).toHaveBeenCalledTimes(1)
  })
})

describe('app.getPath', () => {
  it('answers every name Electron documents before ready, each under the private folder, and makes a folder the first time it is asked', async () => {
    const { app, fake } = setup()
    for (const [name, path] of Object.entries(PATHS)) expect(app.getPath(name), name).toBe(path)
    for (const name of Object.keys(PATHS)) app.getPath(name)
    await Promise.resolve()
    expect([...fake.made].sort()).toEqual(['Crashpad', 'Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos', 'logs', 'tmp'])
    expect(fake.orivon.fs.mkdir).toHaveBeenCalledWith('Downloads', { recursive: true })
  })

  it('refuses a name Electron does not answer on Linux, as Electron does', () => {
    const { app } = setup()
    for (const name of ['recent', 'nonsense', 'toString']) {
      const error = thrown(() => app.getPath(name))
      expect(error).toBeInstanceOf(ElectronShimError)
      expect([error.reason, error.message]).toEqual(['invalid-usage', `Failed to get '${name}' path`])
    }
  })

  it('setPath overrides a name; sessionData and the default logs and crashDumps follow userData', () => {
    const { app, fake } = setup()
    app.setPath('userData', '/orivon/app/profile')
    expect(app.getPath('userData')).toBe('/orivon/app/profile')
    expect(app.getPath('sessionData')).toBe('/orivon/app/profile')
    expect(app.getPath('crashDumps')).toBe('/orivon/app/profile/Crashpad')
    expect(app.getPath('logs')).toBe('/orivon/app/profile/logs')
    app.setPath('userData', '/orivon/app/other')
    expect(app.getPath('logs')).toBe('/orivon/app/profile/logs')
    expect(fake.made).not.toContain('profile')
    expect(thrown(() => { app.setPath('userData', 'relative/folder') }).message).toBe('Path must be absolute')
    expect(thrown(() => { app.setPath('nonsense', '/orivon/app/x') }).message).toBe('Failed to set path')
  })

  it('setAppLogsPath sets the logs folder, or its default under userData, and makes it', async () => {
    const { app, fake } = setup()
    app.setAppLogsPath('/orivon/app/my-logs')
    expect(app.getPath('logs')).toBe('/orivon/app/my-logs')
    app.setAppLogsPath()
    expect(app.getPath('logs')).toBe('/orivon/app/logs')
    await Promise.resolve()
    expect(fake.made).toEqual(['my-logs', 'logs'])
    expect(thrown(() => { app.setAppLogsPath('logs') }).message).toBe('Path must be absolute')
  })

  it('a folder that cannot be made is not an error of getPath', async () => {
    const { app, fake } = setup()
    vi.mocked(fake.orivon.fs.mkdir).mockRejectedValue(new Error('denied'))
    expect(app.getPath('documents')).toBe('/orivon/app/Documents')
    const bare = setup({ config: null })
    ;(bare.fake.orivon as { fs?: unknown }).fs = undefined
    expect(bare.app.getPath('downloads')).toBe('/orivon/app/Downloads')
    await Promise.resolve()
  })

  it('in a page with no boot the app path and assets are the private folder itself', () => {
    const { app } = setup({ config: null })
    expect(app.getAppPath()).toBe(USER_DATA_PATH)
    expect(app.getPath('assets')).toBe(USER_DATA_PATH)
  })
})

describe('app name, version and identity', () => {
  it("names the app from its package.json productName, then name, read once from the app path, else the manifest's name", async () => {
    const product = setup({ packageJson: { name: 'toy', productName: ' Toy App ' } })
    await product.core.load()
    expect([product.app.getName(), product.app.name]).toEqual(['Toy App', 'Toy App'])
    expect(product.fake.read).toEqual(['.orivon/install/app/package.json'])

    const named = setup({ packageJson: { name: 'toy' } })
    await named.core.load()
    expect(named.app.getName()).toBe('toy')

    for (const packageJson of [undefined, 'not json', { name: 7 }]) {
      const other = packageJson === undefined ? setup() : setup({ packageJson })
      await other.core.load()
      expect(other.app.getName()).toBe('Example App')
    }

    const noBoot = setup({ config: null })
    await noBoot.core.load()
    expect(noBoot.app.getName()).toBe('Example App')
    expect(noBoot.fake.read).toEqual([])
  })

  it('setName and the name property rename it', async () => {
    const { core, app } = setup()
    await core.load()
    app.setName('Renamed')
    expect(app.getName()).toBe('Renamed')
    app.name = 'Again'
    expect([app.getName(), app.name]).toEqual(['Again', 'Again'])
  })

  it('getVersion is the manifest version', async () => {
    const { core, app } = setup({ packageJson: { version: '0.0.0' } })
    await core.load()
    expect(app.getVersion()).toBe('1.2.3')
  })

  it('isPackaged is true, dock is absent as on Linux, and userAgentFallback reads the page agent until assigned', () => {
    const { app } = setup()
    expect(app.isPackaged).toBe(true)
    expect(app.dock).toBeUndefined()
    expect(app.userAgentFallback).toBe(USER_AGENT)
    app.userAgentFallback = 'Mine/2'
    expect(app.userAgentFallback).toBe('Mine/2')
  })
})

describe('app setup members', () => {
  it('answers the locale from the page: a language with no region has no country', () => {
    const { app } = setup({ global: realm('en', ['en']) })
    expect([app.getLocale(), app.getSystemLocale(), app.getLocaleCountryCode()]).toEqual(['en', 'en', ''])
    const languages = app.getPreferredSystemLanguages()
    languages.push('xx')
    expect(app.getPreferredSystemLanguages()).toEqual(['en'])
    const bare = setup({ global: {} })
    expect([bare.app.getLocale(), bare.app.getPreferredSystemLanguages()]).toEqual(['en-US', ['en-US']])
  })

  it('holds the single-instance lock once asked, until released', () => {
    const { app } = setup()
    expect(app.hasSingleInstanceLock()).toBe(false)
    expect(app.requestSingleInstanceLock({ any: 'data' })).toBe(true)
    expect(app.hasSingleInstanceLock()).toBe(true)
    app.releaseSingleInstanceLock()
    expect(app.hasSingleInstanceLock()).toBe(false)
  })

  it("keeps the command line's switches", () => {
    const { app } = setup()
    const line = app.commandLine
    expect([line.hasSwitch('a'), line.getSwitchValue('a')]).toEqual([false, ''])
    line.appendSwitch('a', '1')
    line.appendSwitch('b')
    expect([line.hasSwitch('a'), line.getSwitchValue('a'), line.hasSwitch('b'), line.getSwitchValue('b')]).toEqual([true, '1', true, ''])
    line.removeSwitch('a')
    expect(line.hasSwitch('a')).toBe(false)
    expect(app.commandLine).toBe(line)
  })

  it('answers isUnityRunning false, as Electron before 44 did on a Linux desktop that is not Unity', () => {
    const { app } = setup()
    // An app written for an older Electron calls it at start, to choose a tray or a badge.
    expect(typeof app.isUnityRunning).toBe('function')
    expect(app.isUnityRunning()).toBe(false)
  })

  it('answers the inert members with what Electron answers on a Linux desktop with nothing to show', () => {
    const { app } = setup()
    expect(app.setBadgeCount(3)).toBe(false)
    expect([app.getBadgeCount(), app.badgeCount]).toEqual([0, 0])
    app.badgeCount = 5
    expect(app.getBadgeCount()).toBe(0)
    expect(app.getLoginItemSettings()).toEqual({ openAtLogin: false, wasOpenedAtLogin: false, status: 'not-registered', executableWillLaunchAtLogin: false, launchItems: [] })
    const status = app.getGPUFeatureStatus()
    expect(Object.keys(status)).toContain('webgl2')
    expect(new Set(Object.values(status))).toEqual(new Set(['enabled']))
    const [metric, ...rest] = app.getAppMetrics()
    expect(rest).toEqual([])
    expect(metric).toMatchObject({ type: 'Browser', cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: 0, peakWorkingSetSize: 0 } })
    expect(typeof metric?.pid).toBe('number')
  })

  it('refuses disableHardwareAcceleration and enableSandbox after ready, as Electron does', async () => {
    const { core, app } = setup()
    await core.load()
    core.ready()
    expect(thrown(() => { app.disableHardwareAcceleration() }).message).toBe('app.disableHardwareAcceleration() can only be called before app is ready')
    expect(thrown(() => { app.enableSandbox() }).message).toBe('app.enableSandbox() can only be called before app is ready')
  })
})

describe('app.quit, exit and relaunch', () => {
  it('while the page is held they report, naming the call, and fire nothing', async () => {
    const { core, app, env } = setup()
    const fired = vi.fn()
    for (const event of ['before-quit', 'will-quit', 'quit']) app.on(event, fired)
    await core.load()
    expect(app.quit()).toBeUndefined()
    app.exit(3)
    app.relaunch()
    const errors = env.reported as ElectronShimError[]
    expect(errors.map((error) => [error.name, error.api, error.reason])).toEqual([
      ['ElectronShimError', 'app.quit', 'desktop-shell'], ['ElectronShimError', 'app.exit', 'desktop-shell'], ['ElectronShimError', 'app.relaunch', 'desktop-shell']
    ])
    expect(errors[1]?.message).toContain('app.exit(3)')
    expect(fired).not.toHaveBeenCalled()
  })

  it('once the first window has loaded they do nothing', () => {
    const { app, env } = setup()
    env.page.release()
    app.quit()
    app.exit(0)
    app.relaunch()
    expect(env.reported).toEqual([])
  })
})

describe('app among the parts', () => {
  it('fires web-contents-created, then browser-window-created, before new BrowserWindow() returns', async () => {
    const tasks = manualTasks()
    const fake = fakeOrivon()
    const parts = composeParts(fakeEnv(tasks, [], { orivon: fake.orivon, config: CONFIG, global: realm() }), { ipc: fakeIpcBus, app: createAppCore, windows: fakeWindowModel })
    const seen: string[] = []
    parts.app.app.on('web-contents-created', (event: { preventDefault: unknown }, contents: { id: number }) => { seen.push(`web-contents-created ${String(contents.id)} ${typeof event.preventDefault}`) })
    parts.app.app.on('browser-window-created', (_event: unknown, window: { id: number }) => { seen.push(`browser-window-created ${String(window.id)}`) })
    await parts.app.load()
    parts.app.ready()
    const window = new parts.windows.BrowserWindow({})
    expect(seen).toEqual(['web-contents-created 1 function', 'browser-window-created 1'])
    parts.app.windowCreated(window)
    expect(seen).toHaveLength(3)
  })

  it('swapped in for the fake, one start runs in the order the seams state', async () => {
    const tasks = manualTasks()
    const log: string[] = []
    const fake = fakeOrivon()
    const parts = composeParts(fakeEnv(tasks, log, { orivon: fake.orivon, config: CONFIG, global: realm() }), { ipc: fakeIpcBus, app: createAppCore, windows: fakeWindowModel })
    const { app } = parts.app
    const { ipcMain } = parts.ipc
    const { ipcRenderer, BrowserWindow } = parts.windows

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

    await parts.app.load()
    expect(parts.page.held).toBe(true)
    parts.app.ready()
    expect(log).toEqual(['app: ready'])
    await tasks.drain()
    expect(log).toEqual([
      'app: ready', 'main: whenReady', 'page: paint #123456', 'app: browser-window-created 1', 'webContents: did-start-loading',
      'page: preload', 'page: scripts', 'page: DOMContentLoaded', 'webContents: dom-ready', 'renderer: early 1', 'window: ready-to-show',
      'page: load', 'webContents: did-frame-finish-load', 'webContents: did-finish-load', 'webContents: did-stop-loading', 'main: loadURL resolved'
    ])
    ;(app as ElectronApp).quit()
    expect(log.at(-1)).toBe('main: loadURL resolved')
  })
})

describe('the app of a page with no main, as the runtime starts it over the real parts', () => {
  function legacyOrivon (manifest: Manifest = MANIFEST): Pick<Orivon, 'app'> {
    return { app: { manifest: vi.fn(async () => manifest), grants: vi.fn(async () => []), requestGrant: vi.fn(async () => false), onOpenUrl: vi.fn(() => () => {}), requestSchemeHandler: vi.fn(async () => false), isSchemeHandler: vi.fn(async () => false) } }
  }
  /** `electron.app` of a page with no boot: the runtime loads the app and makes it ready by itself. */
  const createApp = (orivon: Pick<Orivon, 'app'>): ElectronApp => realPage({ orivon: orivon as Orivon }).electron.app as ElectronApp

  it('throws a named error if getVersion is called before the manifest has arrived', () => {
    const app = createApp(legacyOrivon())
    const error = thrown(() => app.getVersion())
    expect(error).toBeInstanceOf(ElectronShimError)
    expect([error.api, error.reason]).toEqual(['app.getVersion', 'not-ready'])
    expect(error.message).toContain('was called before the Web3site\'s manifest arrived')
  })

  it('answers getPath at once, before whenReady resolves', () => {
    const app = createApp(legacyOrivon())
    expect(app.getPath('userData')).toBe('/orivon/app')
    expect(app.getPath('downloads')).toBe('/orivon/app/Downloads')
  })

  it('reports isReady() as false until whenReady resolves, and fires ready', async () => {
    const app = createApp(legacyOrivon())
    const ready = vi.fn()
    app.on('ready', ready)
    expect(app.isReady()).toBe(false)
    await app.whenReady()
    expect(app.isReady()).toBe(true)
    expect(ready).toHaveBeenCalledTimes(1)
  })

  it('serves getVersion() from the manifest it fetched', async () => {
    const app = createApp(legacyOrivon())
    await app.whenReady()
    expect(app.getVersion()).toBe('1.2.3')
  })

  it('serves getPath("userData") as the virtual root the fs shim maps onto the app\'s files', async () => {
    const app = createApp(legacyOrivon())
    await app.whenReady()
    expect(app.getPath('userData')).toBe(USER_DATA_PATH)
    expect(USER_DATA_PATH).toBe('/orivon/app')
  })

  it('fetches the manifest only once even when whenReady is called twice concurrently', async () => {
    const orivon = legacyOrivon()
    const app = createApp(orivon)
    await Promise.all([app.whenReady(), app.whenReady()])
    expect(orivon.app.manifest).toHaveBeenCalledTimes(1)
  })

  it('answers the same whenReady() promise on a later call, after the first has resolved', async () => {
    const app = createApp(legacyOrivon())
    const first = app.whenReady()
    await first
    expect(app.whenReady()).toBe(first)
    await expect(app.whenReady()).resolves.toBeUndefined()
  })
})
