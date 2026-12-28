// `_top` and `_parent` in a window painted in a frame of the tab. To the page its window is the top, but the browser would
// take them to the tab, past `will-navigate`, and replace the whole app with the address. So a link, a form and a
// `window.open` that name one are given the window's own frame as their target, for as long as the browser reads it.

import { inEveryFrame } from './page-frames.js'

const kept = new WeakSet<object>()
let named = 0

/** The link a click went to: a link may hold an element with a shadow tree, whose own elements are not under it, and be one of a drawing. */
export function linkOf (event: any): any {
  for (const each of event.composedPath?.() ?? [event.target]) {
    const link = each?.closest?.('a[href], area[href]')
    if (link !== null && link !== undefined) return link
    const drawn = each?.closest?.('a')
    if (drawn?.hasAttribute?.('xlink:href') === true) return drawn
  }
  return undefined
}

/** Keeps the `_top` and `_parent` of `page`, and of the frames it can reach, inside the window. Nothing for the tab's own page. */
export function keepTopTargets (page: any): void {
  if (page?.parent === undefined || page.parent === page) return
  // By document: a window keeps its `window` object from one page to the next, and loses the listeners.
  const document = page.document ?? page
  if (kept.has(document)) return
  kept.add(document)
  inEveryFrame(page, (window, place) => {
    const child = place.frames.length > 0
    /** What to write in the place of `target`, or `undefined` where the browser keeps it in the window as it is. */
    const instead = (target: string): string | undefined => {
      const word = target.toLowerCase()
      if (!child) return word === '_top' || word === '_parent' ? '_self' : undefined
      // A frame's `_parent` is in the window; only its `_top` is past it.
      if (word !== '_top') return undefined
      if (page.name === '' || page.name === undefined) page.name = `orivon-window-${String(++named)}`
      return page.name as string
    }
    const baseTarget = (): string => window.document?.querySelector?.('base[target]')?.getAttribute('target') ?? ''
    /** Gives `element` the attribute `name` until the browser has read it. */
    const lend = (element: any, name: string, value: string): void => {
      const before = element.getAttribute(name)
      element.setAttribute(name, value)
      window.setTimeout(() => { if (before === null) element.removeAttribute(name); else element.setAttribute(name, before) }, 0)
    }

    // On the window, in the bubble phase: after every listener of the page, so what the page handled itself stays as it is.
    const click = (event: any): void => {
      if (event.defaultPrevented || event.button !== 0) return
      const link = linkOf(event)
      if (link === undefined) return
      const target = instead(link.getAttribute('target') ?? baseTarget())
      if (target !== undefined) lend(link, 'target', target)
    }
    const submit = (event: any): void => {
      if (event.defaultPrevented) return
      const form = event.target
      const button = event.submitter
      const attribute = button?.getAttribute?.('formtarget') == null ? 'target' : 'formtarget'
      const element = attribute === 'target' ? form : button
      const target = instead(element?.getAttribute?.(attribute) ?? baseTarget())
      if (target !== undefined) lend(element, attribute, target)
    }
    window.addEventListener?.('click', click)
    window.addEventListener?.('submit', submit)

    const own = window.open as ((...args: unknown[]) => unknown) | undefined
    const open = typeof own !== 'function' ? undefined : function (url?: unknown, name?: unknown, ...rest: unknown[]): unknown {
      const target = typeof name === 'string' ? instead(name) : undefined
      return own.apply(window, target === undefined ? [url, name, ...rest].slice(0, arguments.length) : [url, target, ...rest])
    }
    // A plain assignment, as the window model's own: the page may replace it.
    if (open !== undefined) window.open = open

    return () => {
      window.removeEventListener?.('click', click)
      window.removeEventListener?.('submit', submit)
      if (window.open === open) window.open = own
    }
  })
}
