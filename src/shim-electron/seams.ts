// How the files of this folder reach each other: types and a few constants, nothing that runs.
//
// The Electron runtime is a few parts, one file each: the page host (`page-hold.ts`), the IPC bus (`ipc.ts`), the
// app core (`app.ts`), the window model (`browser-window.ts`). No part imports another part's file. A part imports
// this file, the leaves every part shares (`emitter.ts`, `errors.ts`, `unimplemented.ts`, `boot-contract.ts`) and
// `src/contracts/`; what it needs from a neighbour reaches it through the one argument its factory takes, typed
// below. Two files import the parts and wire them: `boot.ts`, the script a built page starts with, and the runtime
// behind `index.ts`, the `electron` module. So each part is tested against fakes of its neighbours, and a fake that
// does what the comments below say behaves as the real part does.
//
// Order at run time, in a page whose build placed the boot:
//   hold -> gate -> install files -> identity -> the runtime script -> `AppCore.load()` -> main -> `AppCore.ready()`
//   -> the first window's `loadURL` -> one task -> preload -> the held scripts and the replayed events.
// In a page with no boot the `electron` module composes the same parts over a page host that holds nothing.

import type { BootConfig } from './boot-contract.js'
import type { Orivon } from '../contracts/capability-api.js'

export type { BootConfig } from './boot-contract.js'

// ---- The emitter

export type EventName = string | symbol
export type Listener = (...args: any[]) => void

/**
 * The Node-style emitter every Electron object here is: `app`, `ipcMain`, `ipcRenderer`, a window, a `webContents`,
 * `nativeTheme`, a `Tray`. The one implementation is `EventEmitter` in `emitter.ts`, a class to extend; it is this
 * folder's own, not the `events` package, so the folder loads where no bundler aliases a Node module. It follows
 * Node's emitter where the two could differ:
 *
 * - `emit` calls the listeners at once, in the order added, with `this` as the emitter, and answers whether there
 *   was one. It calls the listeners the event had when it started: one added meanwhile waits for the next emit, one
 *   removed meanwhile is still called.
 * - A listener that throws stops the listeners after it, and the error leaves `emit`. Nothing is caught: a part
 *   that calls `emit` from a task of its own catches the error and hands it to `RuntimeEnv.report`.
 * - `emit('error', value)` with no listener throws `value`.
 * - `newListener` is emitted before a listener is added and `removeListener` after one is removed, each with the
 *   event name and the function as it was given.
 *
 * The class also has Node's `prependListener`, `prependOnceListener`, `listeners`, `eventNames`, `setMaxListeners`
 * and `getMaxListeners`, for an app that calls one; no part needs them of a neighbour.
 */
export interface Emitter {
  /** Adds `listener` after the ones the event has; the same function added twice runs twice. Answers the object it was called on, as every member that returns `this` does. `addListener` is the same member. */
  on (event: EventName, listener: Listener): this
  addListener (event: EventName, listener: Listener): this
  /** As `on`, for the next emit only: the listener is removed, then called. */
  once (event: EventName, listener: Listener): this
  /** Removes the instance of `listener` added last, named by the function `on` or `once` was given. `removeListener` is the same member. */
  off (event: EventName, listener: Listener): this
  removeListener (event: EventName, listener: Listener): this
  /** Removes the listeners of `event`; called with no argument, those of every event. */
  removeAllListeners (event?: EventName): this
  emit (event: EventName, ...args: unknown[]): boolean
  listenerCount (event: EventName): number
}

// ---- The realm

/** Which code a bundle of the build holds, as the build names it. */
export type BundleRole = 'page' | 'main' | 'preload' | 'process'

/**
 * `process`, as much of it as this folder reads or sets. The real one is the plain, extensible object the browser
 * installs before any page script runs; this folder may not import its type, so it is described by shape.
 */
