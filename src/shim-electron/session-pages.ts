// What a page of the app is given by the session of its window: its partition's storage (`session-storage.ts`),
// `document.cookie` over the session's store (`document-cookie.ts`), the app's `will-download` for its download links
// and `downloadURL` (`download-item.ts`), and the permission handlers (`permission-handlers.ts`). The tab's page and
// the page of every window and view pass through `add`.

import { expireNative, installDocumentCookie, nativeCookie } from './document-cookie.js'
import { download, type DownloadDeps } from './download-item.js'
import { isHandOff } from './downloads-out.js'
import { interruptedDownload, type Interrupted } from './interrupted-download.js'
import type { EventEmitter } from './emitter.js'
import { inEveryFrame } from './page-frames.js'
import { installPermissionHandlers } from './permission-handlers.js'
import { dropGone, markOf, setMark } from './realm-mark.js'
import { sessionHandlers, sessionPartition, sessionProxy } from './session.js'
import { clearStorage, createPartitionRun, filterStorageEvents, hidePartitions, holdsPartitionKeys, holdsPartitions, installStorage, nativeStorages, type NativeStorages, type StorageKind, type StorageRealm, bareOwner, writeBareOwner } from './session-storage.js'
import { percentBytes, percentText } from './data-url.js'

export interface SessionContents {
  readonly id: number
  readonly session?: unknown
}

export interface SessionPagesDeps extends DownloadDeps {
  /** The page that is there without a window: the tab's, and its `webContents`. */
  readonly tab: () => { readonly realm: StorageRealm, readonly contents: SessionContents }
  /** `session.defaultSession`, read at each use. */
  readonly defaultSession: () => unknown
  readonly token?: () => string
  /** Told of each page's realm, for what hears it (`session.serviceWorkers`). */
  readonly joined?: ((realm: StorageRealm) => void) | undefined
}

export interface DownloadOptions {
  readonly headers?: Record<string, string> | undefined
}

export interface SessionPages {
  add: (realm: StorageRealm, contents: SessionContents) => void
  /** `session.downloadURL` and `webContents.downloadURL`: a download of `url` in `session`, from the page of `contents`. */
  download: (session: unknown, url: string, contents?: SessionContents, options?: DownloadOptions) => void
  /** `session.createInterruptedDownload`: hands `will-download` an interrupted item, asked for from the tab's page. */
  interrupted: (session: unknown, from: Interrupted) => void
  /** Removes the browser storage `session`'s pages keep, of the kinds named; `cookies`, the browser's own cookies of the site too. */
  clear: (session: unknown, kinds: readonly StorageKind[], cookies: boolean) => Promise<void>
  /** A permission handler was set: every page asks the app first from now on. */
  armPermissions: () => void
}

interface Page {
  readonly realm: StorageRealm
  readonly contents: SessionContents
  /** The realm's own `fetch`, as it was when the page joined: it reads a `blob:` address at the call. */
  readonly fetch: typeof fetch | undefined
}

