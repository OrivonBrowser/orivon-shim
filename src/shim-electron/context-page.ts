// A view's empty page at another site's https origin, where the person granted the site `web.contexts` for that origin.
//
// A frame has an origin of its own, so what a server binds to a document's origin (Google's BotGuard) is not given to
// it. `orivon.web.openContext(origin)` is an empty document that does stand at `origin`, so such a page is one: main
// scripts it with `executeJavaScript` and closes it with `webContents.close()` or a new load. It is never displayed, it
// has no preload and no `orivon`, its requests are the Web3site's own (`https.connect`), and neither the session's
// `webRequest` hooks nor its user agent reach them. A page of a session with a proxy is not made so, since a context
// would leave by another way than the app asked for (`web-contents-view.ts` says when).

import { refuse } from './errors.js'
import { openOutside } from './window-open.js'
import { watchProxy } from './proxy-shown.js'
import { sessionProxy } from './session.js'
import { APP_ADDRESS } from './window-load.js'
import type { IsolatedDocument } from './isolated-page.js'
import type { RealmGlobal } from './seams.js'
import type { ShownPage } from './shown-page.js'
import type { WebContext } from '../contracts/handles.js'
import type { Orivon } from '../contracts/capability-api.js'

/** What of the `<head>` of an empty document may be there: it is what the browser's own empty document has. */
const EMPTY_HEAD = new Set(['META', 'TITLE'])
/** The attributes an element of an empty document may have. */
const PLAIN: Readonly<Record<string, string>> = { HTML: 'lang', META: 'charset' }

/**
 * Whether `html` holds nothing a context would lose: no script, no element in `<body>` and no text, in `<head>` only
 * `<meta charset>` and an empty `<title>`, and no attribute but `charset` there and `lang` of `<html>`, which is lost.
 */
export function isEmptyDocument (tab: RealmGlobal, html: string): boolean {
  const Parser = (tab as unknown as { DOMParser?: typeof DOMParser }).DOMParser
  if (Parser === undefined) return false
  const parsed = new Parser().parseFromString(html, 'text/html')
  const plain = (element: Element): boolean => Array.from(element.attributes).every((attribute) => PLAIN[element.tagName] === attribute.name)
  if ([parsed.documentElement, parsed.head, parsed.body].some((element) => element === null || !plain(element))) return false
  for (const child of Array.from(parsed.head.children)) {
    if (!EMPTY_HEAD.has(child.tagName) || !plain(child)) return false
    if (child.tagName === 'TITLE' ? child.textContent !== '' : !child.hasAttribute('charset')) return false
  }
  return parsed.body.children.length === 0 && [parsed.documentElement, parsed.body].every((element) =>
    Array.from(element.childNodes).every((node) => node.nodeType !== 3 || (node.textContent ?? '').trim() === ''))
}

/** The origin a context would be opened at for `page`, or `undefined` where the page is not one a context can be. */
export function contextOrigin (tab: RealmGlobal, page: IsolatedDocument): string | undefined {
  if (page.base === undefined || !page.origin.startsWith('https:')) return undefined
  // A context's address is its origin's root, so another base would change what a relative address means.
  if (page.base !== `${page.origin}/` || page.origin === tab.location?.origin) return undefined
  return isEmptyDocument(tab, page.html) ? page.origin : undefined
}

/** Whether `orivon.json` lists `origin` under `web.contexts`. */
async function declared (orivon: Orivon, origin: string): Promise<boolean> {
  try {
    return (await orivon.app.manifest()).capabilities.web?.contexts?.includes(origin) === true
  } catch {
    return false
  }
}

const FRAME_INSTEAD = (origin: string, why: string): string =>
  `A view's page at ${origin} runs in a frame with an origin of its own, not at that origin: ${why}.`

/**
 * A context at `origin`, or `undefined` where the site lists no `web.contexts` grant for it, and, said once for each such
 * load, where the person did not grant it or as many contexts are open as may be. `options` is the size the document
 * reports. Any other failure to open (`revoked`) is thrown.
 */
export async function openGrantedContext (orivon: Orivon, origin: string, options?: { width: number, height: number }): Promise<WebContext | undefined> {
  if (typeof orivon.web?.openContext !== 'function' || !await declared(orivon, origin)) return undefined
  try {
    return await orivon.web.openContext(origin, options)
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code !== 'denied' && code !== 'limit') throw error
    console.warn(FRAME_INSTEAD(origin, code === 'denied' ? 'the web.contexts grant is not held' : 'no more contexts may be open at once'))
    return undefined
  }
}

/** What `executeJavaScript` rejects with where a context refused to run or to answer `code`. */
function asElectrons (error: unknown): unknown {
  const { code, message } = (error ?? {}) as { code?: unknown, message?: unknown }
  // `invalid` is what the script threw, or a value a context cannot hand back; either way the message says which.
  return code === 'invalid' && typeof message === 'string' ? new Error(message) : error
}

/** `context` as the page of a view. `closing` is told the promise of its close. */
export function contextPage (tab: RealmGlobal, context: WebContext, address: string, hooks: {
  readonly closing: (closed: Promise<unknown>) => void
  /** The context ended with no `close()` or load of the app's. */
  readonly ended: () => void
  readonly session: unknown
}): ShownPage {
  let letGo = false
  const ended = (): void => { if (!letGo) hooks.ended() }
  void context.closed.then(ended, ended)
  // A proxy the session takes later does not reach a context, which would go on direct.
  const unwatch = watchProxy(hooks.session, () => {
    if (sessionProxy(hooks.session) === undefined) return
    console.warn(`A context at ${context.origin} was closed: its view's session took a proxy, which a context does not use.`)
    hooks.closing(context.close().catch(() => {}))
  })
  /** A context runs one script at a time, and Electron any number. */
  let turn: Promise<unknown> = Promise.resolve()
  const run = async (code: string): Promise<unknown> => {
    const result = turn.then(async () => await context.evaluate(code))
    turn = result.catch(() => {})
    try { return await result } catch (error) { throw asElectrons(error) }
  }
  const at = (): URL => new URL(address)
  const global = {
    [APP_ADDRESS]: (href: string) => href,
    location: {
      get href () { return address },
      get pathname () { return at().pathname },
      get search () { return at().search },
      get hash () { return at().hash }
    },
    document: { title: '' },
    eval: run,
    open: (asked: unknown) => openOutside(tab, asked),
    focus: () => {},
    addEventListener: () => {},
    removeEventListener: () => {}
  } as unknown as RealmGlobal
  const done = Promise.resolve()
  return {
    // Never added to a document: a context is not drawn.
    element: tab.document?.createElement('div') as HTMLElement,
    global,
    host: {
      held: false,
      release: () => {},
      whenDomReady: async () => await done,
      whenPainted: async () => await done,
      whenLoaded: async () => await done,
      paint: () => {},
      showError: () => {}
    },
    style: () => {
      throw refuse('webContents.insertCSS', 'desktop-shell', 'the page of this view is a context (web.contexts), which is never displayed and takes no style.')
    },
    gone: () => {
      letGo = true
      unwatch()
      hooks.closing(context.close().catch(() => {}))
    }
  }
}