export interface ProcessLike {
  /** Electron's: `'renderer'` on the realm's own `process`, `'browser'` on main's, `'utility'` in a utility process. Unset where identity is off. */
  type?: string
  /** Electron's, on main's `process` only: the folder above the app path. */
  resourcesPath?: string
  /** `node`, and with identity on, `electron` and `chrome`. */
  versions: Record<string, string>
  argv: string[]
  execPath: string
  env: Record<string, string | undefined>
  platform: string
}

/**
 * The realm's `globalThis`, as much of it as the parts share, every member optional so a test passes only what its
 * part reads. Any other name reads `unknown`: `contextBridge.exposeInMainWorld` writes keys of the app's choosing.
 */
export interface RealmGlobal {
  orivon?: Orivon
  process?: ProcessLike
  [BOOT_GLOBAL]?: BootFunction
  [RUNTIME_GLOBAL]?: RuntimeGlobal
  readonly document?: Document
  readonly navigator?: Navigator
  readonly location?: Location
  /** In a hidden frame, the tab's realm. */
  readonly parent?: RealmGlobal
  readonly setImmediate?: (run: () => void) => unknown
  readonly structuredClone?: <T>(value: T, options?: { transfer?: unknown[] }) => T
  readonly reportError?: (error: unknown) => void
  [name: string]: unknown
}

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
/** One step the boot runs between the gate and the runtime script (`install-files.ts`, then `identity.ts`). A rejection stops the boot, which shows it with `page.showError`. */
export type BootStep = (env: BootEnv) => void | Promise<void>

// ---- The page host: what holds the page and lets it go

/** The `type` a build gives every page script that runs code, so the page loads and runs none of them. */
export const HELD_SCRIPT_TYPE = 'orivon/held'
/** The attribute that keeps a held script's own kind: `module` or `classic`. */
export const HELD_KIND_ATTRIBUTE = 'data-orivon-type'

/**
 * Holds one document's scripts and load events until a window loads it, then lets them go in the order a browser
 * would have run them. One per realm: the tab's is `RuntimeEnv.page`; a hidden frame's boot makes its own.
 *
 * While held (from the boot's first statement, which is the host's construction):
 * - `document.readyState` reads `'loading'`.
 * - The real `readystatechange`, `DOMContentLoaded`, `load` and `pageshow` reach no listener registered after the
 *   host, bar one at the capture phase, which only main or the runtime could add. A listener registered before it
 *   at the event's own target (the browser's own, the build's early file) hears them, and the replay as well. One
 *   registered before it for `DOMContentLoaded` at the window hears only the replay.
 * - No held script has run. Main runs in this state.
 *
 * A real event that arrives after `release()` reaches only a listener registered before the host at the window's
 * capture phase; every other earlier listener hears the replay in its place.
 *
 * In a page with nothing held (no boot ran) `held` is `false` from the start, `release()` does nothing, and the
 * three promises follow the document's own events.
 */
