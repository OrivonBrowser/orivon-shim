// Electron's `app`, and the app core of the runtime (`seams.ts`'s `AppCore`): the three calls by which the boot and
// the window model drive it. A real main calls `app` at module top, long before `ready`, so every member here answers
// at once and none throws for being early: the paths are fixed folders under the app's private folder, the name and
// the version come from what `load()` fetched before main ran, and a listener for any event is kept.
//
// Of the events, `will-finish-launching` and `ready` fire when the boot says main has been evaluated,
// `web-contents-created` and `browser-window-created` as the window model makes a window, and `open-url` as the
// person sends the app a link (`app-links.ts`). The quitting events fire as `app-quit.ts` says, `second-instance` as
// a later tab of the site asks for the instance lock (`instance-lock.ts`), `browser-window-focus` and `-blur` as the
// tab does (`tab-window-events.ts`). `activate`, `open-file` and the rest of the events of a dock or a file
// association never fire. An app's own event names work as on any emitter.
//
// handle-contracts.md's binding requirement 5: a synchronous member answers from a value captured at acquisition,
// never from a cache an event fills in later. Acquisition is `load()`, which the boot awaits before main runs.

import { answerTo } from './answer-to.js'
import { badgeCountOf, setBadge, type MarksRealm } from './tab-marks.js'
import { createAppQuit, type QuitWindow } from './app-quit.js'
import { createAppLinks, currentDefaults, feedOpenUrl, type ElectronAppLinks } from './app-links.js'
import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { createInstanceLock } from './instance-lock.js'
import { watchTabWindow, type TabWindow } from './tab-window-events.js'
import type { AppCore, AppLike, EventName, Listener, RealmGlobal, RuntimeEnv } from './seams.js'
import type { Manifest } from '../contracts/manifest.js'

/**
 * The app's private folder: the virtual root that process.cwd(), os.homedir() and $HOME also name, which the `fs`
 * shim maps onto the app's own confined files. `getPath('userData')` answers it. A second copy of
 * src/shim/virtual-root.ts's VIRTUAL_ROOT, since this package may not import src/shim/;
 * src/shim/tests/virtual-root.test.ts fails if the two drift apart.
 */
export const USER_DATA_PATH = '/orivon/app'

/** What an `app` listener gets first, as Electron's `Event`: the default action is the system's, and there is none to stop. */
export interface AppEvent {
  readonly defaultPrevented: boolean
  preventDefault (): void
}

/**
 * `app.commandLine`: Chromium's command line. Here a list the app writes and reads back; the proxy switches alone are
 * read, by every session (`session-proxy.ts`).
 */
export interface AppCommandLine {
  appendSwitch (name: string, value?: string): void
  /** Kept nowhere. */
  appendArgument (value: string): void
  /** `true` once appended, until removed. */
  hasSwitch (name: string): boolean
  /** The value it was appended with; `''` for a switch not appended, or appended with none. */
  getSwitchValue (name: string): string
  removeSwitch (name: string): void
}

export interface LoginItemSettings {
  openAtLogin: boolean
  wasOpenedAtLogin: boolean
  status: 'not-registered'
  executableWillLaunchAtLogin: boolean
  launchItems: never[]
}

export interface ProcessMetric {
  pid: number
  type: 'Browser'
  creationTime: number
  cpu: { percentCPUUsage: number, idleWakeupsPerSecond: number }
  memory: { workingSetSize: number, peakWorkingSetSize: number }
}

