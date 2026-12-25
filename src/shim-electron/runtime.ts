// The composition root of the Electron runtime. It builds the parts in the order `seams.ts` fixes, makes the realm's
// one `electron` module out of them, and answers the `RuntimeApi` every bundle reaches through
// `globalThis.__orivonElectron.runtime`.
//
// A realm gets its runtime one of two ways, and both take the factories as an argument, so the caller passes the real
// parts. In a page whose build placed the boot, the shared-runtime script calls `startSharedRuntime` as it evaluates:
// the boot has left the env at `globalThis.__orivonElectron.env`, and the runtime is written beside it. In a page that
// imports `electron` and has no boot, the module `index.ts` imports first calls `startPageRuntime`, which builds an
// env over a page host that holds nothing, keeps the runtime for the bundle, and loads the app and makes it ready
// itself. `generated/exports.ts` then reads its named exports off `realmElectron()`. In the frame of a hidden window
// the shared-runtime script composes a runtime of the frame's own, seated through the tab's (`joinTab`).
//
// The `electron` module has every export name of Electron (`generated/electron-exports.json`). A name a part or a
// module factory gives is that value. Any other is a stand-in: it can be imported, read and passed around, and it
// throws a named `ElectronShimError` when it is called or constructed or a member of it is called. Beside them the
// module has `getOrivon` and `ElectronShimError`, the two names `index.ts` exports that Electron has not. Any other
// name Electron does not have reads as a function that throws by that name when called.

import { guardMessages } from './apart-messages.js'
import { createContextBridge } from './context-bridge.js'
import { createWebFrame } from './web-frame.js'
import EXPORT_DATA from './generated/electron-exports.json'
import { ElectronShimError, refuse } from './errors.js'
import { getOrivon } from './get-orivon.js'
import { tabOf } from './hidden-frame.js'
import { crossingOf } from './realm-crossing.js'
import { addRemote, createRemoteMain, REMOTE_MAIN_SPECIFIER, REMOTE_SPECIFIERS } from './remote.js'
import { createModuleTable, createResolver, placeIn, type ModuleTable, type SourceFiles } from './require.js'
import { notConsidered, refusingProxy, unimplementedMember } from './unimplemented.js'
import {
  RUNTIME_GLOBAL,
  type BootEnv, type BrowserWindowLike, type CreatePageHost, type PageHost, type ProcessLike, type RealmGlobal, type RuntimeApi,
  type RuntimeEnv, type RuntimeFactories, type RuntimeParts, type RuntimeSeed
} from './seams.js'

/** The `electron` module: one object per realm, which every export name of Electron is a member of. */
export type ElectronModule = Readonly<Record<string, any>>

/** One export of Electron's `electron` module, as `generated/electron-exports.json` lists it. */
export interface ElectronExport {
  readonly name: string
  /** The processes whose `electron` has it. Main, the preload and the page share one module here, which has them all. */
  readonly process: readonly ('main' | 'renderer' | 'utility')[]
  readonly type: 'module' | 'class' | 'function'
}

export const ELECTRON_EXPORTS = EXPORT_DATA.exports as unknown as readonly ElectronExport[]

/** Every specifier that answers the `electron` module. */
export const ELECTRON_SPECIFIERS: readonly string[] = [
  'electron', 'electron/main', 'electron/renderer', 'electron/common', 'electron/utility', ...REMOTE_SPECIFIERS
]

/** `RuntimeEnv.electron` over the module `read` answers once it is composed. Until then a call throws by name. */
function electronOf (read: () => ElectronModule | undefined): RuntimeEnv['electron'] {
  return () => {
    const electron = read()
    if (electron === undefined) {
      throw refuse('electron', 'invalid-usage',
        'The electron module was read while the runtime was still composing it: a part or a module reads it when one of its own members is called, never as its factory runs.')
    }
    return electron
  }
}

