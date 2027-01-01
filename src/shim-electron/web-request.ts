// `session.webRequest`: the app's hooks on the requests of its session, called for each request the shim's own client
// sends in that session (`client-fetch.ts`): `net.fetch` and `session.fetch` to another origin than the site's, and the
// page of a window opened with `webSecurity: false` (its `fetch` and asynchronous `XMLHttpRequest` to another origin).
// A page's request for a scheme the app serves is shown to them around its handler (`scheme-hooks.ts`): its `fetch`,
// `XMLHttpRequest`, the elements the shim loads and a document the handler serves. A request the browser sends itself
// (a request to the site's own origin, a page's `fetch` of another origin under web security, an image or a script of
// the web) is never shown to the page, so it passes no hook.
//
// As in Electron, an event has one listener, the last one set, with its filter (`web-request-filter.ts`); `null` takes
// it away. For each request the client asks, in this order and again for each address a redirect leads to:
// `onBeforeRequest` (`cancel`, or `redirectURL`: the request goes there instead, as a 307 Internal Redirect),
// `onBeforeSendHeaders` (`cancel`, or `requestHeaders`: the request leaves with these headers and no other),
// `onSendHeaders`, `onHeadersReceived` (`cancel`, or `responseHeaders`: the answer is taken to carry these, and with
// them `statusLine` its status), then `onBeforeRedirect` for a redirect, or `onResponseStarted` and, once the body has
// been read, `onCompleted`. A request that fails, is cancelled or is aborted ends with `onErrorOccurred` and Chromium's
// name for why (`net::ERR_BLOCKED_BY_CLIENT`). Where the app's listener and extensions' answer the same event, what each
// changes in the headers is joined; the app's wins a name two change. A listener given a callback holds the request until it is called; one
// that throws is reported where an uncaught error goes.
//
// The details are Electron's: `id`, `url`, `method`, `resourceType` (`xhr` for a page's request, `other` for one of
// main), `referrer` (`''`: none is sent), `timestamp`, `webContents` and `webContentsId` for a page's, `initiatorOrigin`
// (the page's origin), `uploadData` (`[{ bytes }]` where there is a body), `requestHeaders`, `responseHeaders` (each
// name with a list of values), `statusCode`, `statusLine`, `fromCache` (`false`), `redirectURL` and `error`. The client
// speaks HTTP/1.1 and has lost the case in which a page wrote its headers, so `requestHeaders` names are written as
// HTTP/1.1 writes them (`User-Agent`) and `responseHeaders` names in lower case, as Chromium shows an answer that came
// over HTTP/2; what an app gives back is read without regard to case. `frame` and `ip` are not given.

import { EVERY_REQUEST, parseFilter, type RequestFilter, type ResourceType } from './web-request-filter.js'

const EVENTS = ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted',
  'onErrorOccurred'] as const
export type HookEvent = typeof EVENTS[number]

export type ElectronWebRequest = Record<HookEvent, (...args: unknown[]) => void>

export interface WebRequestDeps {
  /** Where an error goes that no caller is left to catch: a listener that threw. */
  readonly report: (error: unknown) => void
  readonly warn: (message: string) => void
  /** The bytes of `uploadData` as Electron gives them, a `Buffer` of the realm's Node layer where it has one. */
  readonly bytes?: ((data: Uint8Array) => unknown) | undefined
  readonly now?: () => number
  /** Told each time a listener is set, so the pages' own requests can be taken. */
  readonly listening?: (() => void) | undefined
}

/** Who asks for a request: the details every hook of it is given. */
export interface Asker {
  readonly resourceType: ResourceType
  /** The `webContents` of the window whose page asks; none for main. */
  readonly webContents?: { readonly id: number } | undefined
  /** The origin of the page that asks; none for main. */
  readonly initiatorOrigin?: string | undefined
}

/** One request at one address, as the hooks see it. */
export interface Outgoing {
  readonly url: URL
  readonly method: string
  readonly body: Uint8Array | undefined
}

