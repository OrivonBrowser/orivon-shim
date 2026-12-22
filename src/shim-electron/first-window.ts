// What the tab shows once the first window, which is the tab, has closed. A tab cannot close, and main runs in its
// document, so the document stays: its page goes out of view and takes no more input, leaving a blank of the page's
// own background for the later windows to stand on (`window-stack.ts`).

import { CHROME_MARK } from './window-frame.js'
import { FRAME_MARK } from './hidden-frame.js'
import { isLayer } from './page-layer.js'
import { addStyle } from './insert-css.js'
import type { RealmGlobal } from './seams.js'

interface Events {
  addEventListener?: (type: string, listener: (event: Event) => void, capture?: boolean) => void
}

interface Page {
  readonly document?: Document | undefined
  readonly getComputedStyle?: (element: Element) => { readonly backgroundColor: string }
}

/** The colour behind `page`'s document: its root's background, else its body's, which a browser paints over the whole canvas. */
function canvasColor (page: Page): string | undefined {
  const document = page.document
  for (const element of [document?.documentElement, document?.body]) {
    if (element == null || page.getComputedStyle === undefined) continue
    const color = page.getComputedStyle(element).backgroundColor
    if (color !== '' && color !== 'transparent' && !/^rgba\([^)]*,\s*0\)$/.test(color)) return color
  }
  return undefined
}

/** Whether `node` is the tab's own document, rather than something of a window that is still open. */
function onBlank (tab: RealmGlobal, event: Event): boolean {
  const own = event.composedPath().some((node) => isLayer(node) || (node as Partial<Element>).hasAttribute?.(CHROME_MARK) === true || (node as Partial<Element>).hasAttribute?.(FRAME_MARK) === true)
  const target = event.target as unknown
  return !own && (target === tab.document?.body || target === tab.document?.documentElement)
}

/**
 * Takes the first window's page out of view and out of reach. `page` is the realm of the document that page is in: the
 * tab's own, or its frame's, which goes with the window.
 */
export function blankFirstPage (tab: RealmGlobal, page: RealmGlobal | undefined, title: string): void {
  const document = tab.document
  if (document?.body == null) return
  const color = canvasColor((page ?? tab) as unknown as Page)
  if (document.fullscreenElement != null) void document.exitFullscreen?.()?.catch?.(() => {})
  // A modal of the page's would leave every frame of the tab inert.
  for (const dialog of Array.from(document.body.querySelectorAll?.('dialog[open]') ?? [])) (dialog as HTMLDialogElement).close()
  for (const media of Array.from(document.body.querySelectorAll?.('audio, video') ?? [])) (media as HTMLMediaElement).pause()
  const background = color === undefined ? '' : ` html { background: ${color} !important }`
  addStyle(tab, `html > body { display: none !important }${background}`)
  document.body.toggleAttribute?.('inert', true)
  ;(document.activeElement as HTMLElement | null)?.blur?.()
  document.title = title
  const view = tab as unknown as Events
  // The page's scripts go on running: what is typed or pressed on the blank reaches none of its listeners on the
  // document. A press there leaves the keyboard with the window that has it.
  for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel']) {
    view.addEventListener?.(type, (event) => {
      if (!onBlank(tab, event)) return
      if (type === 'mousedown') event.preventDefault()
      event.stopPropagation()
    }, true)
  }
}