/**
 * Builds the IPC bus, the app core and the window model from `seed`, in that order, each from what came before it;
 * calls each module factory once with the parts, in order; and answers the runtime over the `electron` module they
 * make. The module's members, a later one replacing an earlier one of the same name: a stand-in for every export of
 * Electron; `getOrivon` and `ElectronShimError`; `app`, `ipcMain`, `ipcRenderer` and `BrowserWindow` from the parts;
 * what each module factory gives; `remote`, which is the module itself. Every part is given the seed and `electron()`, which answers that module.
 */
export function createElectronRuntime (seed: RuntimeSeed, factories: RuntimeFactories): RuntimeApi {
  guardMessages(seed.global)
  let electron: ElectronModule | undefined
  const env: RuntimeEnv = { ...seed, electron: electronOf(() => electron) }
  const ipc = factories.ipc(env)
  const app = factories.app(env)
  const windows = factories.windows({ ...env, ipc, app })
  const parts: RuntimeParts = { ...env, ipc, app, windows }
  const members: Record<string, unknown> = {
    ...standIns(),
    getOrivon,
    ElectronShimError,
    app: app.app,
    ipcMain: ipc.ipcMain,
    ipcRenderer: windows.ipcRenderer,
    BrowserWindow: windows.BrowserWindow,
    ...(windows.BaseWindow === undefined ? {} : { BaseWindow: windows.BaseWindow })
  }
  for (const module of factories.modules) Object.assign(members, module(parts))

  const table = createModuleTable()
  const composed = electronModule(members)
  electron = composed
  for (const specifier of ELECTRON_SPECIFIERS) table.define(specifier, composed)
  table.define(REMOTE_MAIN_SPECIFIER, createRemoteMain())

  const resolveFrom = createResolver(table, sourceFiles(parts, table))
  // The page's own `require`, which cannot know the folder of the script that calls it.
  Object.assign(table.require, { resolve: resolveFrom(undefined) })
  const api: RuntimeApi = {
    parts,
    resolveFrom,
    require: table.require,
    define: table.define,
    process: roleProcesses(parts),
    console: roleConsoles(table, parts.global),
    expects: (global) => parts.windows.expects?.(global) === true,
    adopt: (frame) => {
      if (parts.config === null) throw refuse('BrowserWindow', 'invalid-usage', 'A hidden frame joins the runtime a boot started, and this page has no boot.')
      guardMessages(frame.global)
      return { ...parts.windows.adopt(frame), electron: members }
    }
  }
  return api
}

/**
 * What `require.resolve` may answer a path for: a file the config names in `sources`, which the site holds in another
 * form and the page's files do not, and a file the page's `fs` finds at that path (one the app packed). The `fs` is the
 * table's, asked at the call; where it cannot answer synchronously, the path is no file.
 */
function sourceFiles (parts: RuntimeParts, table: ModuleTable): SourceFiles {
  const root = parts.config?.appPath ?? '/'
  const entries = new Set((parts.config?.sources ?? []).map((entry) => placeIn(root, entry)))
  return (path) => {
    if (entries.has(path)) return true
    try {
      return (table.require('fs') as { statSync (path: string): { isFile (): boolean } }).statSync(path).isFile()
    } catch {
      return false
    }
  }
}

/** The module over `members`, given its own `remote`. A name not among them reads as a function that throws by name. */
function electronModule (members: Readonly<Record<string, unknown>>): ElectronModule {
  const own = { ...members }
  // Every export of Electron is a member, a stand-in where no part gives one, so no name is left to refuse.
  const electron = refusingProxy(own, notConsidered, [])
  addRemote(own, electron)
  return electron
}

/** A stand-in for every export of Electron, made for each runtime, so each module's stand-ins are its own. */
function standIns (): Record<string, unknown> {
  const made: Record<string, unknown> = {}
  for (const { name, type } of ELECTRON_EXPORTS) made[name] = type === 'module' ? unimplementedMember(name) : refusingCallable(name)
  return made
}

/**
 * A class or a function no part gives. Calling it, constructing it or a class that extends it, and calling a static
 * member read off it each throw by name; `typeof`, `instanceof`, `name` and `extends` work as on any function.
 */