/** The status and headers of an answer. `raw` is name, value, name, value, as Node's `rawHeaders`. */
export interface AnswerHead {
  readonly status: number
  readonly statusText: string
  readonly httpVersion: string
  readonly raw: readonly string[]
}

/** The hooks of one request, in the order the client asks them. Each that waits on the app rejects with the signal's reason once it aborts. */
export interface HookTrip {
  /** `'cancel'`, the address to go to instead, or `undefined` to go on. */
  beforeRequest: (request: Outgoing) => Promise<'cancel' | URL | undefined>
  /** `'cancel'`, or the headers to send (lower-case names). */
  beforeSendHeaders: (request: Outgoing, headers: ReadonlyMap<string, string>) => Promise<'cancel' | Map<string, string>>
  sendHeaders: (request: Outgoing, headers: ReadonlyMap<string, string>) => void
  /** `'cancel'`, or the answer as the app says the server gave it. */
  headersReceived: (request: Outgoing, head: AnswerHead) => Promise<'cancel' | AnswerHead>
  beforeRedirect: (request: Outgoing, head: AnswerHead, to: string) => void
  responseStarted: (request: Outgoing, head: AnswerHead) => void
  /** `error` is `net::OK`, and `net::ERR_WS_UPGRADE` for a WebSocket that opened. */
  completed: (request: Outgoing, head: AnswerHead, error?: string) => void
  errorOccurred: (request: Outgoing, error: string) => void
}

export interface RequestHooks {
  /** The hooks of a new request; `undefined` while no listener is set, so the request goes as it would without them. */
  trip: (asker: Asker, signal: AbortSignal) => HookTrip | undefined
  /** Whether a listener's filter takes a request of `type` for `url`, of the listeners of `events` where they are named. */
  matches: (url: URL, type: ResourceType, events?: readonly HookEvent[]) => boolean
  /** Whether any listener's filter could take some WebSocket. */
  hearsSockets: () => boolean
  /** Whether any listener is set. */
  listens: () => boolean
}

/** The answer an `onBeforeRequest` redirect is: a 307 that never left. */
export const internalRedirect = (to: string): AnswerHead =>
  ({ status: 307, statusText: 'Internal Redirect', httpVersion: '1.1', raw: ['Location', to, 'Non-Authoritative-Reason', 'WebRequest API'] })

/** Chromium's name for why a request failed, for `onErrorOccurred`. */
export function netError (error: unknown): string {
  const { message, code, netError: named } = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>
  if (typeof named === 'string') return named
  if (typeof message === 'string' && message.startsWith('net::')) return message
  switch (code) {
    case 'EACCES': return 'net::ERR_ACCESS_DENIED'
    case 'ECONNREFUSED': return 'net::ERR_CONNECTION_REFUSED'
    case 'ECONNRESET': return 'net::ERR_CONNECTION_RESET'
    case 'ENOTFOUND': case 'EAI_AGAIN': return 'net::ERR_NAME_NOT_RESOLVED'
    case 'ETIMEDOUT': return 'net::ERR_TIMED_OUT'
    default: return 'net::ERR_FAILED'
  }
}

const HOOKS = Symbol.for('orivon.electron.webRequestHooks')
const EXTRA = Symbol.for('orivon.electron.webRequestExtra')

/** A listener beside the app's own, as an extension's `chrome.webRequest` is: given the same details, answering as an app's callback does. */
export interface ExtraHook {
  readonly matches: (url: URL, type: ResourceType) => boolean
  readonly hear: (details: Record<string, unknown>) => Record<string, unknown> | undefined
}

/** Adds `hook` for `event` of a session's `webRequest`, and answers what takes it away; `undefined` for anything else. */
export function addExtraHook (webRequest: unknown, event: string, hook: ExtraHook): (() => void) | undefined {
  if (typeof webRequest !== 'object' || webRequest === null) return undefined
  return (webRequest as { [EXTRA]?: (event: string, hook: ExtraHook) => () => void })[EXTRA]?.(event, hook)
}

