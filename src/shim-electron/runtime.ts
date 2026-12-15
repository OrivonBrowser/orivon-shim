// The composition root of the Electron runtime. It builds the parts in the order `seams.ts` fixes, makes the realm's
// one `electron` module out of them, and answers the `RuntimeApi` every bundle reaches through
// `globalThis.__orivonElectron.runtime`.
//
// A realm gets its runtime one of two ways, and both take the factories as an argument, so the caller passes the real
// parts. In a page whose build placed the boot, the shared-runtime script calls `startSharedRuntime` as it evaluates:
// the boot has left the env at `globalThis.__orivonElectron.env`, and the runtime is written beside it. In a page that
// imports `electron` and has no boot, the module `index.ts` imports first calls `startPageRuntime`, which builds an
// env over a page host that holds nothing, keeps the runtime for the bundle, and loads the app and makes it ready
// itself. `generated/exports.ts` then reads its named exports off `realmElectron()`.
//
// The `electron` module has every export name of Electron (`generated/electron-exports.json`). A name a part or a
// module factory gives is that value. Any other is a stand-in: it can be imported, read and passed around, and it
// throws a named `ElectronShimError` when it is called or constructed or a member of it is called. Beside them the
// module has `getOrivon` and `ElectronShimError`, the two names `index.ts` exports that Electron has not. Any other
// name Electron does not have reads as a function that throws by that name when called.

import { createContextBridge } from './context-bridge.js'
import EXPORT_DATA from './generated/electron-exports.json'
import { ElectronShimError, refuse } from './errors.js'
import { getOrivon } from './get-orivon.js'
import { addRemote, createRemoteMain, REMOTE_MAIN_SPECIFIER, REMOTE_SPECIFIERS } from './remote.js'
import { createModuleTable, type ModuleTable } from './require.js'
import { notConsidered, refusingProxy, unimplementedMember } from './unimplemented.js'
import {
  RUNTIME_GLOBAL,
  type BootEnv, type CreatePageHost, type FrameJoin, type PageHost, type ProcessLike, type RealmGlobal, type RuntimeApi,
  type RuntimeEnv, type RuntimeFactories, type RuntimeGlobal, type RuntimeParts, type RuntimeSeed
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
    BrowserWindow: windows.BrowserWindow
  }
  for (const module of factories.modules) Object.assign(members, module(parts))

  const table = createModuleTable()
  const composed = electronModule(members)
  electron = composed
  for (const specifier of ELECTRON_SPECIFIERS) table.define(specifier, composed)
  table.define(REMOTE_MAIN_SPECIFIER, createRemoteMain())

  const api: RuntimeApi = {
    parts,
    require: table.require,
    define: table.define,
    process: roleProcesses(parts),
    adopt: (frame) => adoptFrame(api, members, table, frame)
  }
  return api
}

/** The module over `members`, given its own `remote`. A name not among them reads as a function that throws by name. */
function electronModule (members: Readonly<Record<string, unknown>>): ElectronModule {
  const own = { ...members }
  const electron = refusingProxy(own, notConsidered)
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
  return refusingProxy(callable, (member) => notConsidered(`${name}.${member}`))
}

/** `RuntimeApi.process`: the realm's own `process` for every role but main, whose own object inherits from it. */
function roleProcesses (parts: RuntimeParts): RuntimeApi['process'] {
  let main: ProcessLike | undefined
  return (role) => {
    const own = realmProcess(parts.global)
    if (role !== 'main') return own
    main ??= mainProcess(own, parts)
    return main
  }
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
 * `RuntimeApi.adopt`. The window model finds the hidden window the frame belongs to and seats it; the frame's
 * runtime answers the same modules, from the same table, but for an `electron` of its own. Its `ipcRenderer` is the
 * frame's; its `contextBridge` exposes on the frame's `window`, and has every other member of the tab's, those the
 * support rows gave among them; `getCurrentWindow()` and `getCurrentWebContents()`, which the remote module adds,
 * answer the frame's own window and that window's `webContents`. Every other member is the tab's. Its `process` for
 * main is main's, and for the other roles the frame's own, else the tab's.
 */
function adoptFrame (tab: RuntimeApi, members: Readonly<Record<string, unknown>>, table: ModuleTable, frame: FrameJoin): RuntimeGlobal {
  const { parts } = tab
  const { config } = parts
  if (config === null) throw refuse('BrowserWindow', 'invalid-usage', 'A hidden frame joins the runtime a boot started, and this page has no boot.')
  const seat = parts.windows.adopt(frame)
  const env: BootEnv = {
    orivon: parts.orivon,
    config,
    global: frame.global,
    page: frame.page,
    task: parts.task,
    report: reporter(frame.global, () => frame.page)
  }
  const electron = electronModule({
    ...members,
    ipcRenderer: seat.ipcRenderer,
    // What the tab's refuses by name, the frame's refuses too.
    contextBridge: { ...(members.contextBridge as object | undefined), ...createContextBridge(frame.global) },
    getCurrentWindow: () => seat.window,
    getCurrentWebContents: () => seat.window.webContents
  })
  const runtime: RuntimeApi = {
    parts: { ...env, electron: electronOf(() => electron), ipc: parts.ipc, app: parts.app, windows: parts.windows },
    require: (specifier) => ELECTRON_SPECIFIERS.includes(specifier) ? electron : table.require(specifier),
    define: table.define,
    process: (role) => role === 'main' ? tab.process('main') : frame.global.process ?? tab.process('page'),
    adopt: tab.adopt
  }
  return { env, runtime }
}

/** The shared-runtime script, as it evaluates: composes the env the boot left, and writes the runtime beside it. A second call answers the same runtime. */
export function startSharedRuntime (factories: RuntimeFactories, global: RealmGlobal = realm()): RuntimeApi {
  const slot = global[RUNTIME_GLOBAL]
  if (slot?.env === undefined) {
    throw refuse(RUNTIME_GLOBAL, 'invalid-usage',
      `The Electron runtime script composes the env the boot leaves at globalThis.${RUNTIME_GLOBAL}.env, and this page has none: ` +
        'a build places the boot first in the page, and the boot loads this script.')
  }
  const runtime = slot.runtime ?? createElectronRuntime(slot.env, factories)
  slot.runtime = runtime
  return runtime
}

/** The runtime each realm started for a page with no boot. */
const pageRuntimes = new WeakMap<object, RuntimeApi>()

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
  void app.load().then(() => { app.ready() }).catch(report)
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
