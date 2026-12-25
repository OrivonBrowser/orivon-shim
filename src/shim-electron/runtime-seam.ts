// The runtime's seam: what each part's factory is given, what the parts add up to, and the two globals by which the
// boot, the runtime script and the bundles around them reach one another. Types and two constants, nothing that runs;
// `seams.ts` re-exports every name, and says the order the parts run in.

import type { BootConfig } from './boot-contract.js'
import type { Orivon } from '../contracts/capability-api.js'
import type { IpcBus } from './ipc-seam.js'
import type { AheadFile, HeldStart } from '../shim/worker/protocol.js'
import type { AppCore, BundleRole, PageHost, ProcessLike, RealmGlobal } from './seams.js'
import type { FrameJoin, FrameSeat, WindowModel } from './window-seam.js'

// ---- What a part is given, and what the parts add up to

/** What every part's factory is given: a `RuntimeSeed`, and the realm's `electron` module, which the runtime adds as it composes the parts. */
export interface RuntimeEnv {
  readonly orivon: Orivon
  /** What the build told the boot. `null` where no boot ran: a page that imports `electron` and has no main. */
  readonly config: BootConfig | null
  readonly global: RealmGlobal
  readonly page: PageHost
  /**
   * Runs `run` in a later task of the page: after the caller returns and after every microtask it left. Tasks run in
   * the order asked. This is the "later task" of `ipcRenderer.send` and the "one task" a load waits. The real one is
   * the realm's `setImmediate` (a message task, which a hidden tab does not slow as it does a timer), or
   * `setTimeout(run, 0)` in a realm that has none; a test passes a queue it drains by hand.
   */
  task (run: () => void): void
  /**
   * Where an error goes that no caller is left to catch: a listener that threw in a task the runtime started, a
   * preload that threw. While the page is held it is `page.showError(error)`; afterwards the realm's
   * `reportError`, so the app's own `error` handlers and the console see it as uncaught. Never throws.
   */
  report (error: unknown): void
  /**
   * The realm's `electron` module: what `require('electron')` answers there. A part reads what another file adds to
   * the module off it (`session`, `webFrame`), at each use, so no part imports another file's exports. The runtime
   * fills it once the parts and the modules are composed; a call made before that, while a factory runs, throws by name.
   */
  electron (): Record<string, unknown>
  /** The program the boot is starting before the app asks (`program-step.ts`), where its config names one. */
  readonly early?: EarlyFacts
}

/** The answer of the boot's `program` step. */
export interface EarlyFacts {
  /** The Worker the program's first start runs in. Gone once that start took it, after a minute, or if it failed. */
  worker?: Worker
  /** What that Worker was told (`prepare`), once it was: a start that says the same takes it. */
  told?: { readonly held: HeldStart, readonly files: readonly AheadFile[] }
}

/**
 * What a realm's runtime is composed from: every member of the env but the one the runtime itself adds. In a page
 * with a boot, the boot builds it and leaves it at `globalThis.__orivonElectron.env`; in a page with none, the
 * `electron` module builds its own.
 */
export type RuntimeSeed = Omit<RuntimeEnv, 'electron'>

/** The one object the runtime is composed of: the env, and the three parts built from it in this order. */
export interface RuntimeParts extends RuntimeEnv {
  readonly ipc: IpcBus
  readonly app: AppCore
  readonly windows: WindowModel
}

/** `page-hold.ts` exports `createPageHost`. The boot calls it first, before anything else exists. With a `config` of `null` it holds nothing. */
export type CreatePageHost = (env: Omit<RuntimeSeed, 'page'>) => PageHost
/** `ipc.ts` exports `createIpcBus`. */
export type CreateIpcBus = (env: RuntimeEnv) => IpcBus
/** `app.ts` exports `createAppCore`. */
export type CreateAppCore = (env: RuntimeEnv) => AppCore
/** `browser-window.ts` exports `createWindowModel`; it is built last, from the two before it. */
export type CreateWindowModel = (env: RuntimeEnv & Pick<RuntimeParts, 'ipc' | 'app'>) => WindowModel

/** One file's share of the `electron` module: export name to value (`{ Menu }`, `{ session, Session }`). */
export type ElectronExports = Readonly<Record<string, unknown>>
/** What every other file that adds to `electron` exports (`menu.ts`, `session.ts`, `context-bridge.ts`): one function of the composed runtime, called once after the parts exist. */
export type ModuleFactory = (parts: RuntimeParts) => ElectronExports

/** What the runtime is composed from. The `electron` module passes the real factories; a test passes fakes. */
export interface RuntimeFactories {
  readonly ipc: CreateIpcBus
  readonly app: CreateAppCore
  readonly windows: CreateWindowModel
  /** Called in order; a later file's export replaces an earlier one of the same name. */
  readonly modules: readonly ModuleFactory[]
}

/** What the boot of a realm builds its runtime from: a seed that has a config. */
export type BootEnv = RuntimeSeed & { readonly config: BootConfig }
/**
 * One step the boot runs: `identity.ts`'s between the gate and the runtime script, and `install-files.ts`'s between
 * the runtime script and `AppCore.load()`, where the config lists files. In the page of a hidden window only the
 * identity's runs. A rejection stops the boot, which shows it with `page.showError`.
 */