function refusingCallable (name: string): unknown {
  // A `function`, never an arrow: an arrow has no prototype, so `new` and `extends` would fail with a bare TypeError.
  const callable = function (): never { throw notConsidered(name) }
  Object.defineProperty(callable, 'name', { value: name, configurable: true })
  return refusingProxy(callable, (member) => notConsidered(`${name}.${member}`), 'any')
}

/** `RuntimeApi.process`: the realm's own `process` for every role but main, whose own object inherits from it. */
function roleProcesses (parts: RuntimeParts): RuntimeApi['process'] {
  let main: ProcessLike | undefined
  return (role) => {
    const own = realmProcess(parts.global)
    if (role !== 'main') return own
    if (main === undefined) {
      main = mainProcess(own, parts)
      boxUncaughtOfMain(main, parts)
    }
    return main
  }
}

/** `RuntimeApi.console`: the realm's own `console` for every role but main, whose own is made at main's first use of it, before a page's script runs. */
function roleConsoles (table: { readonly require: (specifier: string) => unknown }, global: RealmGlobal): RuntimeApi['console'] {
  let main: Console | undefined
  const realm = (): Console => {
    try { return table.require('console') as Console } catch { return (global as { console?: Console }).console ?? console }
  }
  return (role) => role === 'main' ? (main ??= ownConsole(realm())) : realm()
}

/** A console that prints through `shared`'s methods as they are now. A class it holds (`console.Console`) and what is added to `shared` later are read off it. */
function ownConsole (shared: Console): Console {
  const own = Object.create(shared) as Record<string, unknown>
  for (const [name, member] of Object.entries(Object.getOwnPropertyDescriptors(shared))) {
    if (typeof member.value !== 'function' || /^[A-Z]/.test(name)) continue
    // orivon:locked-global -- `own` is main's console, made above, never a page global
    Object.defineProperty(own, name, { value: (member.value as (...args: unknown[]) => unknown).bind(shared), writable: true, configurable: true, enumerable: true })
  }
  return own as unknown as Console
}

function realmProcess (global: RealmGlobal): ProcessLike {
  const own = global.process
  if (own === undefined) {
    throw refuse('process', 'invalid-usage', 'This page has no `process`, which Orivon gives a Web3site\'s tab before any of its scripts run; the Electron runtime runs only in such a tab.')
  }
  return own
}

/**
 * Main's `process`: it inherits every member of the realm's, so a change made there shows here, and carries its own
 * `argv` (`[execPath]`: the app was started with no arguments), `resourcesPath` (the folder above the path
 * `app.getAppPath()` answers) and, with identity on, `type` `'browser'`.
 */
function mainProcess (own: ProcessLike, parts: RuntimeParts): ProcessLike {
  const appPath = parts.app.app.getAppPath().replace(/\/+$/, '')
  const main = Object.create(own) as ProcessLike
  main.argv = [own.execPath]
  main.resourcesPath = appPath.slice(0, appPath.lastIndexOf('/'))
  if (parts.config?.identity.identify !== false) main.type = 'browser'
  return main
}

/**
 * Electron shows a box for a throw of main's that no listener takes. Main and the page are one realm here, so a throw
 * is main's where it names main's bundle. While the page is held the boot shows the error itself. A rejection shows
 * none, as in Electron's main.
 */
function boxUncaughtOfMain (main: ProcessLike, parts: RuntimeParts): void {
  const url = parts.config?.main.url
  const { global } = parts
  const listen = global.addEventListener as ((type: 'error', listener: (event: ErrorEvent) => void) => void) | undefined
  if (url === undefined || global.location === undefined || listen === undefined) return
  const file = new URL(url, `${global.location.origin}/`).href
  const asked = main as ProcessLike & { listenerCount?: (event: string) => number, hasUncaughtExceptionCaptureCallback?: () => boolean }
  listen.call(global, 'error', (event) => {
    if (parts.page.held || event.filename !== file) return
    if ((asked.listenerCount?.('uncaughtException') ?? 0) > 0 || asked.hasUncaughtExceptionCaptureCallback?.() === true) return
    const error = event.error as { stack?: string, name?: string, message?: string } | null | undefined
    const shown = error?.stack ?? (error == null ? event.message : `${error.name}: ${error.message}`)
    const dialog = parts.electron().dialog as { showErrorBox: (title: string, content: string) => void }
    dialog.showErrorBox('A JavaScript error occurred in the main process', `Uncaught Exception:\n${shown}`)
  })
}

