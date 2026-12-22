// What a page that covers the tab gives the tab's own document: its title, its icon, its hash and the keyboard.

import type { RealmGlobal } from './seams.js'

const ICON_MARK = 'data-orivon-electron-icon'

interface Page {
  readonly document?: Document
  readonly location?: Location
  readonly MutationObserver?: typeof MutationObserver
  readonly focus?: () => void
  readonly addEventListener?: (type: string, listener: () => void) => void
}

/** Follows the page of the frame `element` until it goes; answers what stops it. */
export function mirrorPage (tab: RealmGlobal, element: HTMLElement, global: RealmGlobal): () => void {
  const page = global as unknown as Page
  const own = tab as unknown as Page & { readonly history?: History }
  const show = (): void => {
    const document = own.document
    const shown = page.document
    if (document === undefined || shown === undefined) return
    if (shown.title !== '' && document.title !== shown.title) document.title = shown.title
    const icon = shown.querySelector?.<HTMLLinkElement>('link[rel~="icon" i]')?.href
    if (icon === undefined || document.head === null) return
    let link = document.querySelector<HTMLLinkElement>(`link[${ICON_MARK}]`)
    if (link === null) {
      link = document.createElement('link')
      link.rel = 'icon'
      link.setAttribute(ICON_MARK, '')
      document.head.appendChild(link)
    }
    if (link.href !== icon) link.href = icon
  }
  const hash = (): void => {
    const at = own.location
    const shown = page.location?.hash
    if (at === undefined || shown === undefined || shown === at.hash) return
    own.history?.replaceState(own.history.state, '', at.pathname + at.search + shown)
  }
  const focus = (): void => {
    const active = own.document?.activeElement
    // Only where nothing of the tab's holds the keyboard: a view or a layer over the page keeps it.
    if (active === null || active === undefined || active === own.document?.body || active === element) {
      element.focus?.()
      page.focus?.()
    }
  }
  const settle = (): void => { show(); hash(); focus() }
  const Observer = page.MutationObserver
  const head = page.document?.head
  const observer = Observer === undefined || head == null ? undefined : new Observer(show)
  observer?.observe(head as Node, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['href', 'rel'] })
  page.addEventListener?.('hashchange', hash)
  page.addEventListener?.('popstate', hash)
  page.addEventListener?.('load', settle)
  // A page with no document here says so itself (`isolated-page.ts`).
  page.addEventListener?.('orivon-title', show)
  own.addEventListener?.('focus', focus)
  settle()
  return () => {
    observer?.disconnect()
    ;(tab as unknown as Partial<Window>).removeEventListener?.('focus', focus)
  }
}
