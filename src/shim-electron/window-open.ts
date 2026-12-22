// The windows a page opens itself: `window.open` of a page the app lists, or a click on a link to one with a `_blank`
// target. In Electron each is a `BrowserWindow`, so one is painted here too; a browser's own answer is a tab, where the
// app's main would start a second time. Any other address is left to the browser (`web-contents.ts`).

import type { Emitter, RealmGlobal } from './seams.js'

/** The options of a window whose features name neither size. */
const SIZE = { width: 800, height: 600 } as const

const NUMBERS = new Set(['x', 'y', 'left', 'top', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'opacity'])
const YES = new Set(['', 'true', 'yes', '1'])
const NO = new Set(['false', 'no', '0'])
/** What a browser reads of a features string and a `BrowserWindow` has no option for. */
const BROWSERS_OWN = new Set(['popup', 'noopener', 'noreferrer', 'innerwidth', 'innerheight', 'screenx', 'screeny', 'menubar', 'toolbar', 'location', 'status', 'scrollbars', 'attributionsrc'])

/** The `BrowserWindow` options a features string names, as Electron reads one: `left=10,frame=no` is `{ x: 10, frame: false }`. */
export function readFeatures (features: string): Record<string, unknown> {
  const options: Record<string, unknown> = {}
  for (const part of features.split(',')) {
    const [name = '', value = ''] = part.split('=').map((each) => each.trim())
    if (name === '' || BROWSERS_OWN.has(name.toLowerCase())) continue
    const text = value.toLowerCase()
    if (NUMBERS.has(name)) {
      const number = Number.parseInt(value, 10)
      if (Number.isFinite(number)) options[name] = number
    } else if (YES.has(text)) options[name] = true
    else if (NO.has(text)) options[name] = false
    else options[name] = value
  }
  const { left, top, ...rest } = options
  return { ...rest, ...(left === undefined ? {} : { x: left }), ...(top === undefined ? {} : { y: top }) }
}

const asks = (features: string, name: string): boolean => features.split(',').some((part) => new RegExp(`^\\s*${name}\\s*(=\\s*(yes|true|1)\\s*)?$`, 'i').test(part))

export interface PageOpen {
  readonly url: string
  readonly frameName: string
  readonly features: string
  readonly disposition: string
  readonly referrer: object
  /** What `setWindowOpenHandler`'s answer said of the window. */
  readonly answer?: { readonly overrideBrowserWindowOptions?: unknown, readonly outlivesOpener?: unknown } | undefined
}

/** A window as this file makes and closes one. */
export interface OpenedWindow extends Emitter {
  isDestroyed (): boolean
  destroy (): void
  focus (): void
  loadURL (url: string): Promise<void>
}

export interface PageOpenDeps {
  /** The address to load for `url`, which `page` of `opener` asks for, or `undefined` where it is no page of the app's. */
  readonly pageOf: (url: string, opener: Emitter, page: RealmGlobal) => string | undefined
  readonly create: (options: object) => OpenedWindow
  /** The options `opener`'s own window was made with, and that window. */
  readonly ownerOf: (opener: object) => { readonly window: Emitter, readonly webPreferences: object } | undefined
  /** The page's `window` as the page that opened it holds it. */
  readonly viewOf: (window: OpenedWindow) => object | undefined
  readonly report: (error: unknown) => void
}

type Open = (...args: unknown[]) => unknown

/** The browser's own `open` of each realm whose `open` is watched. */
const natives = new WeakMap<object, Open>()

export function keepBrowserOpen (page: object, open: Open): void { natives.set(page, open) }

/** `window.open` of the browser itself, from the tab: a page only shown there is not the app's, and what it asks for is put to no other page's handler. */
export function browserOpen (tab: object, args: readonly unknown[]): unknown {
  return (natives.get(tab) ?? (tab as { open?: Open }).open)?.apply(tab, args as unknown[])
}

/** The targets with which a page names itself or a page around it, and asks for no window. */
export const OWN_TARGETS: ReadonlySet<string> = new Set(['_self', '_top', '_parent'])

/** What a page that is not the app's own may have the browser open. */
const OUTSIDE = new Set(['http:', 'https:', 'mailto:'])

/**
 * `window.open` of a page that is not the app's own, from the tab: a tab of the browser's, with no way back to this one.
 * The tab makes the call, so the page chooses only the address, and only one of the web: a `blob:` would be read with the
 * app's origin, a `javascript:` run in the app's page, and a target of the page's own would be the app's tab.
 */
export function openOutside (tab: object, address: unknown): null {
  let url: URL
  try { url = new URL(String(address)) } catch { return null }
  if (OUTSIDE.has(url.protocol)) browserOpen(tab, [url.href, '_blank', 'noopener'])
  return null
}

export interface PageOpens {
  /** Opens a window for a page of `opener`, a `webContents`, and answers its `window`; `undefined` leaves the address to the browser. */
  open: (opener: Emitter, page: RealmGlobal, asked: PageOpen) => { readonly view: object | null } | undefined
  /** The page that opened the window `window`, as its `window.opener`. */
  openerOf: (window: object) => RealmGlobal | undefined
}

export function createPageOpens (deps: PageOpenDeps): PageOpens {
  const named = new Map<string, OpenedWindow>()
  const openers = new WeakMap<object, RealmGlobal>()

  return {
    openerOf: (window) => openers.get(window),
    open (opener, page, asked) {
      // Another site's page, or one with an origin of its own, stands here with no document: only the app's own pages open its windows.
      if (page.document?.documentElement == null) return undefined
      const address = deps.pageOf(asked.url, opener, page)
      if (address === undefined) return undefined
      const alone = asks(asked.features, 'noopener') || asks(asked.features, 'noreferrer')
      const answer = (window: OpenedWindow): { view: object | null } => ({ view: alone ? null : deps.viewOf(window) ?? null })

      const before = asked.frameName === '' ? undefined : named.get(asked.frameName)
      if (before !== undefined && !before.isDestroyed()) {
        void before.loadURL(address).catch(() => {})
        before.focus()
        return answer(before)
      }

      const owner = deps.ownerOf(opener)
      const given = (asked.answer?.overrideBrowserWindowOptions ?? {}) as { webPreferences?: object }
      const options = {
        show: true,
        ...SIZE,
        ...readFeatures(asked.features),
        ...given,
        webPreferences: { ...owner?.webPreferences, ...given.webPreferences }
      }
      const made = deps.create(options)
      if (asked.frameName !== '') named.set(asked.frameName, made)
      if (!alone) openers.set(made, page)
      // As in Electron, a window goes with the one whose page opened it.
      if (asked.answer?.outlivesOpener !== true) owner?.window.once('closed', () => { if (!made.isDestroyed()) made.destroy() })
      const { url, frameName, disposition, referrer } = asked
      // A load that fails says so on its `webContents`.
      void made.loadURL(address).catch(() => {})
      try { opener.emit('did-create-window', made, { url, frameName, options, disposition, referrer }) } catch (error) { deps.report(error) }
      return answer(made)
    }
  }
}
