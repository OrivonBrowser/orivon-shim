// The IPC seam: the bus between main and the pages, as the window model and the other parts reach it. Types only;
// `ipc.ts` is the part, and `seams.ts` re-exports every name.

import type { Emitter, RealmGlobal } from './seams.js'
import type { SenderFrame, WebContentsLike } from './window-seam.js'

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
  /** From a `<webview>`'s guest, `ipc-message` on the element that holds it; from any other page, nothing. */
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
  /**
   * What main sends reaches `to` in the place of `ipcRenderer`'s listeners, each message in its turn: the page is one that
   * only messages reach (`isolated-page.ts`), and has an `ipcRenderer` of its own. `undefined` gives them back.
   */
  relay (to: ((channel: string, args: readonly unknown[], ports: readonly unknown[]) => void) | undefined): void
  /** Delivers to main now what the page has sent and main has not heard: called before a load moves the address, which main's listeners read. */
  flush (): void
  /** The page's document is gone: `ipcRenderer` loses its listeners, and what is sent waits for the next `open()`. */
  reset (): void
}

/**
 * The message bus between main and the pages. Messages never leave the tab: both sides are code of one page, or
 * of the page and a hidden frame of the same origin.
 *
 * - The two directions do not meet: what a renderer side sends reaches main-side listeners only, what main sends
 *   to a `webContents` reaches that page's `ipcRenderer` only.
 * - Messages of one side are delivered in the order sent, each in a task of its own (`RuntimeEnv.task`).
 * - Every argument and answer is copied at the send, as Electron's IPC copies it, in one realm as across two: what a
 *   side sends is copied with this realm's `structuredClone`, what it is sent or answered with its page's realm's (the
 *   frame's, for a side that joined with a `realm`), so each side gets objects of its own realm. A value Electron
 *   cannot copy throws its error at the sender (`ipc-copy.ts`).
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