/** The hooks a session's `webRequest` holds, for the shim's client, or `undefined` for anything else. */
export function webRequestHooks (webRequest: unknown): RequestHooks | undefined {
  if (typeof webRequest !== 'object' || webRequest === null) return undefined
  return (webRequest as { [HOOKS]?: RequestHooks })[HOOKS]
}

/** `name` as HTTP/1.1 writes it: `user-agent` is `User-Agent`. */
const spelled = (name: string): string => name.replace(/(^|-)([a-z])/g, (_, dash: string, letter: string) => `${dash}${letter.toUpperCase()}`).replace('Websocket', 'WebSocket')

/** The headers of a request as Electron gives them: each name as HTTP/1.1 writes it, with its value. */
const shownHeaders = (headers: ReadonlyMap<string, string>): Record<string, string> => Object.fromEntries([...headers].map(([name, value]) => [spelled(name), value]))

const STATUS_LINE = /^HTTP\/(\d+(?:\.\d+)?)\s+(\d{3})(?:\s+(.*))?$/i

const statusLineOf = (head: AnswerHead): string => `HTTP/${head.httpVersion} ${String(head.status)}${head.statusText === '' ? '' : ` ${head.statusText}`}`

/**
 * The headers of an answer as Electron gives them: each name, in lower case, with the list of its values. Gathered in a
 * `Map`: a name such as `constructor` is a header like any other.
 */
