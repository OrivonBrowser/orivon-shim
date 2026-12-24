// The frame of a later window.
//
// A tab shows one page, and that page is the first window's. A window after the first loads a page the build lists,
// the first window's own or another, and that page runs in an `<iframe>` this file adds to the tab's document: of the app's own origin, laid
// out at the size the window was given. It is painted, and takes input, only while its window is (`window-stack.ts`).
// The frame's page begins with the boot, as every page a build lists does. That boot finds the tab's runtime through
// `parent` (`tabOf`) and loads the runtime script in the frame, which gives the frame a runtime of its own and
// seats it in the tab's window model (`boot.ts`, `runtime.ts`); the window's load then runs on the frame's page
// (`browser-window.ts`).

import { refuse } from './errors.js'
import { RUNTIME_GLOBAL, type RealmGlobal, type RuntimeApi } from './seams.js'

/** The attribute the frame of a window carries, its value the window's id: what tells it from a frame of the page's own. */
export const FRAME_MARK = 'data-orivon-electron-window'

/** The size of a window whose options give none, as Electron's is. */
export const FRAME_SIZE = { width: 800, height: 600 } as const

export interface HiddenFrame {
  /** The window's id. */
  readonly id: number
  /** The page's path as the build lists it, from the site's root. */
  readonly path: string
  /** `width` and `height` of the window's options, as given: a number above 0 is taken, anything else is `FRAME_SIZE`'s. */
  readonly width?: unknown
  readonly height?: unknown
}

export interface TabOf {
  readonly tab: RealmGlobal
  readonly runtime: RuntimeApi
  /** `true` for a window of the system (`window-system.ts`), which its `opener` reaches and not its `parent`. */
  readonly apart: boolean
}

/**
 * The tab's realm and its runtime, when `global` is a later window's page: a frame of a page whose boot has loaded one,
 * or a window that tab opened for a window of the app's. `undefined` for the tab itself, for any other window a page
 * opened, for a parent with no runtime, and for one of another origin.
 */
export function tabOf (global: RealmGlobal): TabOf | undefined {
  try {
    const above = global.parent
    const apart = above === undefined || above === global
    const tab = apart ? (global as { opener?: RealmGlobal | null }).opener : above
    if (tab === undefined || tab === null || tab === global) return undefined
    const runtime = tab[RUNTIME_GLOBAL]?.runtime
    if (runtime === undefined || runtime === null || (apart && runtime.expects?.(global) !== true)) return undefined
    return { tab, runtime, apart }
  } catch {
    // A parent of another origin: nothing of it can be read, so this page is no window of the app's.
    return undefined
  }
}

const pixels = (given: unknown, otherwise: number): string => {
  return `${String(typeof given === 'number' && Number.isFinite(given) && given > 0 ? Math.round(given) : otherwise)}px`
}

/**
 * Adds the frame of window `id` to the root element of `tab`'s document and answers its element: the page at `path`
 * begins to load in it. The frame is laid out, so its page has a size to read and elements that render, and it is
 * not visible. Every declaration is marked important and set through the element's own style, so neither a rule of
 * the page for `iframe` nor a policy against inline styles changes it.
 */
export function openHiddenFrame (tab: RealmGlobal, frame: HiddenFrame): HTMLIFrameElement {
  const document = tab.document
  if (document?.documentElement == null) {
    throw refuse('BrowserWindow.loadURL', 'desktop-shell',
      `window ${String(frame.id)} cannot load '${frame.path}': a later window runs in a hidden frame of the tab's document, and this realm has no document.`)
  }
  const declarations = {
    all: 'initial',
    position: 'fixed',
    left: '0',
    top: '0',
    width: pixels(frame.width, FRAME_SIZE.width),
    height: pixels(frame.height, FRAME_SIZE.height),
    border: '0',
    visibility: 'hidden',
    'pointer-events': 'none'
  }
  // A listed path is counted from the site's root, whichever folder the tab's own page is in.
  const address = new URL(frame.path, new URL('/', tab.location?.href ?? document.baseURI)).href
  const element = document.createElement('iframe')
  element.style.cssText = Object.entries(declarations).map(([name, value]) => `${name}: ${value} !important;`).join(' ')
  element.setAttribute(FRAME_MARK, String(frame.id))
  element.setAttribute('aria-hidden', 'true')
  element.setAttribute('tabindex', '-1')
  element.setAttribute('src', address)
  document.documentElement.appendChild(element)
  return element
}