export interface PageHost {
  /** `true` until `release()` is first called. */
  readonly held: boolean
  /**
   * Lets the page go. Returns at once; the steps then run in this order, each in a task of its own. A second call
   * does nothing. Nothing here throws or rejects: an error goes to `RuntimeEnv.report` and the next step runs.
   *
   * 1. Removes what `showError` and `paint` drew.
   * 2. Evaluates the preload (`config.preload`; skipped when `null`). It sees `document.readyState === 'loading'`.
   * 3. Releases the held scripts, each as a fresh element in the held tag's place, in the order a parser runs them:
   *    `async` ones first, in no order; then classic scripts that are not `defer`, in document order; then
   *    `readyState` reads `'interactive'` and `readystatechange` is replayed; then `defer` and module scripts, in
   *    document order, which therefore read `'interactive'`.
   * 4. Replays `DOMContentLoaded`. `whenDomReady()` resolves.
   * 5. Waits two animation frames. `whenPainted()` resolves.
   * 6. Waits for the real `load` and for the `load` or `error` of every released script. Then replays
   *    `readystatechange` with `readyState` reading `'complete'`, `load`, and `pageshow`. `whenLoaded()` resolves.
   *
   * After it resolves a promise the host lets two tasks pass (`RuntimeEnv.task`) before its next step. So what
   * waited on the promise has run by then, and so has every task that code asked for: a `dom-ready` listener runs
   * before `ready-to-show`, the messages a page was sent before `dom-ready` reach it before `ready-to-show`, and a
   * `ready-to-show` listener runs before the replayed `load`.
   */
  release (): void
  /** Resolves once the replayed `DOMContentLoaded` has been dispatched (step 4). The same promise on every call. */
  whenDomReady (): Promise<void>
  /** Resolves two animation frames after step 4, or after 100 ms in a tab that draws no frames (step 5). It always resolves. */
  whenPainted (): Promise<void>
  /** Resolves once the replayed `load` and `pageshow` have been dispatched (step 6). */
  whenLoaded (): Promise<void>
  /** Paints the page's background while it is held: a window's `backgroundColor`. Does nothing after `release()`. */
  paint (backgroundColor: string): void
  /**
   * While held: covers the page with an overlay that names the error (main threw, a promise of main's was rejected
   * with no handler, `app.exit()` or `app.quit()` was called, no runtime loaded), and the page stays held. A window
   * that loads later still releases it. After `release()`: logs the error and draws nothing, the page being the
   * app's to paint.
   */
  showError (error: unknown): void
}

// ---- IPC: one main side, one renderer side per window

/**
 * What a listener on the main side gets first. One object per message, shared by every listener of that message.
 * `senderFrame` is `sender.mainFrame`, `frameId` and `processId` are that frame's `routingId` and `processId`, and
 * `reply` is `sender.send`.
 */
export interface IpcMainEvent {
  /** The `webContents` whose page sent the message. */
  readonly sender: WebContentsLike
  readonly senderFrame: SenderFrame
  readonly frameId: number
  readonly processId: number
  reply (channel: string, ...args: unknown[]): void
  /**
   * What `sendSync` answers: the first value a listener sets before it returns. On a `sendSync` it reads back
   * `undefined`, as Electron's does; on a `send` it is kept and read by no one.
   */
  returnValue: unknown
  /** The ports an `ipcRenderer.postMessage` moved, as main holds them (`MessagePortMain`); empty otherwise. */
  readonly ports: readonly unknown[]
}
/** What a `handle` handler gets first. */
export type IpcInvokeEvent = Omit<IpcMainEvent, 'reply' | 'returnValue' | 'ports'>
/** What an `ipcRenderer` listener gets first. `sender` is the `ipcRenderer` it listens on; `ports` holds the page ports a `webContents.postMessage` moved, and is empty otherwise. */
export interface IpcRendererEvent { readonly sender: IpcRendererLike, readonly ports: readonly unknown[] }

export type IpcMainListener = (event: IpcMainEvent, ...args: any[]) => void
export type IpcHandler = (event: IpcInvokeEvent, ...args: any[]) => unknown
export type IpcRendererListener = (event: IpcRendererEvent, ...args: any[]) => void

/** `ipcMain`, and a `webContents.ipc`. Its events are channel names; a listener is an `IpcMainListener`. */
export interface IpcMainLike extends Emitter {
  /** One handler per channel: a second one for a channel that has one throws `invalid-usage`. */
  handle (channel: string, handler: IpcHandler): void
  /** As `handle`, for one `invoke`: the handler is removed, then called. */
  handleOnce (channel: string, handler: IpcHandler): void
  removeHandler (channel: string): void
}

