// The pages of the app, and what their own requests are given once the app serves a scheme (`protocol.ts`) or hears
// requests (`session.webRequest`). Nothing is wrapped before either, so an app that uses none of it pays nothing;
// from the first, every page there is, and every page that joins later, has its `fetch`, `XMLHttpRequest` and elements
// answered:
//
// - a scheme the app serves goes to its handler (`scheme-fetch.ts`, `scheme-elements.ts`);
// - another origin's request that a listener of the page's session hears goes through the shim's client, under the
//   browser's CORS rule, judged after `onHeadersReceived` (`other-origins.ts`), and so through the hooks. It needs the
//   site's network permission for the host. A page without web security is already through the client. A frame of
//   another site is never answered by the shim: its document would have the app's origin (`answer-source.ts`).
// - a session with a proxy hears every request of another origin the proxy takes, and the shim's client sends it
//   through the proxy (`proxy-route.ts`, `proxy-page.ts`). What the browser fetches before the shim can act takes the
//   ordinary route, and the console says so once; a frame of another site is not loaded.

import { clientFetch, notTheBrowsers } from './client-fetch.js'
import { installSchemeElements, type ElementRealm } from './scheme-elements.js'
import { openToSchemes, type SchemeRealm } from './scheme-fetch.js'
import { isOpened, openToOtherOrigins, type OtherOriginsDeps } from './other-origins.js'
import type { SchemeTable } from './protocol.js'
import { installProxyPage, proxyRefusal, warnOnce, type ProxyPageRealm } from './proxy-page.js'
import { heardBy } from './scheme-hooks.js'
import { installSocketHooks } from './socket-hooks.js'
import { dropGone } from './realm-mark.js'
import type { RealmGlobal } from './seams.js'
import type { ResourceType } from './web-request-filter.js'
import type { RequestHooks } from './web-request.js'

/** What the requests of a page are sent with, read at each request: the session is the `webContents`'s. */
export interface PageNetwork {
  readonly deps: Omit<OtherOriginsDeps, 'origin' | 'cors' | 'only' | 'webContents'>
  readonly hooks: () => RequestHooks | undefined
}

export interface PageContents {
  readonly id: number
  readonly session?: unknown
}

export interface PageRequestsDeps {
  /** The `protocol` table of the realm. */
  readonly schemes: () => SchemeTable | undefined
  /** The page that is there without a window: the tab's, and its `webContents`. */
  readonly tab: () => { readonly realm: RealmGlobal, readonly contents: PageContents }
  readonly network: (contents: PageContents) => PageNetwork
}

export interface PageRequests {
  /** A page's realm has joined: the first window's, a later window's, or a view's. */
  add: (realm: RealmGlobal, contents: PageContents) => void
  /** A scheme was served or a `webRequest` listener set: wraps every page. */
  arm: () => void
}