/** The members of `ipcRenderer` that copy what they are sent, as Electron's IPC copies a message. */
const IPC_SENDS = ['send', 'invoke', 'sendSync', 'postMessage'] as const

/**
 * The runtime of a hidden frame's own realm, composed by the runtime script as it is evaluated there: a table of
 * modules of the frame's own, which the script fills with the built-ins it evaluated in the frame, and an `electron`
 * of the frame's own over the app the tab runs. `tab.adopt` seats the frame's window first. Of `electron`, the
 * frame's own are `webFrame` (the frame's page), `ipcRenderer` (the window's side of the bus), `contextBridge` (it exposes on the frame's `window`,
 * and refuses what the tab's refuses), `getCurrentWindow()` and `getCurrentWebContents()` (the frame's window and
 * its `webContents`), `getOrivon`, `ElectronShimError` and `remote`; every other member is the tab's. Each value of
 * the tab's it reaches, those members and the window among them, is a stand-in of the frame's realm, and what passes
 * through one crosses as `realm-crossing.ts` says: copied, never shared. The sends of its `ipcRenderer` are the one
 * exception: they are handed the page's own values, which the bus copies as Electron's IPC copies a message
 * (`ipc-copy.ts`), so an instance of a class arrives as its plain data and never as a stand-in. Its `process` is the
 * frame's own, and main's inherits from it.
 */
function joinTab (env: BootEnv, tab: RuntimeApi): RuntimeApi {
  const { global } = env
  const offer = tab.adopt({ global, page: env.page })
  const { standIn, copiesItsArguments } = crossingOf(global, tab.parts.global)
  for (const name of IPC_SENDS) copiesItsArguments(Reflect.get(offer.ipcRenderer, name))
  const members: Record<string, unknown> = {}
  for (const [name, member] of Object.entries(offer.electron)) members[name] = standIn(member)
  const window = standIn(offer.window) as BrowserWindowLike
  const electron = electronModule({
    ...members,
    getOrivon,
    ElectronShimError,
    ipcRenderer: standIn(offer.ipcRenderer),
    contextBridge: { ...(members.contextBridge as object | undefined), ...createContextBridge(global) },
    webFrame: createWebFrame(global),
    getCurrentWindow: () => window,
    getCurrentWebContents: () => window.webContents
  })
  const table = createModuleTable()
  for (const specifier of ELECTRON_SPECIFIERS) table.define(specifier, electron)
  table.define(REMOTE_MAIN_SPECIFIER, createRemoteMain())
  const { ipc, app, windows } = tab.parts
  const parts: RuntimeParts = { ...env, orivon: global.orivon ?? env.orivon, electron: electronOf(() => electron), ipc, app, windows }
  const resolveFrom = createResolver(table, sourceFiles(parts, table))
  Object.assign(table.require, { resolve: resolveFrom(undefined) })
  return { parts, resolveFrom, require: table.require, define: table.define, process: roleProcesses(parts), console: roleConsoles(table, parts.global), adopt: tab.adopt, expects: tab.expects ?? (() => false) }
}

/**
 * The shared-runtime script, as it evaluates: composes the env the boot left, and writes the runtime beside it. In the
 * frame of a hidden window the runtime is the frame's own (`joinTab`). A second call answers the same runtime.
 */