/** `ipcRenderer`. Its events are channel names; a listener is an `IpcRendererListener`. */
export interface IpcRendererLike extends Emitter {
  /**
   * Returns at once. In a later task the message reaches the listeners of the sender's `webContents.ipc`, then those
   * of `ipcMain`, and no `ipcRenderer` listener. Each is reached by calling that emitter's `emit(channel, event,
   * ...args)`, read off the emitter at each delivery, so an app that replaces `ipcMain.emit` to relay messages
   * between its windows sees every one. A channel nobody listens on drops it.
   */
  send (channel: string, ...args: unknown[]): void
  /**
   * Waits its turn behind the messages this side sent earlier, then calls the channel's handler: the sender's
   * `webContents.ipc` handler when it has one, otherwise `ipcMain`'s. Resolves with what the handler returns or
   * resolves. When the handler throws or rejects, and when the channel has no handler, it rejects as Electron's
   * does: with a new plain `Error` whose message is `Error invoking remote method '<channel>': <the error as a
   * string>`, never with the handler's own error object.
   */
  invoke (channel: string, ...args: unknown[]): Promise<unknown>
  /**
   * At once: first delivers every message this side sent that is still waiting, in order, then calls the channel's
   * listeners as `send` would and answers the `returnValue` one of them set. A call no listener answers throws
   * `invalid-usage`.
   */
  sendSync (channel: string, ...args: unknown[]): unknown
  /** As `send`, with one message and the page `MessagePort`s it moves; main reads them off `event.ports`. */
  postMessage (channel: string, message: unknown, transfer?: readonly unknown[]): void
  /** Does nothing: only the host of a `<webview>` guest hears it, and no page here is one. */
  sendToHost (channel: string, ...args: unknown[]): void
}

/** One `webContents`'s end of the bus. */
export interface IpcSide {
  /** What the code of this side's realm gets as `ipcRenderer`. */
  readonly ipcRenderer: IpcRendererLike
  /** `webContents.ipc`: hears the messages of this side only, before `ipcMain` does. */
  readonly ipc: IpcMainLike
  /** `webContents.send`, and `event.reply`: reaches this side's `ipcRenderer` listeners and no main-side one. Queued before `open()`; after it, delivered in a later task. */
  send (channel: string, ...args: unknown[]): void
  /** `webContents.postMessage`: as `send`, with one message and the `MessagePortMain`s it moves, which the page reads off `event.ports` as its own ports. */
  postMessage (channel: string, message: unknown, transfer?: readonly unknown[]): void
  /**
   * Called once by the window model as its page reaches `dom-ready`, before it emits the event. The queued
   * messages are scheduled in the order sent, ahead of anything sent later; nothing is queued from here on.
   */
  open (): void
}

/**
 * The message bus between main and the pages. Messages never leave the tab: both sides are code of one page, or
 * of the page and a hidden frame of the same origin.
 *
 * - The two directions do not meet: what a renderer side sends reaches main-side listeners only, what main sends
 *   to a `webContents` reaches that page's `ipcRenderer` only.
 * - Messages of one side are delivered in the order sent, each in a task of its own (`RuntimeEnv.task`).
 * - In one realm the arguments and the answers are the same objects, not copies. A side that joined with a `realm`
 *   lives in another one: what it sends is copied with this realm's `structuredClone`, what it is sent or answered
 *   with that realm's, so each side gets objects of its own realm. A value that cannot be cloned throws at the sender.
 * - A listener that throws stops the listeners after it on that emitter; the error goes to `RuntimeEnv.report`
 *   and the delivery goes on with the next emitter and the next message.
 */
export interface IpcBus {
  /** `electron.ipcMain`: hears every side, after that side's own `ipc`. */
  readonly ipcMain: IpcMainLike
  /**
   * Gives a `webContents` its end of the bus. `sender` is kept, and read only when a message of this side is
   * delivered, so a `webContents` may join from its own constructor. `realm` is given for a window whose page is
   * not the tab's: it is asked each time a message crosses, and answers the frame's `globalThis` once the frame
   * exists. A window joins before its frame does, and nothing crosses until the frame's boot has run.
   */
  join (sender: WebContentsLike, realm?: () => RealmGlobal | undefined): IpcSide
}

