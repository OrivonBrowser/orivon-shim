// A fake of a page's `window`, as much of it as the window model reads: an address the history can change, a
// document with a title, a focus and a root element, listeners, and spies for what the model asks the browser to do.
// No DOM is loaded: every member is a plain object, and a test changes the fields it needs.

import type { RealmGlobal } from '../../seams.js'

export interface FakeElement {
  tag: string
  textContent: string
  attached: boolean
  remove: () => void
}

export interface FakeWindow extends RealmGlobal {
  /** What the model asked `history` for, as `push <address>` and `replace <address>`. */
  readonly historyCalls: string[]
  /** Every `open` call that reached the browser: its arguments as given. */
  readonly opened: unknown[][]
  /** The code `eval` was given. */
  readonly evaluated: string[]
  /** The `style` elements in the head, in order. */
  readonly styles: FakeElement[]
  /** The events dispatched on the window, by type. */
  readonly dispatched: string[]
  /** What the root element's style holds. */
  readonly rootStyle: Record<string, string>
  counts: { reload: number, focus: number }
  /** What the document answers. */
  page: { title: string, focused: boolean, visibility: 'visible' | 'hidden', fullscreen: boolean }
  /** What `open` answers. */
  popup: unknown
  innerWidth: number
  innerHeight: number
  outerWidth: number
  outerHeight: number
  screenX: number
  screenY: number
  screen: { availWidth: number, availHeight: number }
  /** Moves the page to `address`, as a click on a link inside it would: no reload, no event. */
  go: (address: string) => void
  /** The entries of the site in the tab's history, in order, and the position of the current one: what the Navigation API lists. */
  readonly visited: string[]
  at: number
  /** Calls the listeners of `type` with `event`. */
  fire: (type: string, event: object) => void
}

export function fakeWindow (address = 'https://app.example/index.html'): FakeWindow {
  let url = new URL(address)
  const listeners = new Map<string, Array<(event: object) => void>>()
  const historyCalls: string[] = []
  const opened: unknown[][] = []
  const evaluated: string[] = []
  const styles: FakeElement[] = []
  const dispatched: string[] = []
  const rootStyle: Record<string, string> = {}
  const visited: string[] = [url.href]
  let at = 0
  const move = (kind: string, to: string): void => {
    url = new URL(to, url)
    historyCalls.push(`${kind} ${url.pathname}${url.search}${url.hash}`)
    if (kind === 'push') visited.splice(at + 1, visited.length, url.href)
    else visited[at] = url.href
    if (kind === 'push') at += 1
  }
  /** What a traversal does: the page is at the entry `to`, which the history keeps within its list. */
  const traverse = (to: number): void => {
    at = Math.max(0, Math.min(visited.length - 1, to))
    url = new URL(visited[at] ?? url.href)
  }

  const window: FakeWindow = {
    historyCalls,
    opened,
    evaluated,
    styles,
    dispatched,
    rootStyle,
    counts: { reload: 0, focus: 0 },
    page: { title: 'Fake page', focused: true, visibility: 'visible', fullscreen: false },
    popup: { closed: false },
    innerWidth: 800,
    innerHeight: 600,
    outerWidth: 820,
    outerHeight: 700,
    screenX: 40,
    screenY: 30,
    screen: { availWidth: 1920, availHeight: 1080 },
    go: (to) => { url = new URL(to, url) },
    visited,
    get at () { return at },
    set at (value: number) { at = value },
    fire: (type, event) => { for (const listener of [...listeners.get(type) ?? []]) listener(event) },
    location: {
      get href () { return url.href },
      get pathname () { return url.pathname },
      get search () { return url.search },
      get hash () { return url.hash },
      reload: () => { window.counts.reload++ }
    } as unknown as Location,
    history: {
      state: { kept: true },
      pushState: (_state: unknown, _unused: string, to: string) => { move('push', to) },
      replaceState: (_state: unknown, _unused: string, to: string) => { move('replace', to) },
      back: () => { historyCalls.push('back'); traverse(at - 1) },
      forward: () => { historyCalls.push('forward'); traverse(at + 1) },
      go: (delta: number) => { historyCalls.push(`go ${String(delta)}`); traverse(at + delta) }
    } as unknown as History,
    navigation: {
      get canGoBack () { return at > 0 },
      get canGoForward () { return at < visited.length - 1 },
      get currentEntry () { return { index: at, url: visited[at] } },
      entries: () => visited.map((href, index) => ({ url: href, index }))
    },
    navigator: { userAgent: 'FakeBrowser/1.0' } as unknown as Navigator,
    document: {
      get title () { return window.page.title },
      set title (value: string) { window.page.title = value },
      get baseURI () { return url.href },
      get visibilityState () { return window.page.visibility },
      get fullscreenElement () { return window.page.fullscreen ? {} : null },
      hasFocus: () => window.page.focused,
      documentElement: { style: { setProperty: (name: string, value: string) => { rootStyle[name] = value } } },
      head: { appendChild: (element: FakeElement) => { element.attached = true; styles.push(element) } },
      createElement: (tag: string): FakeElement => {
        const element: FakeElement = {
          tag,
          textContent: '',
          attached: false,
          remove: () => { element.attached = false; styles.splice(styles.indexOf(element), 1) }
        }
        return element
      }
    } as unknown as Document,
    open: (...args: unknown[]) => { opened.push(args); return window.popup },
    focus: () => { window.counts.focus++ },
    // An indirect call, so the code runs in the global scope as a page's own `eval` reference would run it.
    eval: (code: string) => { evaluated.push(code); return (0, eval)(code) as unknown },
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.set(type, [...listeners.get(type) ?? [], listener]) },
    dispatchEvent: (event: { type: string }) => { dispatched.push(event.type); window.fire(event.type, event); return true },
    PopStateEvent: class { readonly type: string; readonly state: unknown; constructor (type: string, init: { state?: unknown } = {}) { this.type = type; this.state = init.state } }
  }
  return window
}
