// The properties of a `webContents` that read and set what its methods do, and the ones a tab's page has no more than
// one answer to: no `<webview>` hosts it (a guest's names its host, `webview-guests.ts`), no developer tools are open over it, and no window of the app's opened it.

import { pageFocused } from './focus-order.js'
import type { WebFrameMain } from './web-frame-main.js'

type Contents = Record<string, any> & { readonly mainFrame: WebFrameMain }

/** A property that reads `get` and, where it has one, calls `set`, each on the `webContents` itself. */
const property = (get: string, set: string): PropertyDescriptor => ({
  configurable: true,
  enumerable: true,
  get (this: Contents) { return this[get]() },
  set (this: Contents, value: unknown) { this[set](value) }
})

const fixed = (value: null): PropertyDescriptor => ({ configurable: true, enumerable: true, get: () => value })

/** The frame the focus is in: the page's, or the deepest `iframe` of it that has it; `null` while the page has none. */
function focusedFrame (main: WebFrameMain, realm: object | undefined): WebFrameMain | null {
  let frame = main
  let document = (realm as { document?: Document } | undefined)?.document
  if (document === undefined || !pageFocused(document)) return null
  for (;;) {
    const active = document.activeElement as (Element & { contentDocument?: Document | null }) | null
    if (active === null || (active.tagName !== 'IFRAME' && active.tagName !== 'FRAME')) return frame
    const inner = frame.frames.find((child) => child.url === ((active as { contentWindow?: { location?: { href?: string } } }).contentWindow?.location?.href))
    if (inner === undefined || !active.contentDocument) return inner ?? frame
    frame = inner
    document = active.contentDocument
  }
}

export function addContentsProperties (prototype: object, realmOf: (contents: unknown) => object | undefined): void {
  if ('audioMuted' in prototype) return
  Object.defineProperties(prototype, {
    audioMuted: property('isAudioMuted', 'setAudioMuted'),
    backgroundThrottling: property('getBackgroundThrottling', 'setBackgroundThrottling'),
    caretBrowsingEnabled: property('isCaretBrowsingEnabled', 'setCaretBrowsingEnabled'),
    frameRate: property('getFrameRate', 'setFrameRate'),
    userAgent: property('getUserAgent', 'setUserAgent'),
    zoomFactor: property('getZoomFactor', 'setZoomFactor'),
    zoomLevel: property('getZoomLevel', 'setZoomLevel'),
    zoomMode: property('getZoomMode', 'setZoomMode'),
    devToolsWebContents: fixed(null),
    hostWebContents: fixed(null),
    opener: fixed(null),
    focusedFrame: { configurable: true, enumerable: true, get (this: Contents) { return focusedFrame(this.mainFrame, realmOf(this)) } }
  })
}