export type BootStep = (env: BootEnv) => void | Promise<void>
/** The boot's step for the program the app starts first. Runs between the identity and the runtime script; `undefined` where there is none to start. Never throws. */
export type ProgramStep = (env: BootEnv) => EarlyFacts | undefined

// ---- The two globals

/** The name of the function the boot script defines, and the last line of that script calls with its config. */
export const BOOT_GLOBAL = '__orivonElectronBoot'
/**
 * Holds the page from its first statement (`CreatePageHost`), then returns. The rest happens in later tasks and ends
 * with the page released by a window, or held under `PageHost.showError`, or held under one line of notice where the
 * gate found no `orivon`, no `process` or no grant of the app's files.
 */
export type BootFunction = (config: BootConfig) => void

/** The name of the one global the runtime keeps: a `RuntimeGlobal`. A page with no boot has none. */
export const RUNTIME_GLOBAL = '__orivonElectron'

/** `globalThis.__orivonElectron`: two slots, one writer each. */
export interface RuntimeGlobal {
  /** Takes Node's globals and `orivon` off the realm of a frame that was given them. The shim's own code there keeps them. */
  bare?: (() => void) | undefined
  /** Written once by the boot, before it loads the runtime script: what that script composes the parts from. */
  readonly env: BootEnv
  /** Written once by the runtime script as it evaluates; `null` until then. The stubs in a bundle read only this. */
  runtime: RuntimeApi | null
}

/**
 * What the one shared runtime offers the bundles around it. A bundle of a built app holds no built-in and no
 * `electron`: its bundler resolves each such specifier to a stub whose body is `module.exports =
 * globalThis.__orivonElectron.runtime.require('<specifier>')`, so main, the preload and the page share every module.
 */
export interface RuntimeApi {
  readonly parts: RuntimeParts
  /**
   * The module of `specifier`, as Node's `require` answers it: a built-in by its bare or `node:` name;
   * `electron`, `electron/main`, `electron/renderer`, `electron/common`, `electron/utility`, `@electron/remote` and
   * `@electron/remote/renderer`, which are one object; and `@electron/remote/main`, an object of its own whose
   * `initialize` and `enable` do nothing. Reading a name `electron` does not have answers a function that throws by
   * that name when called. A specifier the table lacks throws an error whose `code` is `MODULE_NOT_FOUND`. It is also
   * the page's global `require`, for a call whose argument the build could not read.
   */
  require (specifier: string): unknown
  /** Adds a module to the table `require` answers from. The runtime script calls it for each built-in it carries. */
  define (specifier: string, exports: unknown): void
  /**
   * The `process` of a role. For `page` and `preload`, the realm's own. For `main`, an object that inherits from
   * the realm's and carries its own `type` (`'browser'`), `resourcesPath` and `argv` (`[execPath]`). For `process`,
   * asked in the Worker a utility process runs in, that realm's own, whose `type` is `'utility'`. A bundle never
   * reads `globalThis.process` for itself: its bundler binds the free name `process`, and the specifiers `process`
   * and `node:process`, to `globalThis.__orivonElectron.runtime.process('<role>')`.
   */
  process (role: BundleRole): ProcessLike
  /**
   * The `console` of a role. For `main`, an object of its own over the realm's: what it is told is printed by the page's
   * console as it was before the app ran, and a method the app replaces on either is not replaced on the other, as in
   * Electron, where each is the console of a process. An app that forwards main's lines to its window, whose page prints
   * them, would otherwise hear each again. For every other role, the realm's own. The plugin binds main's free name
   * `console`, and the specifiers `console` and `node:console`, to it; `globalThis.console` stays the realm's.
   */
  console (role: BundleRole): Console
  /**
   * `require.resolve` for the code of one module: a bundle's `require.resolve(...)` asks this for a path the bundle does
   * not hold, with the folder the module stands in (`src/shim/polyfills/bundle-require.ts`). The answer is Node's `require.resolve`: a built-in by the name it was asked for, and a relative or absolute path as the
   * absolute path of the file it names, for a file of the app's source tree that the page can name (an entry of the
   * file the boot config names in `sources`, or a file the app packed). Anything else throws an error whose `code` is
   * `MODULE_NOT_FOUND`; a path that names no such file is never answered. With no folder, a relative path throws.
   */
  resolveFrom (folder: string | undefined): (request: string) => string
  /**
   * Seats a hidden frame in the app: called by the runtime script as it is evaluated in the frame, on the tab's
   * runtime (`parent.__orivonElectron.runtime`), before the frame's runtime is written. The window model finds the
   * window the frame is the page of and drives `frame.page` from here on; the answer is what the frame's runtime
   * composes its `electron` from. On a frame's own runtime it is the tab's.
   */
  adopt (frame: FrameJoin): FrameOffer
  /** Whether `global` is a window of the system the app opened for one of its windows, which may join. */
  expects?: (global: RealmGlobal) => boolean
}

/** What the tab's runtime hands the runtime of a hidden frame it seats: the window's seat, and the members of the tab's `electron`, by export name. Every value is of the tab's realm. */
export interface FrameOffer extends FrameSeat {
  readonly electron: Readonly<Record<string, unknown>>
}