/** `electron.app`: an `EventEmitter` of `emitter.ts`. Every member answers before `ready`, unless it says otherwise. */
export interface ElectronApp extends EventEmitter, AppLike, ElectronAppLinks {
  /** `true`, in `build` and `start` alike: the app runs from its built files. */
  readonly isPackaged: boolean
  readonly commandLine: AppCommandLine
  /** `undefined`, as on Linux: there is no dock. */
  readonly dock: undefined
  /** `getName()` and `setName()` as a property. */
  name: string
  /** The page's `navigator.userAgent` until assigned; then what was assigned. No request reads it: the browser sets the header. */
  userAgentFallback: string
  /** `getBadgeCount()` and `setBadgeCount()` as a property. */
  badgeCount: number
  /** `productName`, else `name`, of `<appPath>/package.json` (read once by `load()`), else the manifest's `name`; or what `setName` gave. */
  getName (): string
  setName (name: string): void
  /** `version` of that `package.json`, else the manifest's; the manifest's too where it is `0.0.0`, which stands for a version written later. */
  getVersion (): string
  /** The boot config's `appPath`, where the app's files are installed; the private folder in a page with no boot. */
  getAppPath (): string
  /**
   * Every name Electron answers on Linux. `home`, `appData`, `userData` and `sessionData` are the private folder,
   * `temp` its `tmp` (os.tmpdir()), `desktop`, `documents`, `downloads`, `music`, `pictures` and `videos` the folders
   * of those names in it, `logs` and `crashDumps` its `logs` and `Crashpad` (under `userData` as it is then).
   * `exe` and `module` are `process.execPath`; `assets` is the folder above the app's resources. A folder is made
   * the first time its default is answered (in the background, best effort), as a desktop has it or Electron makes
   * it. Any other name, `recent` included, throws as Electron on Linux does: `Failed to get '<name>' path`.
   */
  getPath (name: string): string
  /** Keeps `path` for `name`, as given; nothing is made. Throws, as Electron does, for a relative path or a name `getPath` does not answer. */
  setPath (name: string, path: string): void
  /** Sets the `logs` folder (by default `<userData>/logs`) and makes it. */
  setAppLogsPath (path?: string): void
  /** The page's `navigator.language` (`en-US` where there is none). */
  getLocale (): string
  getSystemLocale (): string
  /** The page's `navigator.languages`, a fresh array on every call. */
  getPreferredSystemLanguages (): string[]
  /** The region of `getLocale()`, upper case; `''` for a language with none. */
  getLocaleCountryCode (): string
  /**
   * `true` for the first tab of the site: it holds the instance lock, and hears each later one as `second-instance`
   * with its `argv`, `cwd` and `additionalData`. A later tab gets `false`, and its `app.quit()` offers to use it here instead.
   */
  requestSingleInstanceLock (additionalData?: Record<string, unknown>): boolean
  /** Whether the app asked for the lock and has not released it. */
  hasSingleInstanceLock (): boolean
  releaseSingleInstanceLock (): void
  /** Does nothing. */
  setAppUserModelId (id: string): void
  /** Does nothing: nothing starts the app at login. */
  setLoginItemSettings (settings: object): void
  /** Not registered to open at login, on every call. */
  getLoginItemSettings (options?: object): LoginItemSettings
  /** Does nothing: the browser decides how the tab is drawn. After `ready` it throws, as Electron does. */
  disableHardwareAcceleration (): void
  /** Every window, view and guest is then `sandbox: true`, so no page of another document is given Node. After `ready` it throws, as Electron does. */
  enableSandbox (): void
  /** Does nothing: there is no About panel. */
  setAboutPanelOptions (options: object): void
  /** The web's badge on the app's tab and icon; `false`, and nothing kept, where the browser shows an app none. */
  setBadgeCount (count?: number): boolean
  getBadgeCount (): number
  /**
   * `false`: a tab is in no desktop's launcher, as Electron answered on a Linux desktop that is not Unity. Electron 44
   * has no such function; an app written for an older one calls it at start.
   */
  isUnityRunning (): boolean
  /** Every feature Electron names, `'enabled'`: the browser draws the tab and does not say how. */
  getGPUFeatureStatus (): Record<string, string>
  /** One process, the tab's, with no usage measured. */
  getAppMetrics (): ProcessMetric[]
  /** `focus`, `hide` and `show` do nothing: the tab is the window, and the person places it. */
  focus (options?: object): void
  hide (): void
  show (): void
  /** As Electron quits, ending in a screen that starts nothing of the app (`app-quit.ts`). */
  quit (): void
  /** No `before-quit`, `close` or `will-quit`. */
  exit (exitCode?: number): void
  /** Has the end of the next `quit` or `exit` start the app again. */
  relaunch (options?: object): void
}

const ROOT = USER_DATA_PATH

/** The names whose default folder `getPath` makes on first use: a desktop has the home folders, Electron makes the rest. `logs` is made by `setAppLogsPath`. */
const MADE_ON_USE = new Set(['temp', 'desktop', 'documents', 'downloads', 'music', 'pictures', 'videos', 'crashDumps'])