export function startSharedRuntime (factories: RuntimeFactories, global: RealmGlobal = realm()): RuntimeApi {
  const slot = global[RUNTIME_GLOBAL]
  if (slot?.env === undefined) {
    throw refuse(RUNTIME_GLOBAL, 'invalid-usage',
      `The Electron runtime script composes the env the boot leaves at globalThis.${RUNTIME_GLOBAL}.env, and this page has none: ` +
        'a build places the boot first in the page, and the boot loads this script.')
  }
  if (slot.runtime == null) {
    const tab = tabOf(global)
    slot.runtime = tab === undefined ? createElectronRuntime(slot.env, factories) : joinTab(slot.env, tab.runtime)
  }
  return slot.runtime
}

/** The runtime each realm started for a page with no boot. */
const pageRuntimes = new WeakMap<object, RuntimeApi>()

/** The step a page with no boot takes between its app being loaded and made ready, as the boot takes its own. */
const readySteps = new WeakMap<object, (runtime: RuntimeApi) => Promise<void>>()

/** Has `step` run before `ready` in a page with no boot; called as the page's modules are evaluated, before `ready` can fire. */
export function beforePageReady (step: (runtime: RuntimeApi) => Promise<void>, global: RealmGlobal = realm()): void {
  readySteps.set(global, step)
}

/** The runtime started for a page with no boot, or `undefined` in one a boot started. */
export function pageRuntimeOf (global: RealmGlobal = realm()): RuntimeApi | undefined {
  return pageRuntimes.get(global)
}

/**
 * The runtime of a page that imports `electron` and has no boot. Answers the boot's where one runs, and the one it
 * started before in this realm. Otherwise builds an env with no config over a page host that holds nothing, composes
 * the parts, then loads the app and makes it ready; a load that fails is reported and leaves the app not ready.
 */
export function startPageRuntime (factories: RuntimeFactories, createPageHost: CreatePageHost, global: RealmGlobal = realm()): RuntimeApi {
  const running = global[RUNTIME_GLOBAL]?.runtime ?? pageRuntimes.get(global)
  if (running != null) return running
  const { orivon } = global
  if (orivon === undefined) {
    throw refuse('electron', 'invalid-usage', 'The electron module needs window.orivon, which only exists inside a Web3site\'s tab.')
  }
  let page: PageHost | undefined
  const base = { orivon, config: null, global, task: realmTask(global), report: reporter(global, () => page) }
  page = createPageHost(base)
  const runtime = createElectronRuntime({ ...base, page }, factories)
  pageRuntimes.set(global, runtime)
  const { app, report } = runtime.parts
  void app.load()
    .then(async () => { await readySteps.get(global)?.(runtime).catch(report) })
    .then(() => { app.ready() })
    .catch(report)
  return runtime
}

/** The `electron` module of the realm's runtime: the boot's, else the one `startPageRuntime` started. Throws by name before either. */
export function realmElectron (global: RealmGlobal = realm()): ElectronModule {
  const runtime = global[RUNTIME_GLOBAL]?.runtime ?? pageRuntimes.get(global)
  if (runtime == null) {
    throw refuse('electron', 'invalid-usage',
      'The electron module was evaluated before its runtime started: the runtime script of a built Electron app, or the module that starts the runtime of a page with no boot, runs first.')
  }
  return runtime.require('electron') as ElectronModule
}

function realm (): RealmGlobal {
  return globalThis as unknown as RealmGlobal
}

/** `RuntimeEnv.task`: the realm's `setImmediate`, read at each call, else a zero timer. */
function realmTask (global: RealmGlobal): RuntimeEnv['task'] {
  return (run) => {
    if (typeof global.setImmediate === 'function') global.setImmediate(run)
    else setTimeout(run, 0)
  }
}

/** `RuntimeEnv.report`: the page's overlay while it is held, then the realm's `reportError`. Never throws. */
function reporter (global: RealmGlobal, page: () => PageHost | undefined): RuntimeEnv['report'] {
  return (error) => {
    try {
      const host = page()
      if (host?.held === true) host.showError(error)
      else if (typeof global.reportError === 'function') global.reportError(error)
      else console.error(error)
    } catch {
      // A reporter that throws has nowhere left to send its own error, and its caller is past catching one.
    }
  }
}
