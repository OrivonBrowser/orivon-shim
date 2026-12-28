// The frame of a view's page, as an element of the tab's document.
//
// A `WebContentsView` shows a page of its own. Here that page runs in an `<iframe>` this file adds to the tab's
// document, as a later window's page does (`hidden-frame.ts`), and what the page is depends on the address of its
// first load:
//
// - A page the build lists hidden after the first, named by the path its address ends with, as a later window's is
//   (`loadFile('worker.html')`): the frame loads it from the site, its boot joins the app, and it has a runtime and
//   modules of its own.
// - `about:blank`: an empty document of the frame's own, which main scripts with `executeJavaScript`.
// - A `data:` address of HTML: the document it holds, in a frame with an origin of its own (`isolated-page.ts`), as in
//   Chromium, which main scripts as Electron's main scripts a view whatever its page. Its requests are sent as the
//   origin the page has in Electron sends them (`other-origins.ts`): that of `baseURLForDataURL` where the load gave
//   one, else an origin of its own (`null`). `baseURLForDataURL` is also the document's base address, so a relative
//   address in it resolves as in Electron.
// - Any other address is refused by name: a page of another site cannot be framed by the site, whose policy lets it
//   frame only its own pages, nor scripted from the tab if it were, both by the browser's rule.
//
// The frame is laid out at the view's bounds and drawn only while the view is shown in the tab's window
// (`web-contents-view.ts` says when): then it sits over the page at those bounds and takes the pointer; otherwise it
// is laid out and never painted, as a later window's frame is.

import { guardMessages } from './apart-messages.js'
import { refuse } from './errors.js'
import { openHiddenFrame } from './hidden-frame.js'
import type { IsolatedDocument } from './isolated-page.js'
import type { PageHost, RealmGlobal } from './seams.js'
import { matchPage, type PageWindow } from './window-load.js'
import { percentBytes, percentText } from './data-url.js'

/** The attribute a view's frame carries, its value the id of the view's `webContents`. */
export const VIEW_MARK = 'data-orivon-electron-view'
/** The attribute of the element that paints a view with no page. */
export const VIEW_PAINT_MARK = 'data-orivon-electron-view-paint'

/** How long a frame that draws no frames is waited for before its page counts as painted, as the page host waits. */
const NO_FRAME_MS = 100

/** What the first address of a view names. */
export type ViewPage =
  | { readonly kind: 'listed', readonly path: string }
  | { readonly kind: 'blank' }
  | { readonly kind: 'isolated', readonly page: IsolatedDocument }

/** The `loadURL` options a view reads. */
export interface ViewLoadOptions {
  readonly baseURLForDataURL?: unknown
}

const parsed = (address: string): URL | undefined => { try { return new URL(address) } catch { return undefined } }

