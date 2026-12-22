// What a shown page (`shown-page.ts`) tells of where it goes, as `webContents` events: an app hears the address an
// OAuth window is redirected to. The `<webview>` element says them after the fact, so none can be prevented.
//
// While the load that opened the element runs, `window-load.ts` fires the load's own events, so only what it cannot
// see is passed on: the redirects and the title. From the element's first `did-stop-loading` on, all are.

export type ShownListener = (name: string, args: readonly unknown[]) => void

interface Told extends Event {
  readonly url?: string
  readonly isInPlace?: boolean
  readonly isMainFrame?: boolean
  readonly httpResponseCode?: number
  readonly httpStatusText?: string
  readonly title?: string
  readonly explicitSet?: boolean
  readonly errorCode?: number
  readonly errorDescription?: string
  readonly validatedURL?: string
}

const ALWAYS: readonly string[] = ['will-redirect', 'did-redirect-navigation', 'page-title-updated']

/** The arguments of each event after its details object, as Electron hands them. */
const ARGS: Readonly<Record<string, (told: Told) => readonly unknown[]>> = {
  'did-start-loading': () => [],
  'will-navigate': (told) => [told.url, false, true],
  'did-redirect-navigation': (told) => [told.url, told.isInPlace === true, told.isMainFrame !== false],
  'did-navigate': (told) => [told.url, told.httpResponseCode ?? 200, told.httpStatusText ?? 'OK'],
  'did-navigate-in-page': (told) => [told.url, told.isMainFrame !== false],
  'page-title-updated': (told) => [told.title, told.explicitSet === true],
  'dom-ready': () => [],
  'did-frame-finish-load': (told) => [told.isMainFrame !== false],
  'did-finish-load': () => [],
  'did-fail-load': (told) => [told.errorCode, told.errorDescription, told.validatedURL, told.isMainFrame !== false],
  'did-stop-loading': () => []
}

/** Passes the events of `element` to `listener`. */
export function hearShown (element: EventTarget, listener: ShownListener): void {
  let loading = true
  const say = (name: string, told: Told): void => {
    const args = name === 'will-redirect' ? ARGS['did-redirect-navigation']!(told) : ARGS[name]!(told)
    if (!loading || ALWAYS.includes(name)) listener(name, args)
    else if (name === 'did-navigate') listener('address', args)
  }
  for (const name of Object.keys(ARGS)) {
    element.addEventListener(name, (event) => {
      const told = event as Told
      if (name === 'did-redirect-navigation' && told.isMainFrame !== false) say('will-redirect', told)
      if (name === 'did-stop-loading' && loading) { loading = false; return }
      say(name, told)
    })
  }
}
