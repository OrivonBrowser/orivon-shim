// Every way a page of the app asks the browser for a window, in the page and in its frames: `window.open`, a link (its
// own target, a `<base>`'s, a middle or modified click) and a form. Each is put to `decide`, which the window's own
// handler answers (`web-contents.ts`). A target that is the page's own (`_self`, a frame's name) asks for no window.

import { inEveryFrame } from './page-frames.js'
import { linkOf } from './top-targets.js'
import { keepBrowserOpen, OWN_TARGETS } from './window-open.js'

/** What the handler is asked about, without the page that asks. */
export interface OpenRequest {
  readonly url: string
  readonly frameName: string
  readonly features: string
  readonly disposition: string
}
/** `null` is denied, `undefined` is the browser's, and `view` is the `window` of one the app made. */
export type OpenDecision = { readonly view: object | null } | null | undefined

const POPUP_FEATURE = /(^|,)\s*(popup|width|height|left|top|innerwidth|innerheight|screenx|screeny)\s*(=|,|$)/i

type Open = (...args: unknown[]) => unknown

/** Whether `name` names a window of this page: the page's, or a frame's in it. */
function ownName (window: any, name: string, seen = new Set<unknown>()): boolean {
  if (window == null || seen.has(window)) return false
  seen.add(window)
  try {
    if (window.name === name) return true
    return Array.from<any>(window.document?.querySelectorAll?.('iframe, frame') ?? [])
      .some((frame) => frame.getAttribute('name') === name || ownName(frame.contentWindow, name, seen))
  } catch { return false }
}

export function askAboutWindows (page: any, decide: (request: OpenRequest) => OpenDecision): void {
  /** Whether `target` asks for a window the handler is to hear of. */
  const asks = (target: string): boolean => target !== '' && !OWN_TARGETS.has(target.toLowerCase()) && (target.toLowerCase() === '_blank' || !ownName(page, target))
  const frameName = (target: string): string => target.toLowerCase() === '_blank' ? '' : target
  const opened = new WeakSet<object>()

  inEveryFrame(page, (window, place) => {
    const document = window.document
    const base = (): string => document?.querySelector?.('base[target]')?.getAttribute('target') ?? ''
    const whole = (address: string): string => { try { return new URL(address, document?.baseURI ?? window.location?.href).href } catch { return address } }

    const own = window.open as Open | undefined
    if (typeof own === 'function' && !opened.has(window)) {
      opened.add(window)
      if (place.frames.length === 0) keepBrowserOpen(page, own)
      // A plain assignment: the page may replace it, as it may the browser's own.
      window.open = function (...args: unknown[]): unknown {
        const [url, target, features] = args
        const name = target === undefined || target === null ? '' : String(target)
        if (name !== '' && !asks(name)) return own.apply(window, args)
        const asked = features === undefined || features === null ? '' : String(features)
        const decided = decide({
          url: url === undefined || url === null || url === '' ? 'about:blank' : whole(String(url)),
          frameName: frameName(name).toLowerCase(),
          features: asked,
          disposition: POPUP_FEATURE.test(asked) ? 'new-window' : 'foreground-tab'
        })
        return decided === null ? null : decided === undefined ? own.apply(window, args) : decided.view
      }
    }

    const link = (event: any): void => {
      if (event.defaultPrevented) return
      const found = linkOf(event)
      if (found === null || found === undefined) return
      const target = found.getAttribute('target') ?? base()
      const modified = event.button === 1 || event.ctrlKey === true || event.metaKey === true || event.shiftKey === true
      if (!modified && !asks(target)) return
      // An SVG link's `href` is not a string.
      const url = typeof found.href === 'string' ? found.href : whole(found.getAttribute('href') ?? found.getAttribute('xlink:href') ?? '')
      const disposition = event.shiftKey === true ? 'new-window' : modified ? 'background-tab' : 'foreground-tab'
      if (decide({ url, frameName: asks(target) ? frameName(target) : '', features: '', disposition }) !== undefined) event.preventDefault()
    }
    const click = (event: any): void => { if (event.button === 0) link(event) }
    const auxclick = (event: any): void => { if (event.button === 1) link(event) }

    /** Whether the handler took the window `form` asks for, sent by `button`. */
    const sends = (form: any, button: any): boolean => {
      const said = (name: string, ofButton: string): string | null => button?.getAttribute?.(ofButton) ?? form?.getAttribute?.(name) ?? null
      const target = said('target', 'formtarget') ?? base()
      const method = (said('method', 'formmethod') ?? 'get').toLowerCase()
      if (method === 'dialog' || !asks(target)) return false
      let url = whole(said('action', 'formaction') ?? '')
      if (method === 'get') {
        try {
          const sent = new URL(url)
          sent.search = String(new window.URLSearchParams(new window.FormData(form, button ?? undefined)))
          url = sent.href
        } catch { /* the action alone */ }
      }
      return decide({ url, frameName: frameName(target), features: '', disposition: 'foreground-tab' }) !== undefined
    }
    const submit = (event: any): void => {
      if (!event.defaultPrevented && sends(event.target, event.submitter)) event.preventDefault()
    }
    // `form.submit()` fires no event.
    const forms = window.HTMLFormElement?.prototype
    const send = forms?.submit as ((this: unknown) => void) | undefined
    const wrapped = typeof send !== 'function' ? undefined : function (this: unknown): void { if (!sends(this, undefined)) send.call(this) }
    if (wrapped !== undefined) forms.submit = wrapped

    // On the window, in the bubble phase: after every listener of the page, so what the page handled itself is not asked about.
    window.addEventListener?.('click', click)
    window.addEventListener?.('auxclick', auxclick)
    window.addEventListener?.('submit', submit)
    return () => {
      window.removeEventListener?.('click', click)
      window.removeEventListener?.('auxclick', auxclick)
      window.removeEventListener?.('submit', submit)
      if (wrapped !== undefined && forms.submit === wrapped) forms.submit = send
    }
  })
}