// ---- The app core

/** What the other parts read of `electron.app`. */
export interface AppLike extends Emitter {
  /** Where the app's files are installed: the boot config's `appPath`, and the app's private folder in a page with no boot. `loadFile` resolves under it, and main's `process.resourcesPath` is the folder above it. */
  getAppPath (): string
  isReady (): boolean
  /** The same promise on every call; it resolves as `AppCore.ready()` is called. */
  whenReady (): Promise<void>
}

/**
 * `app`, and the three calls by which the rest of the runtime drives it.
 *
 * Before `ready`, `app` answers and never throws for being early: `isReady()` is `false`; a listener for any event
 * is kept; `getPath('userData')` answers; a member that reads the manifest (`getVersion`, `getName`, the schemes
 * the app is the default for) answers from what `load()` fetched; one that would ask the person
 * (`setAsDefaultProtocolClient`) answers `false`. Of the events, `will-finish-launching`, `ready`, `web-contents-created`,
 * `browser-window-created` and `open-url` fire. `window-all-closed`, `before-quit`, `will-quit` and `quit` never do: the tab closes without telling the page.
 */
export interface AppCore {
  readonly app: AppLike
  /**
   * Fetches what the synchronous members answer from; the same promise on every call. Whoever started the runtime
   * awaits it before any app code runs: the boot, between the runtime script and main; with no boot, the runtime.
   */
  load (): Promise<void>
  /**
   * Called once by whoever called `load()`: the boot, when main's bundle has been evaluated; the runtime itself
   * where there is no main. `isReady()` turns `true`, `whenReady()` is resolved, then `ready` is emitted, so its
   * listeners run before anything that awaited `whenReady()`. A listener's throw leaves this call with the app
   * ready all the same. A second call does nothing.
   */
  ready (): void
  /** Called by the window model at the end of every window's constructor: emits `browser-window-created` with an event and the window, so the listeners run before `new BrowserWindow()` returns. */
  windowCreated (window: BrowserWindowLike): void
}

// ---- The window model

/** `webContents.mainFrame`, which is also `event.senderFrame`. */
export interface SenderFrame {
  /** `getURL()` of its `webContents`, read at each access. */
  readonly url: string
  readonly routingId: number
  readonly processId: number
}

/**
 * The events of one load, in the order they fire. `loadURL` and `loadFile` return a promise at once and do the same
 * thing; for the window whose page is this document:
 *
 * 1. The address is kept: `getURL()` answers it from here on. One `RuntimeEnv.task` passes, so main can register
 *    listeners after the call.
 * 2. `did-start-loading`; then `PageHost.release()`.
 * 3. At `whenDomReady()`: `IpcSide.open()`, then `dom-ready`.
 * 4. At `whenPainted()`: `ready-to-show`, on the window.
 * 5. At `whenLoaded()`: `did-frame-finish-load`, `did-finish-load`, `did-stop-loading`; the promise resolves.
 */
export const LOAD_EVENTS = [
  { on: 'webContents', event: 'did-start-loading' }, { on: 'webContents', event: 'dom-ready' }, { on: 'window', event: 'ready-to-show' },
  { on: 'webContents', event: 'did-frame-finish-load' }, { on: 'webContents', event: 'did-finish-load' }, { on: 'webContents', event: 'did-stop-loading' }
] as const