/** The keys of Electron's `GPUFeatureStatus`. */
const GPU_FEATURES = [
  '2d_canvas', 'flash_3d', 'flash_stage3d', 'flash_stage3d_baseline', 'gpu_compositing', 'multiple_raster_threads',
  'native_gpu_memory_buffers', 'rasterization', 'video_decode', 'video_encode', 'vpx_decode', 'webgl', 'webgl2'
]

function parent (path: string): string { return path.slice(0, Math.max(path.lastIndexOf('/'), 1)) }

function newEvent (): AppEvent {
  let prevented = false
  return { get defaultPrevented () { return prevented }, preventDefault: () => { prevented = true } }
}

/** Each name of `getPath` to its default, given the resolver of the other names. */
type PathDefaults = Readonly<Record<string, (resolve: (name: string) => string) => string>>

function pathDefaults (env: RuntimeEnv): PathDefaults {
  const execPath = (): string => env.global.process?.execPath ?? ''
  // Electron's assets folder holds the executable, beside the resources folder that holds the app.
  const assets = env.config === null ? ROOT : parent(parent(env.config.appPath))
  return {
    home: () => ROOT,
    appData: () => ROOT,
    userData: () => ROOT,
    sessionData: (resolve) => resolve('userData'),
    temp: () => `${ROOT}/tmp`,
    desktop: () => `${ROOT}/Desktop`,
    documents: () => `${ROOT}/Documents`,
    downloads: () => `${ROOT}/Downloads`,
    music: () => `${ROOT}/Music`,
    pictures: () => `${ROOT}/Pictures`,
    videos: () => `${ROOT}/Videos`,
    logs: (resolve) => `${resolve('userData')}/logs`,
    crashDumps: (resolve) => `${resolve('userData')}/Crashpad`,
    exe: execPath,
    module: execPath,
    assets: () => assets
  }
}

interface Paths {
  get (name: string): string
  set (name: string, path: string): void
  setLogs (path?: string): void
}

function createPaths (env: RuntimeEnv): Paths {
  const defaults = pathDefaults(env)
  const given = new Map<string, string>()
  const made = new Set<string>()
  const known = (name: string): boolean => Object.hasOwn(defaults, name)
  const resolve = (name: string): string => given.get(name) ?? (defaults[name] as (resolve: (name: string) => string) => string)(resolve)
  // `orivon.fs` takes paths relative to the private folder. A failure is left to the call that needed the folder,
  // and the next answer tries again.
  const make = (path: string): void => {
    if (made.has(path) || !path.startsWith(`${ROOT}/`)) return
    made.add(path)
    try {
      void env.orivon.fs.mkdir(path.slice(ROOT.length + 1), { recursive: true }).catch(() => { made.delete(path) })
    } catch {
      made.delete(path)
    }
  }
  const absolute = (api: string, path: string): string => {
    const text = String(path)
    if (!text.startsWith('/')) throw refuse(api, 'invalid-usage', 'Path must be absolute')
    return text
  }
  const setLogs = (path?: string): void => {
    const text = path === undefined ? `${resolve('userData')}/logs` : absolute('app.setAppLogsPath', path)
    given.set('logs', text)
    make(text)
  }
  return {
    get: (name) => {
      if (!known(name)) throw refuse('app.getPath', 'invalid-usage', `Failed to get '${name}' path`)
      // Electron: asking for `logs` before `setAppLogsPath` is that call with no path.
      if (name === 'logs' && !given.has(name)) setLogs()
      const path = resolve(name)
      if (MADE_ON_USE.has(name) && !given.has(name)) make(path)
      return path
    },
    set: (name, path) => {
      const text = absolute('app.setPath', path)
      if (!known(name)) throw refuse('app.setPath', 'invalid-usage', 'Failed to set path')
      given.set(name, text)
    },
    setLogs
  }
}

function languagesOf (global: RealmGlobal): string[] {
  const navigator = global.navigator
  const list = [...(navigator?.languages ?? [])].filter((tag) => typeof tag === 'string' && tag !== '')
  if (list.length === 0 && typeof navigator?.language === 'string' && navigator.language !== '') list.push(navigator.language)
  return list.length > 0 ? list : ['en-US']
}

function localeOf (global: RealmGlobal): string {
  const language = global.navigator?.language
  return typeof language === 'string' && language !== '' ? language : languagesOf(global)[0] ?? 'en-US'
}