/** The type and the text of a `data:` address, or `undefined` where it is none. */
export function readDataAddress (address: string): { readonly type: string, readonly text: string } | undefined {
  // A `#` begins the address's fragment, which is no part of the document.
  const match = /^data:([^,#]*),([^#]*)/is.exec(address)
  if (match === null) return undefined
  const [, head = '', body = ''] = match
  const parts = head.split(';').map((part) => part.trim())
  const base64 = parts.at(-1)?.toLowerCase() === 'base64'
  const type = (parts[0] ?? '').toLowerCase() || 'text/plain'
  let bytes: Uint8Array
  try {
    bytes = base64
      ? Uint8Array.from(atob(percentText(body).replace(/\s+/g, '')), (character) => character.charCodeAt(0))
      : percentBytes(body)
  } catch {
    return undefined
  }
  const charset = parts.find((part) => part.toLowerCase().startsWith('charset='))?.slice('charset='.length)
  let decoder: TextDecoder
  try { decoder = new TextDecoder(charset ?? 'utf-8') } catch { decoder = new TextDecoder('utf-8') }
  return { type, text: decoder.decode(bytes) }
}

/** The document a `data:` address of HTML holds, with the base and the origin `baseURLForDataURL` gives it; `undefined` for an address of anything else. */
export function readDataPage (address: string, options: ViewLoadOptions | undefined): IsolatedDocument | undefined {
  const data = readDataAddress(address)
  if (data === undefined || (data.type !== 'text/html' && data.type !== 'application/xhtml+xml')) return undefined
  const given = typeof options?.baseURLForDataURL === 'string' ? parsed(options.baseURLForDataURL) : undefined
  const web = given !== undefined && (given.protocol === 'http:' || given.protocol === 'https:')
  return { html: data.text, address, base: given === undefined || given.protocol === 'data:' ? undefined : given.href, origin: web ? given.origin : 'null' }
}

/**
 * What a view's first address names, or a refusal by name where a view cannot show it. `listed` are the pages the
 * build lists hidden after the first.
 */
export function readViewAddress (address: string, options: ViewLoadOptions | undefined, listed: ReadonlyArray<{ readonly path: string }>): ViewPage {
  const url = parsed(address)
  if (url?.href === 'about:blank') return { kind: 'blank' }
  if (url?.protocol === 'data:') {
    const page = readDataPage(address, options)
    if (page === undefined) {
      throw refuse('webContents.loadURL', 'desktop-shell',
        `a view cannot load '${address.slice(0, 80)}': a view shows a data: address of HTML and no other.`)
    }
    return { kind: 'isolated', page }
  }
  const page = matchPage(address, listed)
  if (page !== undefined) return { kind: 'listed', path: page.path }
  if (url?.protocol === 'http:' || url?.protocol === 'https:') {
    throw refuse('webContents.loadURL', 'desktop-shell',
      `a view cannot load '${address}': it is a page of another site, which the Web3site's policy does not let the tab frame, and which ` +
      'the tab could not script if it did. A view loads a page this app lists, about:blank or a data: address of HTML.')
  }
  throw refuse('webContents.loadURL', 'desktop-shell',
    `a view cannot load '${address}': that is none of the pages this app lists for its views and later windows ` +
    `(${listed.map((entry) => entry.path).join(', ') || 'none is listed'}), and neither about:blank nor a data: address of HTML.`)
}

/** Where a view's frame sits, and how it is drawn. */
export interface FramePlace {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  /** Drawn over the tab's page and taking the pointer; otherwise laid out and never painted. */
  readonly shown: boolean
  /** Stacking among the views shown: a higher one is drawn over a lower one. */
  readonly order: number
  readonly background: string | undefined
  readonly radius: number
  readonly blur?: number | undefined
  /** The z-index, where the view is in a painted window. */
  readonly z?: number
  readonly opacity?: number
  /** A modal window over the view's window takes its pointer and keys. */
  readonly inert?: boolean
  /** What lies outside the window, cut off: top, right, bottom and left. */
  readonly clip?: readonly [number, number, number, number] | undefined
}

/** How much of `box` lies outside `window`, on each side; `undefined` where none does. */
export function clipTo (box: { x: number, y: number, width: number, height: number }, window: { x: number, y: number, width: number, height: number }): [number, number, number, number] | undefined {
  const sides: [number, number, number, number] = [
    Math.max(0, window.y - box.y),
    Math.max(0, box.x + box.width - window.x - window.width),
    Math.max(0, box.y + box.height - window.y - window.height),
    Math.max(0, window.x - box.x)
  ]
  return sides.some((side) => side > 0) ? sides : undefined
}

const pixels = (value: number): string => `${String(Math.max(0, Math.round(value)))}px`

/** Puts `element` where `place` says, every declaration marked important so no rule of the page moves it. */
export function placeFrame (element: HTMLElement, place: FramePlace): void {
  const declarations: Record<string, string> = {
    all: 'initial',
    ...(element.nodeName === 'WEBVIEW' ? { display: 'flex' } : element.nodeName === 'DIV' ? { display: 'block' } : {}),
    position: 'fixed',
    left: `${String(Math.round(place.x))}px`,
    top: `${String(Math.round(place.y))}px`,
    width: pixels(place.width),
    height: pixels(place.height),
    border: '0',
    'border-radius': pixels(place.radius),
    'z-index': String(place.z ?? 2147483000 + place.order),
    visibility: place.shown ? 'visible' : 'hidden',
    'pointer-events': place.shown ? 'auto' : 'none'
  }
  if (place.blur !== undefined && place.blur > 0) declarations['backdrop-filter'] = `blur(${pixels(place.blur)})`
  if (place.opacity !== undefined && place.opacity !== 1) declarations.opacity = String(place.opacity)
  if (place.clip !== undefined) declarations['clip-path'] = `inset(${place.clip.map(pixels).join(' ')})`
  element.toggleAttribute?.('inert', place.inert === true)
  element.style.cssText = Object.entries(declarations).map(([name, value]) => `${name}: ${value} !important;`).join(' ')
  // The app's own text, which may be a page's: set as a property, so it is a colour or nothing and declares nothing else.
  if (place.background !== undefined) element.style.setProperty('background-color', place.background, 'important')
  if (place.shown) {
    element.removeAttribute('aria-hidden')
    element.removeAttribute('tabindex')
  } else {
    element.setAttribute('aria-hidden', 'true')
    element.setAttribute('tabindex', '-1')
  }
}

/** Adds the frame of view `id` to the tab's document: a listed page's, which loads it from the site, or an empty one. */
export function addViewFrame (tab: RealmGlobal, id: number, path?: string): HTMLIFrameElement {
  const document = tab.document
  if (document?.documentElement == null) {
    throw refuse('webContents.loadURL', 'desktop-shell', 'a view runs in a frame of the tab\'s document, and this realm has no document.')
  }
  const element = path === undefined ? document.createElement('iframe') : openHiddenFrame(tab, { id, path })
  for (const name of Array.from(element.attributes, (attribute) => attribute.name)) {
    if (name.startsWith('data-orivon-electron-')) element.removeAttribute(name)
  }
  element.setAttribute(VIEW_MARK, String(id))
  element.setAttribute('aria-hidden', 'true')
  element.setAttribute('tabindex', '-1')
  if (path === undefined) document.documentElement.appendChild(element)
  return element
}

/**
 * Writes `html` into the empty document of `frame`, with a `<base>` of `base` first in its head where there is one, so
 * a relative address resolves against it from the first element on. The document has the Web3site's origin, so only a
 * page of the app's own files is written so (`answer-source.ts`).
 */
export function writePage (frame: PageWindow, html: string, base: string | undefined): void {
  const document = frame.document
  if (document === undefined) return
  let text = html
  if (base !== undefined) {
    const tag = `<base href="${base.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
    const opening = /<head(\s[^>]*)?>/i.exec(text) ?? /<html(\s[^>]*)?>/i.exec(text) ?? /^\s*<!doctype[^>]*>/i.exec(text)
    const at = opening === null ? 0 : opening.index + opening[0].length
    text = text.slice(0, at) + tag + text.slice(at)
  }
  document.open()
  guardMessages(frame)
  document.write(text)
  document.close()
}

/**
 * The page host of a page no boot holds: `about:blank`, or an extension's. Nothing is held; each promise follows
 * the frame's document, which is there from the start: ready at once, painted two animation frames later (or after
 * 100 ms in a frame that draws none), loaded at its `load`.
 */
export function frameHost (frame: PageWindow, report: (error: unknown) => void): PageHost {
  const view = frame as PageWindow & Partial<Pick<Window, 'requestAnimationFrame' | 'setTimeout' | 'clearTimeout'>>
  let loaded: Promise<void> | undefined
  let painted: Promise<void> | undefined
  return {
    held: false,
    release: () => {},
    whenDomReady: async () => {},
    whenPainted: () => {
      painted ??= new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, NO_FRAME_MS)
        if (typeof view.requestAnimationFrame !== 'function') return
        view.requestAnimationFrame(() => { view.requestAnimationFrame?.(() => { clearTimeout(timer); resolve() }) })
      })
      return painted
    },
    whenLoaded: () => {
      loaded ??= new Promise<void>((resolve) => {
        if (frame.document?.readyState === 'complete') resolve()
        else frame.addEventListener?.('load', () => { resolve() })
      })
      return loaded
    },
    paint: () => {},
    showError: (error) => { report(error) }
  }
}