/** A `webContents`, as much of it as the parts need of each other. */
export interface WebContentsLike extends Emitter {
  /** 1 for the tab's, counting up. */
  readonly id: number
  readonly mainFrame: SenderFrame
  /** Its `IpcSide.ipc`. */
  readonly ipc: IpcMainLike
  /**
   * The address its window was loaded with, as given (for `loadFile`, the `file://` address of the path under the
   * app path); `''` before the first load. Once the page is released, the page's live hash replaces the address's own.
   */
  getURL (): string
  /** Its `IpcSide.send`. */
  send (channel: string, ...args: unknown[]): void
  /** Keeps `handler`. No other part calls it: whether a window the page opens is put to it is the window model's own to say. */
  setWindowOpenHandler (handler: (details: { url: string, frameName: string, features: string, disposition: string }) => { action: 'allow' | 'deny' }): void
  loadURL (url: string, options?: unknown): Promise<void>
  loadFile (path: string, options?: unknown): Promise<void>
}

/** A `BrowserWindow`, as much of it as the parts need of each other. Its `loadURL` and `loadFile` are its `webContents`'s. `close` and `closed` never fire on the tab's. */
export interface BrowserWindowLike extends Emitter {
  /** 1 for the first window, counting up. */
  readonly id: number
  readonly webContents: WebContentsLike
  loadURL (url: string, options?: unknown): Promise<void>
  loadFile (path: string, options?: unknown): Promise<void>
}

/** What the boot of a hidden frame hands the tab's runtime: the frame's own `globalThis`, and its own page host, holding the frame's scripts. */
export interface FrameJoin { readonly global: RealmGlobal, readonly page: PageHost }

/** What the frame gets back. */
export interface FrameSeat {
  /** The hidden window this frame is the page of. */
  readonly window: BrowserWindowLike
  /** The frame's own `ipcRenderer`: its messages name `window.webContents` as their sender. */
  readonly ipcRenderer: IpcRendererLike
}

/**
 * The windows of the app. The first one constructed is the tab: it wraps `tab`, and its load releases
 * `RuntimeEnv.page`. Its options are ignored but `backgroundColor`, which goes to `PageHost.paint`.
 *
 * A later window needs a page of its own, one of `config.pages` after the first. With one page in the config its
 * constructor throws, naming the window's ordinal and its `title`. With several, the window is matched at
 * `loadURL` or `loadFile` to the page whose path the address ends with, and throws there, naming the address and
 * the listed pages, when none does. A page listed `hidden` loads in a hidden frame of the same origin.
 */
export interface WindowModel {
  /** `electron.BrowserWindow`. */
  readonly BrowserWindow: new (options?: object) => BrowserWindowLike
  /** The tab's own `webContents`. It exists from the start, whether or not main ever constructs a window. */
  readonly tab: WebContentsLike
  /** The tab's `ipcRenderer`: what `electron.ipcRenderer` is in the tab's realm. */
  readonly ipcRenderer: IpcRendererLike
  /** Every window constructed, in the order constructed. Empty until main constructs one; the first is the tab's. */
  all (): readonly BrowserWindowLike[]
  /**
   * Called for the boot of a hidden frame, from the frame's realm. Finds the window that made the frame, answers
   * its side of the bus the frame's realm from here on, and drives the frame's page host through `LOAD_EVENTS` as
   * it does the tab's. Throws for a frame no window is waiting for.
   */
  adopt (frame: FrameJoin): FrameSeat
}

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
   * The module of `specifier`, as Node's `require` answers it: a built-in by its bare or `node:` name, and
   * `electron`, `electron/main`, `electron/renderer`, `electron/common`, `electron/utility` and `@electron/remote`,
   * which are one object. Reading a name `electron` does not have answers a function that throws by that name when
   * called. A specifier the table lacks throws an error whose `code` is `MODULE_NOT_FOUND`. It is also the page's
   * global `require`, for a call whose argument the build could not read.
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
   * Called by the boot of a hidden frame on its parent's runtime (`parent.__orivonElectron.runtime`). Answers the
   * value that boot stores as the frame's own `__orivonElectron`: an env whose `global` and `page` are the frame's,
   * and a runtime that answers the same modules, with the `ipcRenderer` of `electron` being `FrameSeat.ipcRenderer`.
   */
  adopt (frame: FrameJoin): RuntimeGlobal
}