function countryOf (tag: string): string {
  try {
    return new Intl.Locale(tag).region ?? ''
  } catch {
    return ''
  }
}

/** Switches that restrict what an app's traffic shows or accepts, which nothing here applies: said by name as each is appended. */
const UNAPPLIED_SWITCHES = ['host-resolver-rules', 'host-rules', 'force-webrtc-ip-handling-policy', 'webrtc-ip-handling-policy', 'ssl-version-min']

function createCommandLine (): AppCommandLine {
  const switches = new Map<string, string>()
  return {
    appendSwitch: (name, value) => {
      if (UNAPPLIED_SWITCHES.includes(String(name))) {
        console.warn(`app.commandLine.appendSwitch('${String(name)}'): this has no effect here. The browser's own setting applies.`)
      }
      switches.set(String(name), value === undefined ? '' : String(value))
    },
    appendArgument: () => {},
    hasSwitch: (name) => switches.has(String(name)),
    getSwitchValue: (name) => switches.get(String(name)) ?? '',
    removeSwitch: (name) => { switches.delete(String(name)) }
  }
}

interface PackageSays { readonly name?: string, readonly version?: string }

/**
 * What `<appPath>/package.json` says of the app, as Electron reads it: `productName`, else `name`, and `version`. Each is left out
 * where it is no text, and both where there is no such file. A site's own version may have four numbers, which an updater that
 * holds `app.getVersion()` to semver refuses.
 */
async function packageSays (env: RuntimeEnv): Promise<PackageSays> {
  if (env.config === null || !env.config.appPath.startsWith(`${ROOT}/`)) return {}
  try {
    const bytes = await env.orivon.fs.readFile(`${env.config.appPath.slice(ROOT.length + 1)}/package.json`)
    const json = JSON.parse(new TextDecoder().decode(bytes)) as { productName?: unknown, name?: unknown, version?: unknown } | null
    const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
    const name = text(json?.productName) ?? text(json?.name)
    const version = text(json?.version)
    return { ...(name === undefined ? {} : { name }), ...(version === undefined || version === '0.0.0' ? {} : { version }) }
  } catch {
    // No package.json among the app's files: the manifest speaks for the app.
    return {}
  }
}

/**
 * The manifest of a page that has none, so that such a page still gets ready: the name its document or its host gives
 * and version `0.0.0`. Any other failure to read the manifest is thrown on.
 */
function unlisted (env: RuntimeEnv, error: unknown): Manifest {
  if (!(error instanceof Error) || !error.message.includes('no manifest registered')) throw error
  const host = env.global.location?.host ?? ''
  const name = env.global.document?.title.trim() || host || 'app'
  return { orivonApiVersion: 0, id: host || 'app', name, version: '0.0.0', entry: 'index.html', capabilities: {} }
}

