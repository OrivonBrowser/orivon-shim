// Asking a page whether it may be unloaded, for `close()` and `app.quit()`: a browser runs `beforeunload` only when it
// unloads a page itself, and here the window goes without that. The page hears a `BeforeUnloadEvent` as it would, and
// refuses with `preventDefault()`, a `returnValue`, or a value its `onbeforeunload` returns.

import type { RealmGlobal } from './seams.js'

/** Marks the question this module asks, so the shim's own `beforeunload` listeners leave it alone. */
const ASKED = Symbol('orivon.electron.unloadAsked')

/** A window answers whether it may go, having heard its page and said `will-prevent-unload`. */
export const ASK_PAGE = Symbol('orivon.electron.askPage')

export const askedByShim = (event: unknown): boolean => (event as { [ASKED]?: boolean } | null)?.[ASKED] === true

interface Asked extends Event { initEvent: (type: string, bubbles: boolean, cancelable: boolean) => void }

function question (page: { document?: any, Event?: typeof Event }): Asked {
  let event: Asked
  try {
    // The one way to make an event a page's `onbeforeunload` can answer by returning a value.
    event = page.document.createEvent('BeforeUnloadEvent') as Asked
    event.initEvent('beforeunload', false, true)
  } catch {
    event = new (page.Event ?? Event)('beforeunload', { cancelable: true }) as Asked
  }
  // orivon:locked-global -- a mark on an event made here, never a page global
  Object.defineProperty(event, ASKED, { value: true })
  return event
}

/** `true` when the page of `realm` asked to stay. A page that cannot be asked (none, or another site's) does not. */
export function pageRefuses (realm: RealmGlobal | undefined): boolean {
  const page = realm as unknown as { document?: unknown, Event?: typeof Event, dispatchEvent?: (event: Event) => boolean } | undefined
  if (typeof page?.dispatchEvent !== 'function') return false
  const event = question(page)
  page.dispatchEvent(event)
  // A string on a `BeforeUnloadEvent`, a boolean on a plain one.
  const value: unknown = event.returnValue
  return event.defaultPrevented || (typeof value === 'string' && value !== '')
}
