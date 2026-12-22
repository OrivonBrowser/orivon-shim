// The browser's own `<webview>`, as Electron defines it in the tab's document: its methods throw until its first
// `dom-ready`, and its events are the test's to say.

import type { HeldPage } from './held-page.js'

export interface GuestElement extends HTMLElement {
  /** The calls it was given that a test reads. */
  readonly asked: string[]
  /** Its `dom-ready`: its methods answer from here on. */
  ready: () => void
  says: (name: string, details?: object) => void
}

/** Has the document of `tab` make such elements; each is added to `made`. */
export function guestElement (tab: HeldPage, made: GuestElement[] = []): void {
  const { document, view } = tab
  const createElement = document.createElement.bind(document) as (name: string) => HTMLElement
  document.createElement = ((name: string) => {
    const element = createElement(name)
    if (name !== 'webview') return element
    dressGuest(element, view)
    made.push(element as GuestElement)
    return element
  }) as typeof document.createElement
}

/** Gives `element` the methods of the browser's own. */
export function dressGuest (element: HTMLElement, view: HeldPage['view']): GuestElement {
  let ready = false
  const asked: string[] = []
  const method = <T>(answer: (...args: string[]) => T) => (...args: string[]): T => {
    if (!ready) throw new Error('The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.')
    return answer(...args)
  }
  const says = (name: string, details: object = {}): void => { element.dispatchEvent(Object.assign(new view.Event(name), details)) }
  return Object.assign(element, {
    asked,
    says,
    ready: () => { ready = true; says('dom-ready') },
    loadURL: method(async (url) => { asked.push(`loadURL ${String(url)}`) }),
    getURL: method(() => element.getAttribute('src') ?? ''),
    getTitle: method(() => 'theirs'),
    canGoBack: method(() => { asked.push('canGoBack'); return true }),
    goBack: method(() => { asked.push('goBack') }),
    executeJavaScript: method(async (code) => `ran ${String(code)}`),
    insertCSS: method(async () => 'key'),
    reload: method(() => { asked.push('reload') })
  })
}
