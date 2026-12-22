// `WebFrameMain`: a frame as main reaches it. The main frame is the page of a `webContents`; its frames are the
// `iframe` elements of that page, those the shim itself added left out. There is one object per frame, so
// `event.senderFrame === window.webContents.mainFrame`. A frame of another origin answers its element's address and
// name, and refuses to run code. Only the main frame has an `ipcRenderer`, so what main sends a child frame is heard
// by nobody, as in Electron where no preload runs in subframes.

import { EventEmitter } from './emitter.js'
import { refuse } from './errors.js'
import { elementFrameId, frameToken, ownFrames } from './frame-ids.js'
import { collectCallStack } from './js-call-stack.js'
import type { IpcMainLike, RealmGlobal } from './seams.js'

/** What a main frame asks of its `webContents`. */
export interface FrameOwner {
  readonly id: number
  readonly page: () => RealmGlobal | undefined
  readonly url: () => string
  readonly destroyed: () => boolean
  readonly send: (channel: string, ...args: unknown[]) => void
  readonly postMessage: (channel: string, message: unknown, transfer?: readonly unknown[]) => void
  readonly ipc: () => IpcMainLike
  readonly execute: (code: string) => Promise<unknown>
  readonly reload: () => void
  /** `copyVideoFrameAt` or `saveVideoFrameAs` of the `webContents`, at a point of `document` where one is given. */
  readonly videoFrame: (member: 'copyVideoFrameAt' | 'saveVideoFrameAs', x: number, y: number, document?: Document) => void
  /** A PDF of the page, or of `frame` of it (`contents-pictures.ts`). */
  readonly print: (options: unknown, frame?: () => RealmGlobal | undefined) => Promise<unknown>
}

export interface WebFrameMain {
  readonly url: string
  readonly origin: string
  readonly name: string
  readonly routingId: number
  readonly processId: number
  readonly osProcessId: number
  readonly frameTreeNodeId: number
  readonly frameToken: string
  readonly visibilityState: string
  readonly detached: boolean
  readonly parent: WebFrameMain | null
  readonly top: WebFrameMain
  readonly frames: WebFrameMain[]
  readonly framesInSubtree: WebFrameMain[]
  readonly ipc: IpcMainLike
  isDestroyed: () => boolean
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
  reload: () => boolean
  send: (channel: string, ...args: unknown[]) => void
  postMessage: (channel: string, message: unknown, transfer?: readonly unknown[]) => void
  copyVideoFrameAt: (x: number, y: number) => void
  saveVideoFrameAs: (x: number, y: number) => void
  printToPDF: (options?: unknown) => Promise<unknown>
  collectJavaScriptCallStack: () => Promise<string>
}

/** The elements of a page's frames that are the app's own, not the shim's hidden windows and views. */
export const OWN_FRAMES = 'iframe:not([data-orivon-electron-window]):not([data-orivon-electron-view]):not([data-orivon-electron-guest]):not([data-orivon-electron-print]), frame'

interface FrameElement {
  readonly contentWindow?: (RealmGlobal & { readonly name?: string }) | null
  readonly src?: string
  readonly name?: string
  readonly isConnected?: boolean
}

function originOf (url: string): string {
  if (url.startsWith('file:')) return 'file://'
  try { return new URL(url).origin } catch { return 'null' }
}

const elementsIn = (realm: RealmGlobal | undefined): FrameElement[] => Array.from((realm?.document?.querySelectorAll?.(OWN_FRAMES) ?? []) as ArrayLike<FrameElement>)

/** The frame's window where this page may read it. */
function realmOf (element: FrameElement): RealmGlobal | undefined {
  try {
    const window = element.contentWindow ?? undefined
    void window?.document
    return window
  } catch {
    return undefined
  }
}

