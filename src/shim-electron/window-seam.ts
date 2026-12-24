// The window seam: the windows of an app, their `webContents`, the events of a load, and how a hidden frame joins.
// Types and one constant; `browser-window.ts` is the part, and `seams.ts` re-exports every name.

import type { IpcMainLike, IpcRendererLike } from './ipc-seam.js'
import type { Emitter, PageHost, RealmGlobal } from './seams.js'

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

/** A `BrowserWindow`, as much of it as the parts need of each other. Its `loadURL` and `loadFile` are its `webContents`'s. The tab's closes too, and the tab stays. */
export interface BrowserWindowLike extends Emitter {
  /** 1 for the first window, counting up. */
  readonly id: number
  readonly webContents: WebContentsLike
  loadURL (url: string, options?: unknown): Promise<void>
  loadFile (path: string, options?: unknown): Promise<void>
}

/** What a hidden frame's runtime hands the tab's as it is seated: the frame's own `globalThis`, and its own page host, holding the frame's scripts. */
export interface FrameJoin {
  readonly global: RealmGlobal
  readonly page: PageHost
  /** A window of the system's own `close`, from before the app's replaced it (`window-system.ts`). */
  readonly close?: () => void
}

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
 * A later window is matched at `loadURL` or `loadFile` to the page of `config.pages` whose path the address ends
 * with, the first window's own page among them, which then runs a second copy over the one main; it throws there,
 * naming the address and the listed pages, when none matches. The page loads in a frame of the same origin, at the
 * window's size, painted while the window is shown.
 */
export interface WindowModel {
  /** `electron.BrowserWindow`. */
  readonly BrowserWindow: new (options?: object) => BrowserWindowLike
  /** `electron.BaseWindow`: a window with no page of its own. */
  readonly BaseWindow?: new (options?: object) => object
  /** The tab's own `webContents`. It exists from the start, whether or not main ever constructs a window. */
  readonly tab: WebContentsLike
  /** The tab's `ipcRenderer`: what `electron.ipcRenderer` is in the tab's realm. */
  readonly ipcRenderer: IpcRendererLike
  /** Every window constructed, in the order constructed. Empty until main constructs one; the first is the tab's. */
  all (): readonly BrowserWindowLike[]
  /**
   * Called as a hidden frame's runtime is composed, from the frame's realm. Finds the window that made the frame (by the
   * element the frame says it is in, else by the listed path its address ends with), answers its side of the bus
   * the frame's realm from here on, and drives the frame's page host through `LOAD_EVENTS` as it does the tab's.
   * Throws for a frame no window is waiting for.
   */
  adopt (frame: FrameJoin): FrameSeat
  /** `true` for a window of the system opened for a window of the app's, which has yet to join or may join again. */
  expects?: (global: RealmGlobal) => boolean
}
