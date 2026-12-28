// The messages of a page that is not the app's own. Every window is a frame of one tab, so `parent`, `top` and the frames of
// each are in such a page's reach (`isolated-page.ts`), and what it posts to one would be heard as a message of the app's:
// in Electron no window has such a way to another, and code there takes a `message` for its own page's. So the first
// listener of each realm of the app's stops them, before any code of the app runs there. Of all a page kept apart posts the
// tab hears one message, its agent's greeting, which goes to the page's own `greet` and to no listener.
//
// A sender is known by the window it posts from and the windows that one is in, never by what the message says of itself.
//
// The same holds for a document of another origin that one window frames: it can reach every window through the tab, so
// only its own window hears it. A sender in no window of the app's (a browser tab the app opened) is heard as before.
//
// The realms are the tab's (`runtime.ts`), each window's and each view's (`tab-page.ts`, `web-contents-view.ts`), and the
// frames those pages have themselves, which are watched for from the first page kept apart on. No code of ours is first in
// a file such a frame loads, so a listener its scripts add before the frame has loaded comes before ours, and hears the message.

import { inEveryFrame } from './page-frames.js'

type Greet = (event: MessageEvent) => void
type Realm = Pick<Window, 'addEventListener'> & { readonly document?: Document | undefined, readonly location?: { readonly origin?: string } | undefined }

/** The window of each frame kept apart, with the tab it is in. Kept once the frame has gone: what it posted may be on its way. */
const apart = new WeakMap<object, { readonly tab: object, readonly greet: Greet }>()
const stops = new WeakMap<object, (event: MessageEvent) => void>()
/** The realms of the app's windows and views, the tab's among them: not the frames their pages have. */
const windows = new WeakSet<object>()
/** The documents whose realm was guarded. */
const seen = new WeakSet<object>()
/** The realms whose own frames are not watched yet; `undefined` once they all are. */
let unwatched: Array<WeakRef<Realm>> | undefined = []

function fromApart ({ source, origin }: MessageEvent): boolean {
  for (let at = source as Window | null | undefined; ; at = at.parent) {
    // A window that has gone is in no other. A page kept apart, and all it frames, has no origin.
    if (at === null || at === undefined) return origin === 'null'
    if (apart.has(at)) return true
    if (at.parent === at) return false
  }
}

/** The window or view of the app's that `at` is, or is framed in; `undefined` where it is in none. */
function windowOf (at: Window | null | undefined): object | undefined {
  while (at !== null && at !== undefined) {
    if (windows.has(at)) return at
    if (at.parent === at) return undefined
    at = at.parent
  }
  return undefined
}

/** `true` for a message of another origin's document inside a window other than the one `realm` is in. */
function fromAnotherWindow ({ source, origin }: MessageEvent, realm: Realm): boolean {
  if (origin === realm.location?.origin && origin !== 'null') return false
  const from = windowOf(source as Window | null)
  return from !== undefined && from !== windowOf(realm as unknown as Window)
}

/** Puts the listener in `realm`, or puts it back where the page took it away with `document.open`: one that is there stays the one it is. */
function stop (realm: Realm): void {
  let listener = stops.get(realm)
  if (listener === undefined) {
    listener = (event) => {
      if (!fromApart(event)) {
        if (fromAnotherWindow(event, realm)) event.stopImmediatePropagation()
        return
      }
      event.stopImmediatePropagation()
      const sender = apart.get(event.source as object)
      if (event.type === 'message' && sender?.tab === realm) sender.greet(event)
    }
    stops.set(realm, listener)
  }
  // `messageerror` is a message the browser could not carry, with the same sender.
  for (const type of ['message', 'messageerror'] as const) realm.addEventListener(type, listener, true)
}

const watchFrames = (realm: Realm): void => { inEveryFrame(realm, (window: Realm) => { stop(window); return () => {} }) }

/** Has `realm`, one of the app's, hear nothing of a page kept apart. Called before any code of the app runs there. */
export function guardMessages (given: object): void {
  const realm = given as Realm
  if (realm.document === undefined || typeof realm.addEventListener !== 'function') return
  windows.add(realm)
  stop(realm)
  if (seen.has(realm.document)) return
  seen.add(realm.document)
  if (unwatched === undefined) watchFrames(realm)
  else unwatched.push(new WeakRef(realm))
}

/** Keeps what the page of `window`, a frame of `tab`, posts from every listener of the app's; `greet` hears what it posts to the tab. */
export function keepMessagesApart (tab: object, window: object, greet: Greet): void {
  apart.set(window, { tab, greet })
  guardMessages(tab)
  const before = unwatched ?? []
  unwatched = undefined
  for (const each of before) {
    const realm = each.deref()
    if (realm !== undefined) watchFrames(realm)
  }
}