export function createMainFrame (owner: FrameOwner): WebFrameMain {
  const children = new WeakMap<object, WebFrameMain>()
  ownFrames(owner)

  const childFrames = (of: WebFrameMain, realm: RealmGlobal | undefined): WebFrameMain[] => elementsIn(realm).map((element) => {
    let frame = children.get(element)
    if (frame === undefined) {
      frame = child(element, of)
      children.set(element, frame)
    }
    return frame
  })

  const subtree = (frame: WebFrameMain): WebFrameMain[] => [frame, ...frame.frames.flatMap(subtree)]

  const child = (element: FrameElement, parent: WebFrameMain): WebFrameMain => {
    const id = elementFrameId(owner, element)
    const ipc = Object.assign(new EventEmitter(), { handle: () => {}, handleOnce: () => {}, removeHandler: () => {} }) as unknown as IpcMainLike
    const realm = (): RealmGlobal | undefined => realmOf(element)
    const url = (): string => realm()?.location?.href ?? String(element.src ?? '')
    const gone = (): boolean => element.isConnected === false
    const frame: WebFrameMain = {
      get url () { return url() },
      get origin () { return originOf(url()) },
      get name () { return String((realm() as { name?: unknown } | undefined)?.name || element.name || '') },
      routingId: id,
      processId: owner.id,
      osProcessId: owner.id,
      frameTreeNodeId: id,
      frameToken: frameToken(id),
      get visibilityState () { return realm()?.document?.visibilityState ?? 'hidden' },
      get detached () { return gone() },
      parent,
      get top () { return parent.top },
      get frames () { return childFrames(frame, realm()) },
      get framesInSubtree () { return subtree(frame) },
      ipc,
      isDestroyed: gone,
      executeJavaScript: async (code) => {
        const run = (realm() as { eval?: (code: string) => unknown } | undefined)?.eval
        if (typeof run !== 'function') throw refuse('webFrameMain.executeJavaScript', 'desktop-shell', 'a frame of another origin cannot be reached from the page.')
        return await run.call(realm(), String(code))
      },
      reload: () => {
        const location = realm()?.location
        location?.reload()
        return location !== undefined
      },
      send: () => {},
      postMessage: () => {},
      // The point is in the frame's own viewport; a frame of another origin has no document to read.
      copyVideoFrameAt: (x, y) => { const document = realm()?.document; if (document !== undefined) owner.videoFrame('copyVideoFrameAt', x, y, document) },
      saveVideoFrameAs: (x, y) => { const document = realm()?.document; if (document !== undefined) owner.videoFrame('saveVideoFrameAs', x, y, document) },
      collectJavaScriptCallStack: async () => await collectCallStack(realm(), gone),
      printToPDF: async (options) => await owner.print(options, realm),
    }
    return frame
  }

  const main: WebFrameMain = {
    get url () { return owner.url() },
    get origin () { return originOf(owner.url() || (owner.page()?.location?.href ?? '')) },
    get name () { return String((owner.page() as { name?: unknown } | undefined)?.name ?? '') },
    routingId: owner.id,
    processId: owner.id,
    osProcessId: owner.id,
    frameTreeNodeId: owner.id,
    frameToken: frameToken(owner.id),
    get visibilityState () { return owner.page()?.document?.visibilityState ?? 'hidden' },
    detached: false,
    parent: null,
    get top () { return main },
    get frames () { return childFrames(main, owner.page()) },
    get framesInSubtree () { return subtree(main) },
    get ipc () { return owner.ipc() },
    isDestroyed: () => owner.destroyed(),
    executeJavaScript: async (code) => await owner.execute(String(code)),
    reload: () => { owner.reload(); return true },
    send: (channel, ...args) => { owner.send(channel, ...args) },
    postMessage: (channel, message, transfer) => { owner.postMessage(channel, message, transfer) },
    copyVideoFrameAt: (x, y) => { owner.videoFrame('copyVideoFrameAt', x, y) },
    saveVideoFrameAs: (x, y) => { owner.videoFrame('saveVideoFrameAs', x, y) },
    collectJavaScriptCallStack: async () => await collectCallStack(owner.page(), () => owner.destroyed()),
    printToPDF: async (options) => await owner.print(options),
  }
  return main
}

/** `webFrameMain`, the module, over the main frames there are. */
export function createWebFrameMain (mainFrames: () => readonly WebFrameMain[]): Record<string, unknown> {
  const find = (matches: (frame: WebFrameMain) => boolean): WebFrameMain | undefined => mainFrames().flatMap((frame) => frame.framesInSubtree).find(matches)
  return {
    fromId: (processId: number, routingId: number) => find((frame) => frame.processId === processId && frame.routingId === routingId),
    fromFrameToken: (processId: number, frameToken: string) => find((frame) => frame.processId === processId && frame.frameToken === frameToken) ?? null
  }
}