/** The bytes of a `data:` address, read here: a page's policy may refuse its `fetch` one. */
function fromData (url: string): Response {
  const comma = url.indexOf(',')
  if (comma === -1) throw new TypeError('Invalid data URL')
  const meta = url.slice(5, comma)
  const binary = /;\s*base64\s*$/i.test(meta)
  const text = url.slice(comma + 1).replace(/#.*$/, '')
  const body = binary ? Uint8Array.from(atob(percentText(text)), (character) => character.charCodeAt(0)) : percentBytes(text)
  const type = meta.replace(/;\s*base64\s*$/i, '') || 'text/plain;charset=US-ASCII'
  return new Response(body as BodyInit, { headers: { 'content-type': type, 'content-length': String(body.length) } })
}

export function createSessionPages (deps: SessionPagesDeps): SessionPages {
  const pages: Page[] = []
  /** On a realm that has joined, or been given to as a frame. */
  const JOINED = Symbol('orivon.electron.sessionPage')
  const givenFrames = new WeakSet<object>()
  /** What stops watching the frames of each realm's document. */
  const unwatch = new Map<StorageRealm, () => void>()
  const framed = new Set<Page>()
  let permissions = false
  let tabStorage: NativeStorages | undefined
  const native = (): NativeStorages => (tabStorage ??= nativeStorages(deps.tab().realm))
  const run = createPartitionRun(native, deps.token ?? (() => crypto.randomUUID()), deps.report)

  /** Each page that keeps the bare names, as what hides the partitions from it; run once the origin holds one. */
  const bareNames = new Map<StorageRealm, () => void>()
  let partitioned = false
  const hide = (): void => {
    if (partitioned) return
    partitioned = true
    for (const each of bareNames.values()) each()
  }

  const keepBare = (realm: StorageRealm): void => {
    const own = nativeStorages(realm)
    let viewOf: ((area: unknown) => Storage | undefined) | undefined
    filterStorageEvents(realm, undefined, (area) => viewOf?.(area))
    const hideHere = (): void => { viewOf = hidePartitions(realm, own) }
    bareNames.set(realm, hideHere)
    if (partitioned) { hideHere(); return }
    // One an earlier run left is there before this run opens any.
    if (holdsPartitionKeys(own)) hide()
    else void holdsPartitions(own).then((held) => { if (held) hide() }).catch(deps.report)
  }

  const sessionOf = (contents: SessionContents): unknown => {
    try { return contents.session } catch { return undefined }
  }

  /**
   * `''` for a session whose own are the bare names, the partition's prefix, or `null` for a session that shares the
   * bare names and must not clear them. They belong to the persistent session that was first to have them, written down
   * once there is more than the default one, so that a partition is found again whichever window is made first.
   */
  const scopeOf = (session: unknown): string | null => {
    const tab = sessionOf(deps.tab().contents)
    const partition = sessionPartition(session)
    if (partition === undefined) return session === tab ? '' : null
    const recorded = bareOwner(native())
    const remember = (): void => {
      const first = sessionPartition(tab)
      if (recorded !== undefined || first?.persistent !== true) return
      hide()
      writeBareOwner(native(), first.folder ?? '')
    }
    // A session kept in memory never has them: it starts empty at each run. The default one has them while it is the tab's.
    const tabs = session === tab || (partition.folder === undefined && sessionPartition(tab)?.persistent === false)
    if (partition.persistent && (recorded === undefined ? tabs : (partition.folder ?? '') === recorded)) {
      if (partition.folder !== undefined) remember()
      return ''
    }
    if (partition.folder === undefined) return null
    hide()
    remember()
    return run.prefix(partition.folder, partition.persistent)
  }

  /** `true` while the app listens for the session's downloads: with no listener the browser keeps its own. */
  const listening = (session: unknown): boolean => ((session as EventEmitter | undefined)?.listenerCount?.('will-download') ?? 0) > 0

  /** `true` for a link of another site whose download the browser would fetch around the session's proxy. */
  const proxied = (session: unknown, page: StorageRealm, href: unknown): boolean => {
    const route = sessionProxy(session)
    if (route === undefined) return false
    try {
      const url = new URL(String(href))
      return url.origin !== page.location?.origin && route.applies(url)
    } catch { return false }
  }

  /** `address` read as the page's `fetch` reads it, another origin through the session's. */
  const ask = async (session: unknown, page: Page, address: string, init: object): Promise<Response> => {
    const { realm } = page
    if (address.startsWith('blob:')) return await page.fetch!.call(realm, address, init)
    const elsewhere = /^https?:/.test(address) && new URL(address).origin !== realm.location?.origin
    return elsewhere
      ? await (session as { fetch: (url: string, init: object) => Promise<Response> }).fetch(address, init)
      : await (realm.fetch as typeof fetch).call(realm, address, init)
  }

  const start = (session: unknown, page: Page, url: string, suggested: string | undefined, userGesture: boolean, contents: unknown, options?: DownloadOptions): void => {
    const { realm } = page
    const address = new URL(url, realm.document?.baseURI ?? realm.location?.href).href
    const open = async (signal: AbortSignal): Promise<Response> => {
      if (address.startsWith('data:')) return fromData(address)
      const init = { signal, ...options?.headers === undefined ? {} : { headers: options.headers } }
      return await ask(session, page, address, init)
    }
    void download(deps, session as EventEmitter, contents, {
      url: address,
      suggested: suggested === '' ? undefined : suggested,
      userGesture,
      open,
      document: () => (realm.document ?? deps.tab().realm.document) as Document | undefined,
      folder: (session as { getDownloadPath?: () => string | undefined }).getDownloadPath?.()
    }).catch(deps.report)
  }

  /** The app's download links, while the page's session has a `will-download` listener. */
  const hearLinks = (page: Page): void => {
    const { realm, contents } = page
    const take = (link: any, event: { preventDefault: () => void }): void => {
      event.preventDefault()
      start(sessionOf(contents), page, String(link.href), String(link.getAttribute('download') ?? ''), realm.navigator?.userActivation?.isActive === true, contents)
    }
    // In the bubble phase, after every listener of the page, so a click the page handled itself is left alone.
    realm.addEventListener?.('click', (event: any) => {
      if (event.defaultPrevented || event.button !== 0) return
      const from = event.composedPath?.()[0] ?? event.target
      const link = from?.closest?.('a[download], area[download]')
      if (link === null || link === undefined || isHandOff(link) || !(listening(sessionOf(contents)) || proxied(sessionOf(contents), realm, link.href))) return
      take(link, event)
    })
    // A link that is in no document is clicked by script, and its click reaches no window.
    const prototype = realm.HTMLAnchorElement?.prototype as Record<string, any> | undefined
    if (prototype === undefined) return
    for (const name of ['click', 'dispatchEvent']) {
      const own = prototype[name] as ((...args: unknown[]) => unknown) | undefined
      if (typeof own !== 'function') continue
      prototype[name] = function (this: any, ...args: unknown[]): unknown {
        const clicks = name === 'click' || (args[0] as { type?: unknown } | undefined)?.type === 'click'
        if (!clicks || this.isConnected !== false || this.hasAttribute?.('download') !== true || isHandOff(this) || !(listening(sessionOf(contents)) || proxied(sessionOf(contents), realm, this.href))) return own.apply(this, args)
        const heard = (event: any): void => { if (!event.defaultPrevented) take(this, event) }
        // Added last, so the link's own listeners run first.
        this.addEventListener('click', heard)
        try { return own.apply(this, args) } finally { this.removeEventListener('click', heard) }
      }
    }
  }

  const asks = (page: Page): void => {
    installPermissionHandlers(page.realm, { handlers: () => sessionHandlers(sessionOf(page.contents)), contents: page.contents, report: deps.report })
  }

  /** The page of `realm`, given what its session gives a page. */
  const give = (realm: StorageRealm, contents: SessionContents): Page => {
    const page: Page = { realm, contents, fetch: realm.fetch as typeof fetch | undefined }
    native()
    const scope = scopeOf(sessionOf(contents)) ?? ''
    if (scope === '') keepBare(realm)
    else installStorage(realm, scope)
    installDocumentCookie(realm, { cookies: () => (sessionOf(contents) as { cookies?: unknown } | undefined)?.cookies, isolated: scope !== '' })
    hearLinks(page)
    deps.joined?.(realm)
    if (permissions) asks(page)
    return page
  }

  /**
   * Each frame of `realm` of the same origin is a page of its window's session too, from its `load`: a script of it
   * that runs as it is parsed has read the browser's own storage already. Its document is what is given to, the frame's
   * `window` object being one for every document it shows.
   */
  const watchFrames = (realm: StorageRealm, contents: SessionContents): void => {
    if (typeof realm.document?.querySelectorAll !== 'function') return
    unwatch.set(realm, inEveryFrame(realm, (window: StorageRealm, place) => {
      const frame = place.frames[place.frames.length - 1]
      const document = window.document as object | undefined
      // The empty document a frame holds before its own arrives is left alone: the browser may keep its `window`.
      const coming = frame?.getAttribute?.('src') ?? (frame?.hasAttribute?.('srcdoc') === true ? 'srcdoc' : null)
      if (frame === undefined || document === undefined || givenFrames.has(document) ||
        (String(window.location?.href) === 'about:blank' && coming !== null && coming !== '' && !/^about:blank/i.test(coming))) return () => {}
      givenFrames.add(document)
      const page = give(window, contents)
      framed.add(page)
      return () => { framed.delete(page) }
    }))
  }

  return {
    add (realm, contents) {
      if (markOf(realm, JOINED) !== undefined) return
      setMark(realm, JOINED)
      // The next document of a window takes the place of the one before, and of the frames that one had.
      const at = pages.findIndex((page) => page.realm === realm)
      if (at !== -1) pages.splice(at, 1)
      try { unwatch.get(realm)?.() } catch { /* its document is gone */ }
      unwatch.delete(realm)
      dropGone(pages, (page) => page.realm, (page) => {
        try { unwatch.get(page.realm)?.() } catch { /* its document is gone */ }
        unwatch.delete(page.realm)
        bareNames.delete(page.realm)
      })
      pages.push(give(realm, contents))
      watchFrames(realm, contents)
    },
    download (session, url, contents, options) {
      const page = pages.find((entry) => entry.contents === contents) ?? pages.find((entry) => entry.realm === deps.tab().realm) ??
        { realm: deps.tab().realm, contents: deps.tab().contents, fetch: deps.tab().realm.fetch as typeof fetch | undefined }
      start(session, page, url, undefined, page.realm.navigator?.userActivation?.isActive === true, contents ?? null, options)
    },
    interrupted (session, from) {
      const page = pages.find((entry) => entry.realm === deps.tab().realm) ??
        { realm: deps.tab().realm, contents: deps.tab().contents, fetch: deps.tab().realm.fetch as typeof fetch | undefined }
      void interruptedDownload(deps, session as EventEmitter, from, async (url, init) => await ask(session, page, url, init)).catch(deps.report)
    },
    async clear (session, kinds, cookies) {
      const scope = scopeOf(session)
      if (scope === null) return
      await clearStorage(native(), scope, kinds)
      if (!cookies || scope !== '') return
      const { realm } = deps.tab()
      const own = realm.document === undefined ? undefined : nativeCookie(realm.document as object)
      if (own === undefined) return
      const path = String(realm.location?.pathname ?? '/')
      for (const pair of own.get().split('; ').filter(Boolean)) {
        const at = pair.indexOf('=')
        expireNative(own, at === -1 ? '' : pair.slice(0, at), ['/', path.slice(0, path.lastIndexOf('/')) || '/'])
      }
    },
    armPermissions () {
      if (permissions) return
      permissions = true
      for (const page of [...pages, ...framed]) asks(page)
    }
  }
}
