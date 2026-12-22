// The pages of the app, and what their own requests are given once the app serves a scheme (`protocol.ts`) or hears
// requests (`session.webRequest`). Nothing is wrapped before either, so an app that uses none of it pays nothing;
// from the first, every page there is, and every page that joins later, has its `fetch`, `XMLHttpRequest` and elements
// answered:
//
// - a scheme the app serves goes to its handler (`scheme-fetch.ts`, `scheme-elements.ts`);
// - another origin's request that a listener of the page's session hears goes through the shim's client, under the
//   browser's CORS rule, judged after `onHeadersReceived` (`other-origins.ts`), and so through the hooks. It needs the
//   site's network permission for the host. A page without web security is already through the client.

import { clientFetch } from './client-fetch.js'
import { installSchemeElements, type ElementRealm } from './scheme-elements.js'
import { openToSchemes, type SchemeRealm } from './scheme-fetch.js'
import { isOpened, openToOtherOrigins, type OtherOriginsDeps } from './other-origins.js'
import type { SchemeTable } from './protocol.js'
import type { RealmGlobal } from './seams.js'
import { cookieAccess } from './session-cookies.js'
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
    const table = deps.schemes()
    const { network, hooks } = ((): { network: PageNetwork['deps'], hooks: PageNetwork['hooks'] } => {
      const all = deps.network(contents)
      return { network: all.deps, hooks: all.hooks }
    })()
    const origin = realm.location?.origin
    /** Whether a listener of the page's session hears a request of this kind for `url`, which is another origin's. */
    const heard = (url: URL, type: ResourceType): boolean =>
      (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin && hooks()?.matches(url, type) === true

    if (!isOpened(realm)) {
      openToOtherOrigins(realm, { ...network, webContents: contents, origin, cors: true, only: (url) => heard(url, 'xhr') })
    }
    if (table !== undefined) openToSchemes(realm as SchemeRealm, table)
    installSchemeElements(realm as unknown as ElementRealm, {
      wants: (url, type) => table?.handles(url) === true || (heard(url, type) && network.node() !== undefined),
      load: async (url, type) => {
        if (table?.handles(url) === true) return await table.serve(new Request(url.href))
        const node = network.node()
        if (node === undefined) throw new TypeError('Failed to fetch')
        const rules = hooks()
        return await clientFetch({
          node,
          access: cookieAccess(network.cookies()),
          userAgent: network.userAgent(),
          classes: globalThis,
          page: false,
          schemes: table,
          hooks: rules === undefined ? undefined : { hooks: rules, asker: { resourceType: type, webContents: contents, initiatorOrigin: origin } },
          connections: network.connections?.()
        }, url, new Request(url.href))
      }
    })
  }

  const installEvery = (): void => {
    const tab = deps.tab()
    for (const page of [tab, ...pages]) install(page.realm, page.contents)
  }

  return {
    add: (realm, contents) => {
      pages.push({ realm, contents })
      if (armed) install(realm, contents)
    },
    arm: () => {
      armed = true
      installEvery()
    }
  }
}