/** `app.ts`'s part: `electron.app`, and the calls by which the boot (`load`, `ready`) and the window model (`windowCreated`) drive it. */
export function createAppCore (env: RuntimeEnv): AppCore & { readonly app: ElectronApp } {
  const paths = createPaths(env)
  const commandLine = createCommandLine()
  const defaults = new Set<string>()
  const seen = new WeakSet<object>()
  let manifest: Manifest | undefined
  let fromPackage: PackageSays = {}
  let renamed: string | undefined
  let agent: string | undefined
  let requested = false
  let released = false
  /** Released since the last request, so the lock has to be asked for again. */
  let again = false
  const windows: QuitWindow[] = []
  const lock = createInstanceLock(env.global)
  const held = (): boolean => (released && !lock.taken()) || lock.held()
  /** `second-instance` tabs that asked before `ready`. */
  const waiting: Array<[string[], string, unknown]> = []
  let isReady = false
  let sandboxForced = false
  let loading: Promise<void> | undefined
  let markReady = (): void => {}
  const whenReady = new Promise<void>((resolve) => { markReady = resolve })

  // Only a page with no boot runs app code before `load()` has resolved.
  const fetched = (api: string): Manifest => {
    if (manifest !== undefined) return manifest
    throw refuse(api, 'not-ready', `${api} was called before the Web3site's manifest arrived. In a page with no main the app fetches it as the ` +
      'page starts: await app.whenReady() first.')
  }
  const beforeReady = (api: string): void => {
    if (isReady) throw refuse(`app.${api}`, 'invalid-usage', `app.${api}() can only be called before app is ready`)
  }
  const tell = (event: string, ...args: unknown[]): void => {
    try { app.emit(event, newEvent(), ...args) } catch (error) { env.report(error) }
  }
  const second = (argv: string[], cwd: string, additionalData: unknown): void => {
    if (!requested) return
    if (isReady) tell('second-instance', argv, cwd, additionalData)
    else waiting.push([argv, cwd, additionalData])
  }

  const links = createAppLinks({ global: env.global, orivon: env.orivon, declared: () => manifest?.capabilities.protocols ?? [], defaults, isReady: () => isReady })
  const feed = feedOpenUrl(env.orivon, () => app.listenerCount('open-url') > 0, (url) => {
    try {
      app.emit('open-url', newEvent(), url)
    } catch (error) {
      env.report(error)
    }
  })
  /** Every change to the listeners passes here, so the page listens for links exactly while `open-url` has one. */
  const synced = <T>(result: T): T => { feed.sync(); return result }

  /** What `setBadgeCount` put on the badge. */
  let badge = 0

  class App extends EventEmitter implements ElectronApp {
    readonly commandLine = commandLine
    get isPackaged (): boolean { return true }
    get dock (): undefined { return undefined }
    get name (): string { return app.getName() }
    set name (value: string) { renamed = String(value) }
    get userAgentFallback (): string { return agent ?? env.global.navigator?.userAgent ?? '' }
    set userAgentFallback (value: string) { agent = String(value) }
    get badgeCount (): number { return badge }
    set badgeCount (count: number) { this.setBadgeCount(count) }

    override on (event: EventName, listener: Listener): this { return synced(super.on(event, listener)) }
    override addListener (event: EventName, listener: Listener): this { return synced(super.addListener(event, listener)) }
    override once (event: EventName, listener: Listener): this { return synced(super.once(event, listener)) }
    override prependListener (event: EventName, listener: Listener): this { return synced(super.prependListener(event, listener)) }
    override prependOnceListener (event: EventName, listener: Listener): this { return synced(super.prependOnceListener(event, listener)) }
    override removeListener (event: EventName, listener: Listener): this { return synced(super.removeListener(event, listener)) }
    override removeAllListeners (...which: [event?: EventName]): this { return synced(super.removeAllListeners(...which)) }
    // An `open-url` emit removes the `once` listeners it ran.
    override emit (event: EventName, ...args: unknown[]): boolean {
      try {
        return super.emit(event, ...args)
      } finally {
        if (event === 'open-url') feed.sync()
      }
    }

    isReady (): boolean { return isReady }
    whenReady (): Promise<void> { return whenReady }
    getName (): string { return renamed ?? fromPackage.name ?? fetched('app.getName').name }
    setName (name: string): void { renamed = String(name) }
    getVersion (): string { return fromPackage.version ?? fetched('app.getVersion').version }
    getAppPath (): string { return env.config?.appPath ?? ROOT }
    getPath (name: string): string { return paths.get(String(name)) }
    setPath (name: string, path: string): void { paths.set(String(name), path) }
    setAppLogsPath (path?: string): void { paths.setLogs(path) }
    getLocale (): string { return localeOf(env.global) }
    getSystemLocale (): string { return localeOf(env.global) }
    getPreferredSystemLanguages (): string[] { return languagesOf(env.global) }
    getLocaleCountryCode (): string { return countryOf(localeOf(env.global)) }
    requestSingleInstanceLock (additionalData?: Record<string, unknown>): boolean {
      requested = true
      const process = env.global.process as { argv?: string[], cwd?: () => string } | undefined
      const announce = (): void => {
        try {
          lock.announce({ argv: [...process?.argv ?? []], cwd: process?.cwd?.() ?? ROOT, additionalData })
        } catch (error) {
          env.report(error)
        }
      }
      const asking = again
      again = false
      const answer = (): boolean => {
        if (held()) return true
        announce()
        return false
      }
      const now = answer()
      // A refusal that arrives after `true` was answered is announced as a first request's is.
      if (asking) {
        void lock.acquire().then((known) => {
          // Released again before the answer came: the next request asks.
          if (!known) return
          released = false
          if (now && requested && !lock.held()) announce()
        })
      }
      return now
    }

    hasSingleInstanceLock (): boolean { return requested && held() }
    releaseSingleInstanceLock (): void {
      if (!requested) return
      requested = false
      released ||= lock.held()
      again = true
      lock.release()
    }
    setAsDefaultProtocolClient (protocol: string): boolean { return links.setAsDefaultProtocolClient(protocol) }
    removeAsDefaultProtocolClient (protocol: string): boolean { return links.removeAsDefaultProtocolClient(protocol) }
    isDefaultProtocolClient (protocol: string): boolean { return links.isDefaultProtocolClient(protocol) }
    setAppUserModelId (): void {}
    setLoginItemSettings (): void {}
    getLoginItemSettings (): LoginItemSettings {
      return { openAtLogin: false, wasOpenedAtLogin: false, status: 'not-registered', executableWillLaunchAtLogin: false, launchItems: [] }
    }

    disableHardwareAcceleration (): void { beforeReady('disableHardwareAcceleration') }
    enableSandbox (): void { beforeReady('enableSandbox'); sandboxForced = true }
    setAboutPanelOptions (): void {}
    setBadgeCount (count?: number): boolean {
      const next = badgeCountOf(count)
      if (!setBadge(env.global as MarksRealm, next)) return false
      badge = next
      return true
    }

    getBadgeCount (): number { return badge }
    isUnityRunning (): boolean { return false }
    getGPUFeatureStatus (): Record<string, string> { return Object.fromEntries(GPU_FEATURES.map((feature) => [feature, 'enabled'])) }
    getAppMetrics (): ProcessMetric[] {
      const pid = (env.global.process as { pid?: unknown } | undefined)?.pid
      const timing = env.global.performance as { timeOrigin?: number } | undefined
      return [{
        pid: typeof pid === 'number' ? pid : 1,
        type: 'Browser',
        creationTime: timing?.timeOrigin ?? 0,
        cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 },
        memory: { workingSetSize: 0, peakWorkingSetSize: 0 }
      }]
    }

    focus (): void {}
    hide (): void {}
    show (): void {}
    quit (): void { quitting.quit() }
    exit (exitCode = 0): void { quitting.exit(exitCode) }
    relaunch (): void { quitting.relaunch() }
  }
  const app = new App()
  const quitting = createAppQuit({
    global: env.global,
    app: () => app,
    windows: () => windows,
    lock: {
      refused: () => requested && !held(),
      takeOver: () => { lock.takeOver() },
      release: () => { lock.release() }
    },
    name: () => renamed ?? fromPackage.name ?? manifest?.name ?? 'The app',
    boots: env.config !== null,
    isReady: () => isReady,
    report: env.report
  })

  return {
    app,
    load: () => {
      loading ??= (async () => {
        const arrived = await answerTo(async () => await env.orivon.app.manifest()).catch((error: unknown) => unlisted(env, error))
        await lock.acquire()
        lock.listen(({ argv, cwd, additionalData }) => { second(argv, cwd, additionalData) }, () => { quitting.quit() })
        const [held, says] = await Promise.all([currentDefaults(env.orivon, arrived.capabilities.protocols ?? []), packageSays(env)])
        for (const scheme of held) defaults.add(scheme)
        fromPackage = says
        manifest = arrived
      })()
      return loading
    },
    sandboxed: () => sandboxForced,
    ready: () => {
      if (isReady) return
      isReady = true
      markReady()
      // As on Linux, `will-finish-launching` comes just before `ready`. A throw does not stop the other event.
      const errors: unknown[] = []
      for (const [event, args] of [['will-finish-launching', []], ['ready', [newEvent(), {}]]] as const) {
        try {
          app.emit(event, ...args)
        } catch (error) {
          errors.push(error)
        }
      }
      for (const each of waiting.splice(0)) tell('second-instance', ...each)
      links.ready()
      for (const error of errors.slice(1)) env.report(error)
      if (errors.length > 0) throw errors[0]
    },
    windowCreated: (window) => {
      // A window's `webContents` is made inside its constructor, before the window is complete.
      if (!seen.has(window.webContents)) {
        seen.add(window.webContents)
        app.emit('web-contents-created', newEvent(), window.webContents)
      }
      windows.push(window)
      quitting.windowOpened()
      if (window.id === 1) watchTabWindow(env.global, app, window as TabWindow, env.report)
      app.emit('browser-window-created', newEvent(), window)
    },
    windowClosed: () => { quitting.windowClosed() }
  }
}
