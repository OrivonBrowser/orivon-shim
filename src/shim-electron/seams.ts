// How the files of this folder reach each other: types and a few constants, nothing that runs.
//
// The Electron runtime is a few parts, one file each: the page host (`page-hold.ts`), the IPC bus (`ipc.ts`), the
// app core (`app.ts`), the window model (`browser-window.ts`). No part imports another part's file. A part imports
// this file, the leaves every part shares (`emitter.ts`, `errors.ts`, `unimplemented.ts`, `boot-contract.ts`) and
// `src/contracts/`; what it needs from a neighbour reaches it through the one argument its factory takes, typed
// here. Two files import the parts and wire them: `boot.ts`, the script a built page starts with, and the runtime
// behind `index.ts`, the `electron` module. So each part is tested against fakes of its neighbours, and a fake that
// does what the comments of these declarations say behaves as the real part does.
//
// Order at run time, in a page whose build placed the boot:
//   hold -> gate -> the held links put back -> identity -> the runtime script -> install files -> `AppCore.load()`
//   -> main -> `AppCore.ready()` -> the first window's `loadURL` -> one task -> preload -> the held scripts and the
//   replayed events.
// In a page with no boot the `electron` module composes the same parts over a page host that holds nothing. In the
// page of a hidden window the boot puts its held links back and loads the runtime script, which composes a runtime of
// the frame's own and seats it through the tab's (`RuntimeApi.adopt`); then the identity, and nothing of the app.
//
// The declarations are in four files, by what they describe: this one (the emitter, the realm, the page host, the
// app core), `runtime-seam.ts` (what a part is given, what the parts add up to, and the two globals), `ipc-seam.ts`
// (the bus between main and the pages) and `window-seam.ts` (the windows and their `webContents`). This file
// re-exports the other three, so a part imports every name from here.

import type { Orivon } from '../contracts/capability-api.js'
import type { BundleRef } from './boot-contract.js'
import type { BrowserWindowLike } from './window-seam.js'
import { BOOT_GLOBAL, RUNTIME_GLOBAL, type BootFunction, type RuntimeGlobal } from './runtime-seam.js'

export type { BootConfig } from './boot-contract.js'
export * from './runtime-seam.js'
export * from './ipc-seam.js'
export * from './window-seam.js'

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

// ---- The page host: what holds the page and lets it go

/** The `type` a build gives every page script that runs code, so the page loads and runs none of them. */
export const HELD_SCRIPT_TYPE = 'orivon/held'
/** The attribute that keeps a held script's own kind: `module` or `classic`. */
export const HELD_KIND_ATTRIBUTE = 'data-orivon-type'
/** The `rel` a build gives the link that fetches a held script's file ahead of time, so the page fetches nothing while it waits. */
export const HELD_LINK_REL = 'orivon/held'
/** The attribute that keeps that link's own `rel`, `preload` or `modulepreload`, which the boot gives back once its gate has passed. */
export const HELD_LINK_REL_ATTRIBUTE = 'data-orivon-rel'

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
   * 2. Evaluates the scripts of `preloads`, then the preload (`config.preload`; skipped when `null`). It sees `document.readyState === 'loading'`.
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
  /**
   * The preload scripts of the page's session (`session.registerPreloadScript`), read as the page is let go: step 2
   * evaluates each, in order, before the window's own preload. Set before `release()`.
   */
  preloads?: (() => readonly BundleRef[]) | undefined
  /** `false`: `config.preload` is not this page's. Set before `release`. */
  windowPreload?: boolean | undefined
  /** `true`: the page's preloads are not sandboxed, so one read at run time may `require` Node's modules. Set before `release`. */
  nodeModules?: boolean | undefined
  /** `true`: the page's scripts have none of Node's globals and no `orivon`, which its preloads had. Set before `release`. */
  bare?: boolean | undefined
  /** `true`: the page's own scripts stay held and never run; its preloads do. Set before `release`. */
  noScripts?: boolean | undefined
  /** Ends the hold with nothing run: the first window's page is a frame over this document, which stays as it is. */
  discard?: (() => void) | undefined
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
 * `browser-window-created`, `open-url` and the events of quitting and of a second tab fire.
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
  /** `true` once `app.enableSandbox` was called: every page is then sandboxed, whatever its `webPreferences` say. */
  sandboxed (): boolean
  /** Called by the window model at the end of every window's constructor: emits `browser-window-created` with an event and the window, so the listeners run before `new BrowserWindow()` returns. */
  windowCreated (window: BrowserWindowLike): void
  /**
   * Called by the window model once a window is destroyed: the last one gives `window-all-closed`, and quits the app
   * where nothing listens for it.
   */
  windowClosed (window: BrowserWindowLike): void
}