function responseHeadersOf (raw: readonly string[]): Record<string, string[]> {
  const headers = new Map<string, string[]>()
  for (let at = 0; at + 1 < raw.length; at += 2) {
    const name = (raw[at] ?? '').toLowerCase()
    const values = headers.get(name)
    if (values === undefined) headers.set(name, [raw[at + 1] ?? ''])
    else values.push(raw[at + 1] ?? '')
  }
  return Object.fromEntries(headers)
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Headers by lower-case name, each with the name as written. */
const byName = (headers: unknown): Map<string, readonly [string, unknown]> =>
  new Map(Object.entries(isObject(headers) ? headers : {}).map(([name, value]) => [name.toLowerCase(), [name, value] as const]))

/**
 * What several listeners made of the headers they were each given, as Chromium joins them: every name one added,
 * changed or took out of `original`. Of two that change the same name, the one earlier in `answers` wins.
 */
function joinHeaders (original: unknown, answers: readonly unknown[]): Record<string, unknown> {
  const before = byName(original)
  const out = new Map(before)
  const same = (a: unknown, b: unknown): boolean => JSON.stringify([a].flat()) === JSON.stringify([b].flat())
  for (const answer of [...answers].reverse()) {
    const after = byName(answer)
    for (const key of before.keys()) if (!after.has(key)) out.delete(key)
    for (const [key, entry] of after) {
      const had = before.get(key)
      if (had === undefined || !same(had[1], entry[1])) out.set(key, entry)
    }
  }
  return Object.fromEntries(out.values())
}

/** One answer out of those of several listeners, the first winning where two say otherwise; any of them may cancel. */
function join (details: () => Record<string, unknown>, answers: ReadonlyArray<Record<string, unknown>>): Record<string, unknown> | undefined {
  if (answers.length < 2) return answers[0]
  const out: Record<string, unknown> = Object.assign({}, ...[...answers].reverse().map((answer) =>
    Object.fromEntries(Object.entries(answer).filter(([, value]) => value !== undefined))))
  if (answers.some((answer) => answer['cancel'] === true)) out['cancel'] = true
  for (const key of ['requestHeaders', 'responseHeaders']) {
    const given = answers.map((answer) => answer[key]).filter(isObject)
    if (given.length > 1) out[key] = joinHeaders(details()[key], given)
  }
  return out
}

export function createWebRequest (deps: WebRequestDeps): ElectronWebRequest {
  const listeners = new Map<HookEvent, { readonly filter: RequestFilter, readonly listener: (...args: unknown[]) => unknown }>()
  const extras = new Map<string, Set<ExtraHook>>()
  const now = deps.now ?? Date.now
  let lastId = 0

  /** `onBeforeRequest([filter, ]listener)` and the seven others: the last listener set is the one called, and `null` takes it away. */
  const setter = (event: HookEvent) => (...args: unknown[]): void => {
    let [listener] = args
    let filter = EVERY_REQUEST
    if (isObject(listener) && typeof listener !== 'function') {
      filter = parseFilter(listener, deps.warn)
      listener = args[1]
    }
    if (listener === null) { listeners.delete(event); return }
    if (typeof listener !== 'function') throw new TypeError('Must pass null or a Function')
    listeners.set(event, { filter, listener: listener as (...args: unknown[]) => unknown })
    deps.listening?.()
  }

  const trip = (asker: Asker, signal: AbortSignal): HookTrip | undefined => {
    if (listeners.size === 0 && extras.size === 0) return undefined
    const id = ++lastId
    const { webContents, initiatorOrigin, resourceType } = asker
    const detailsOf = (request: Outgoing, more: Record<string, unknown> = {}): Record<string, unknown> => ({
      id,
      url: request.url.href,
      method: request.method,
      ...(webContents === undefined ? {} : { webContentsId: webContents.id, webContents }),
      ...(initiatorOrigin === undefined ? {} : { initiatorOrigin }),
      resourceType,
      referrer: '',
      timestamp: now(),
      ...more
    })
    const upload = (request: Outgoing): Record<string, unknown> =>
      request.body === undefined ? {} : { uploadData: [{ bytes: deps.bytes?.(request.body) ?? request.body }] }
    const answered = (head: AnswerHead): Record<string, unknown> =>
      ({ statusLine: statusLineOf(head), statusCode: head.status, responseHeaders: responseHeadersOf(head.raw), fromCache: false })
    const listenerOf = (event: HookEvent, request: Outgoing): ((...args: unknown[]) => unknown) | undefined => {
      const hook = listeners.get(event)
      return hook !== undefined && hook.filter.matches(request.url, resourceType) ? hook.listener : undefined
    }

    const extrasOf = (event: HookEvent, request: Outgoing): ExtraHook[] => [...extras.get(event) ?? []].filter((hook) => hook.matches(request.url, resourceType))
    /** What each hook answers, every one given the details as they are; one that throws is passed over. */
    const heard = (hooks: readonly ExtraHook[], details: () => Record<string, unknown>): Array<Record<string, unknown>> =>
      hooks.flatMap((hook) => {
        const mine = details()
        try {
          const given = hook.hear(mine)
          return given === undefined ? [] : [given]
        } catch (error) { deps.report(error); return [] }
      })

    /** Tells the listeners of `event`, which are given no callback. */
    const tell = (event: HookEvent, request: Outgoing, details: () => Record<string, unknown>): void => {
      heard(extrasOf(event, request), details)
      const listener = listenerOf(event, request)
      if (listener === undefined) return
      try { listener(details()) } catch (error) { deps.report(error) }
    }
    /** What the listener of `event` gave its callback: an object, or `undefined` where there is no listener or it gave none. */
    const ask = async (event: HookEvent, request: Outgoing, details: () => Record<string, unknown>): Promise<Record<string, unknown> | undefined> => {
      const listener = listenerOf(event, request)
      const extra = heard(extrasOf(event, request), details)
      if (listener === undefined) return join(details, extra)
      if (signal.aborted) throw signal.reason
      // Built before the wait: a failure here fails the request, and leaves none waiting on a listener never called.
      const given = details()
      return await new Promise((resolve, reject) => {
        let settled = false
        const stop = (): void => { settled = true; reject(signal.reason) }
        signal.addEventListener('abort', stop, { once: true })
        const callback = (response?: unknown): void => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', stop)
          // The app's answer comes first: an extension's stands where the app's says nothing.
          resolve(join(details, isObject(response) ? [response, ...extra] : extra))
        }
        try { listener(given, callback) } catch (error) { deps.report(error) }
      })
    }

    return {
      beforeRequest: async (request) => {
        const response = await ask('onBeforeRequest', request, () => detailsOf(request, upload(request)))
        if (response === undefined) return undefined
        if (Boolean(response.cancel)) return 'cancel'
        const to = response.redirectURL
        if (typeof to !== 'string' || to === '') return undefined
        try { return new URL(to) } catch { return undefined }
      },
      beforeSendHeaders: async (request, headers) => {
        const response = await ask('onBeforeSendHeaders', request, () => detailsOf(request, { ...upload(request), requestHeaders: shownHeaders(headers) }))
        if (response === undefined) return new Map(headers)
        if (Boolean(response.cancel)) return 'cancel'
        if (!isObject(response.requestHeaders)) return new Map(headers)
        const given = new Map<string, string>()
        for (const [name, value] of Object.entries(response.requestHeaders)) {
          if (typeof value === 'string') given.set(name.toLowerCase(), value)
          else if (Array.isArray(value)) given.set(name.toLowerCase(), value.map(String).join(', '))
        }
        return given
      },
      sendHeaders: (request, headers) => {
        tell('onSendHeaders', request, () => detailsOf(request, { requestHeaders: shownHeaders(headers) }))
      },
      headersReceived: async (request, head) => {
        const response = await ask('onHeadersReceived', request, () => {
          const { statusLine, statusCode, responseHeaders } = answered(head)
          return detailsOf(request, { statusLine, statusCode, responseHeaders })
        })
        if (response === undefined) return head
        if (Boolean(response.cancel)) return 'cancel'
        // As in Electron, `statusLine` counts only beside `responseHeaders`.
        if (!isObject(response.responseHeaders)) return head
        const raw: string[] = []
        for (const [name, value] of Object.entries(response.responseHeaders)) {
          for (const each of Array.isArray(value) ? value : [value]) raw.push(name, String(each))
        }
        const line = typeof response.statusLine === 'string' ? STATUS_LINE.exec(response.statusLine.trim()) : null
        const status = line === null ? head.status : Number(line[2])
        if (line === null || status < 200 || status > 599) return { ...head, raw }
        return { status, statusText: line[3] ?? '', httpVersion: line[1] ?? head.httpVersion, raw }
      },
      beforeRedirect: (request, head, to) => { tell('onBeforeRedirect', request, () => detailsOf(request, { redirectURL: to, ...answered(head) })) },
      responseStarted: (request, head) => { tell('onResponseStarted', request, () => detailsOf(request, answered(head))) },
      completed: (request, head, error = 'net::OK') => { tell('onCompleted', request, () => detailsOf(request, { ...answered(head), error })) },
      errorOccurred: (request, error) => { tell('onErrorOccurred', request, () => detailsOf(request, { fromCache: false, error })) }
    }
  }

  const webRequest = Object.fromEntries(EVENTS.map((event) => [event, setter(event)])) as ElectronWebRequest
  const matches = (url: URL, type: ResourceType, events: readonly HookEvent[] = EVENTS): boolean =>
    events.some((event) => listeners.get(event)?.filter.matches(url, type) === true || [...extras.get(event) ?? []].some((hook) => hook.matches(url, type)))
  // An extension's filter is a function, so any of its hooks may take a WebSocket.
  const hearsSockets = (): boolean => extras.size > 0 || [...listeners.values()].some((hook) => hook.filter.sockets)
  const add = (event: string, hook: ExtraHook): (() => void) => {
    let hooks = extras.get(event)
    if (hooks === undefined) { hooks = new Set(); extras.set(event, hooks) }
    hooks.add(hook)
    deps.listening?.()
    return () => { hooks.delete(hook); if (hooks.size === 0) extras.delete(event) }
  }
  return Object.assign(webRequest, { [HOOKS]: { trip, matches, hearsSockets, listens: () => listeners.size > 0 || extras.size > 0 } satisfies RequestHooks, [EXTRA]: add })
}