export function createPageRequests (deps: PageRequestsDeps): PageRequests {
  const pages: Array<{ realm: RealmGlobal, contents: PageContents }> = []
  let armed = false

  const install = (realm: RealmGlobal, contents: PageContents): void => {
    const served = deps.schemes()
    const { network, hooks } = ((): { network: PageNetwork['deps'], hooks: PageNetwork['hooks'] } => {
      const all = deps.network(contents)
      return { network: all.deps, hooks: all.hooks }
    })()
    const origin = realm.location?.origin
    // What the app serves is heard by the session's hooks too, as a request of this page.
    const table = served === undefined ? undefined : heardBy(served, hooks, contents, origin)
    const proxied = (url: URL): boolean => network.proxy?.()?.applies(url) === true

    /** Whether a listener or the proxy of the page's session takes a request of this kind for `url`, which is another origin's. */
    const heard = (url: URL, type: ResourceType): boolean =>
      (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin && (proxied(url) || hooks()?.matches(url, type) === true)

    /** A frame of another site in a session with a proxy, which is refused. */
    const refused = (url: URL): Error | undefined => proxyRefusal(contents.session, url.href, network.warn)

    /** What a listener is asked of an element the browser has begun to load, which no proxy is in time for. */
    const begun = async (url: URL, type: ResourceType): Promise<URL> => {
      if (proxied(url)) {
        const error = framed(type) ? refused(url) : undefined
        if (error !== undefined) throw error
        warnOnce(contents, 'What the page\'s own file names (an image, a script, a stylesheet) is asked for by the browser before the shim can act, so it does not go through the session\'s proxy.', network.warn)
      }
      return await asked(url, type)
    }

    /** Whether it is a document in the page: another site's is loaded by the browser, in its own origin, so a listener can stop it or send it elsewhere, and hears no more of it. */
    const framed = (type: ResourceType): boolean => type === 'subFrame' || type === 'object'

    /** Where the app's listener says a request the browser makes itself goes; rejects where it cancels it. Only `onBeforeRequest` hears one. */
    const asked = async (url: URL, type: ResourceType): Promise<URL> => {
      const trip = hooks()?.trip({ resourceType: type, webContents: contents, initiatorOrigin: origin }, new AbortController().signal)
      const instead = await trip?.beforeRequest({ url, method: 'GET', body: undefined })
      if (instead === 'cancel') throw new TypeError('net::ERR_BLOCKED_BY_CLIENT')
      return instead ?? url
    }

    if (!isOpened(realm)) {
      openToOtherOrigins(realm, { ...network, webContents: contents, origin, cors: true, only: (url) => heard(url, 'xhr') })
    }
    if (table !== undefined) openToSchemes(realm as SchemeRealm, table)
    installSocketHooks(realm, { hooks, contents, origin, network })
    installSchemeElements(realm as unknown as ElementRealm, {
      wants: (url, type) => table?.handles(url) === true || (heard(url, type) && (framed(type) || network.node() !== undefined)),
      home: () => (contents as { getURL?: () => string }).getURL?.(),
      goes: async (url, type) => {
        if (table?.handles(url) === true || !framed(type)) return undefined
        const error = refused(url)
        if (error !== undefined) throw error
        return await asked(url, type)
      },
      asks: (url, type) => table?.handles(url) === true ? undefined : begun(url, type),
      load: async (url, type) => {
        // An address the app answers is never the browser's to fetch instead.
        if (table?.handles(url) === true) return await table.serve(new Request(url.href), type).catch((error: unknown) => { throw notTheBrowsers(error) })
        const node = network.node()
        if (node === undefined) throw new TypeError('Failed to fetch')
        const rules = hooks()
        return await clientFetch({
          node,
          access: network.cookies(),
          userAgent: network.userAgent(),
          classes: globalThis,
          page: false,
          schemes: table,
          hooks: rules === undefined ? undefined : { hooks: rules, asker: { resourceType: type, webContents: contents, initiatorOrigin: origin } },
          connections: network.connections?.(),
          proxy: network.proxy?.()
        }, url, new Request(url.href))
      }
    })
    installProxyPage(realm as unknown as ProxyPageRealm, {
      route: () => network.proxy?.(),
      send: async (url, request) => {
        const node = network.node()
        if (node === undefined) return
        const answer = await clientFetch({
          node,
          access: network.cookies(),
          userAgent: network.userAgent(),
          classes: globalThis,
          page: true,
          connections: network.connections?.(),
          proxy: network.proxy?.()
        }, url, request)
        await answer.body?.cancel()
      },
      warn: network.warn
    })
  }

  const installEvery = (): void => {
    const tab = deps.tab()
    for (const page of [tab, ...pages]) install(page.realm, page.contents)
  }

  return {
    add: (realm, contents) => {
      // The next document of a window takes the place of the one before.
      const at = pages.findIndex((page) => page.realm === realm)
      if (at !== -1) pages.splice(at, 1)
      dropGone(pages, (page) => page.realm)
      pages.push({ realm, contents })
      if (armed) install(realm, contents)
    },
    arm: () => {
      armed = true
      installEvery()
    }
  }
}
