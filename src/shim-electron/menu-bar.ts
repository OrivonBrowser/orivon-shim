// The menu bar as the tab shows it: over the top of the page, which it never moves, as macOS shows its menu bar in full
// screen. It slides in when asked for, and out once nothing holds it: the pointer on it, the focus on a title, an open
// menu. `menu-host.ts` says when it may be asked for.

import { BAR_HEIGHT, barItems, type Bar } from './menu-draw.js'
import type { ElectronMenu } from './menu.js'

/** How long the bar shows itself as an app's menu is first set. */
export const PEEK_MS = 3000
/** How long the pointer rests at the top edge before the bar comes. */
export const EDGE_MS = 300
/** The top edge of the page: the pointer rows that ask for the bar. */
export const EDGE = 2
/** The slide, after which a bar that left is taken out of the page. */
const SLIDE_MS = 200

export interface MenuBarDeps {
  readonly setTimeout: (run: () => void, ms: number) => unknown
  readonly clearTimeout: (timer: unknown) => void
  /** Draws the bar of `menu`, out of sight; `held` is told when the pointer comes onto it and leaves. */
  draw: (menu: ElectronMenu, held: (over: boolean) => void) => Bar
  /** A menu is open, or a title has the focus. */
  busy: () => boolean
}

export interface MenuBar {
  /** The bar on screen, or `undefined`. */
  readonly drawn: Bar | undefined
  /** The menu of the bar on screen. */
  readonly menu: ElectronMenu | undefined
  /** Whether the pointer is on the bar. */
  readonly held: boolean
  /** Shows the bar of `menu`, or draws it anew where it shows another. */
  show: (menu: ElectronMenu) => Bar
  /** Shows it for a moment. */
  peek: (menu: ElectronMenu) => void
  hide: () => void
  /** Hides it unless something holds it. */
  rest: () => void
  /** The pointer is at height `y`; `edge` is the menu the top edge asks for, where it may ask. */
  pointer: (y: number, buttons: number, edge: ElectronMenu | undefined) => void
  /** The pointer left the tab. */
  gone: () => void
}

export function createMenuBar (deps: MenuBarDeps): MenuBar {
  let shown: { drawn: Bar, menu: ElectronMenu, labels: string } | undefined
  let leaving: Bar | undefined
  let over = false
  let byEdge = false
  let peeking: unknown
  let waiting: unknown

  const stopWaiting = (): void => {
    if (waiting !== undefined) deps.clearTimeout(waiting)
    waiting = undefined
  }

  const hide = (): void => {
    if (peeking !== undefined) deps.clearTimeout(peeking)
    peeking = undefined
    stopWaiting()
    over = false
    byEdge = false
    const was = shown
    if (was === undefined) return
    shown = undefined
    leaving?.close()
    leaving = was.drawn
    was.drawn.slide(false)
    deps.setTimeout(() => {
      was.drawn.close()
      if (leaving === was.drawn) leaving = undefined
    }, SLIDE_MS)
  }

  const rest = (): void => { if (!over && !deps.busy()) hide() }

  const show = (menu: ElectronMenu): Bar => {
    const labels = barItems(menu).map((item) => item.label).join('\n')
    // An app that rewrote its document took the bar with it.
    if (shown !== undefined && shown.menu === menu && shown.labels === labels && shown.drawn.connected()) return shown.drawn
    const redrawn = shown !== undefined
    shown?.drawn.close()
    leaving?.close()
    leaving = undefined
    const drawn = deps.draw(menu, (on) => {
      over = on
      if (!on) rest()
    })
    shown = { drawn, menu, labels }
    drawn.slide(true, redrawn)
    return drawn
  }

  return {
    get drawn () { return shown?.drawn },
    get menu () { return shown?.menu },
    get held () { return over },
    show,
    peek (menu) {
      show(menu)
      peeking = deps.setTimeout(() => { peeking = undefined; rest() }, PEEK_MS)
    },
    hide,
    rest,
    pointer (y, buttons, edge) {
      if (shown !== undefined) {
        // The pointer may have moved on before the bar was under it, and then never leaves it.
        if (byEdge && y >= BAR_HEIGHT) { over = false; rest() }
        return
      }
      if (edge === undefined || y >= EDGE || buttons !== 0) { stopWaiting(); return }
      waiting ??= deps.setTimeout(() => {
        waiting = undefined
        show(edge)
        byEdge = true
      }, EDGE_MS)
    },
    gone: stopWaiting
  }
}

export interface MenuFocus {
  /** Moves the focus to an element of a menu, keeping what had it. */
  take: (element: HTMLElement) => void
  /** Gives the focus back to what had it, unless something else has taken it since. */
  giveBack: () => void
}

/** `host` is the element of the page layer, which the document names as focused while a menu has the focus. */
export function createMenuFocus (document: () => Document | undefined): MenuFocus {
  let from: HTMLElement | null | undefined
  let host: Element | undefined
  /** The document of the menu that took the focus: the tab's, or that of a window of the system. */
  let taken: Document | undefined

  const focused = (): HTMLElement | null => {
    let at = (taken?.activeElement ?? null) as HTMLElement | null
    while (at?.shadowRoot?.activeElement != null) at = at.shadowRoot.activeElement as HTMLElement
    return at
  }

  return {
    take (element) {
      if (from === undefined) {
        taken = element.ownerDocument ?? document()
        from = focused()
      }
      host = (element.getRootNode() as ShadowRoot).host
      element.focus({ preventScroll: true })
    },
    giveBack () {
      const before = from
      from = undefined
      const page = taken
      if (before === undefined || page === undefined) return
      const now = page.activeElement
      if (now !== null && now !== page.body && now !== host) return
      if (before !== null && before !== page.body && before.isConnected) before.focus({ preventScroll: true })
      else (now as HTMLElement | null)?.blur?.()
    }
  }
}
