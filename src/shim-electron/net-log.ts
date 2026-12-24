// `netLog`: the app's requests written as a Chromium NetLog file (`constants`, `events`), which the netlog viewer
// reads. It records what passes through the app: the shim's `http`, `https`, `net` and `tls` (and so `net.request`,
// `net.fetch` and `session.fetch` to another origin), the `fetch`, `XMLHttpRequest` and `WebSocket` of the app's pages,
// and the other loads of a page as their resource timing tells them. Cookies and credentials are stripped unless
// `captureMode` asks for them. The events are kept in memory and the file is written whole by `stopLogging`.

import { NET_OBSERVER, type HeaderPairs, type NetObserver, type RequestSeen } from './net-observer.js'

export type CaptureMode = 'default' | 'includeSensitive' | 'everything'

export interface NetLogDeps {
  /** The realms whose pages' requests are recorded: the tab's first. */
  readonly realms: () => unknown[]
  /** The realm the Node layer runs in, where the observer is set. */
  readonly global: object
  readonly write: (path: string, text: string) => Promise<void>
}

const EVENT_TYPES = [
  'REQUEST_ALIVE', 'URL_REQUEST_START_JOB', 'HTTP_TRANSACTION_SEND_REQUEST', 'HTTP_TRANSACTION_SEND_REQUEST_HEADERS',
  'HTTP_TRANSACTION_READ_HEADERS', 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS', 'URL_REQUEST_JOB_FILTERED_BYTES_READ', 'URL_REQUEST_REDIRECTED', 'TCP_CONNECT',
  'SOCKET_ALIVE', 'WEB_SOCKET_UPGRADE'
] as const
type EventType = typeof EVENT_TYPES[number]
const SOURCE_TYPES = ['NONE', 'URL_REQUEST', 'SOCKET'] as const
const PHASE = { none: 0, begin: 1, end: 2 } as const
const PRIVATE = new Set(['cookie', 'set-cookie', 'set-cookie2', 'authorization', 'proxy-authorization'])

// Chromium's `net::ERR_*` numbers for what the shim's client can fail with.
const NET_ERRORS = {
  ERR_FAILED: -2, ERR_ABORTED: -3, ERR_CONNECTION_RESET: -101, ERR_CONNECTION_REFUSED: -102, ERR_NAME_NOT_RESOLVED: -105,
  ERR_CONNECTION_TIMED_OUT: -118, ERR_CERT_COMMON_NAME_INVALID: -200, ERR_CERT_DATE_INVALID: -201, ERR_CERT_AUTHORITY_INVALID: -202
} as const
const BY_CODE: Readonly<Record<string, number>> = {
  ECONNRESET: NET_ERRORS.ERR_CONNECTION_RESET, ECONNREFUSED: NET_ERRORS.ERR_CONNECTION_REFUSED, ENOTFOUND: NET_ERRORS.ERR_NAME_NOT_RESOLVED,
  EAI_AGAIN: NET_ERRORS.ERR_NAME_NOT_RESOLVED, ETIMEDOUT: NET_ERRORS.ERR_CONNECTION_TIMED_OUT,
  ERR_TLS_CERT_ALTNAME_INVALID: NET_ERRORS.ERR_CERT_COMMON_NAME_INVALID, CERT_HAS_EXPIRED: NET_ERRORS.ERR_CERT_DATE_INVALID,
  CERT_NOT_YET_VALID: NET_ERRORS.ERR_CERT_DATE_INVALID, DEPTH_ZERO_SELF_SIGNED_CERT: NET_ERRORS.ERR_CERT_AUTHORITY_INVALID,
  SELF_SIGNED_CERT_IN_CHAIN: NET_ERRORS.ERR_CERT_AUTHORITY_INVALID, UNABLE_TO_VERIFY_LEAF_SIGNATURE: NET_ERRORS.ERR_CERT_AUTHORITY_INVALID,
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: NET_ERRORS.ERR_CERT_AUTHORITY_INVALID
}

function errorNumber (error: unknown): number {
  const { code, name, message } = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>
  if (name === 'AbortError' || message === 'net::ERR_ABORTED') return NET_ERRORS.ERR_ABORTED
  return (typeof code === 'string' ? BY_CODE[code] : undefined) ?? NET_ERRORS.ERR_FAILED
}

interface Entry { time: string, type: number, source: { id: number, type: number, start_time: string }, phase: number, params?: Record<string, unknown> }

const numbered = (names: readonly string[]): Record<string, number> => Object.fromEntries(names.map((name, at) => [name, at]))

const constantsOf = (mode: CaptureMode, userAgent: string): Record<string, unknown> => ({
  logFormatVersion: 1,
  logEventTypes: numbered(EVENT_TYPES),
  logSourceType: numbered(SOURCE_TYPES),
  logEventPhase: { PHASE_NONE: PHASE.none, PHASE_BEGIN: PHASE.begin, PHASE_END: PHASE.end },
  logCaptureMode: mode === 'default' ? 'Default' : mode === 'includeSensitive' ? 'IncludeSensitive' : 'Everything',
  netError: { ...NET_ERRORS },
  loadFlag: {}, loadState: {}, certStatusFlag: {}, quicError: {}, addressFamily: {}, activeFieldTrialGroups: [],
  timeTickOffset: String(Math.round(performance.timeOrigin)),
  clientInfo: { name: 'Orivon', version: userAgent, cl: '', official: '', os_type: '', command_line: '' }
})

const BINARY = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))

export interface NetLog {
  readonly currentlyLogging: boolean
  startLogging: (path?: unknown, options?: { readonly captureMode?: unknown, readonly maxFileSize?: unknown }) => Promise<void>
  stopLogging: () => Promise<void>
}

/** One per `global`: the logs that are running there, and the wrappers that feed them while one is. */
interface Hub { readonly logs: Set<Recorder>, restore: Array<() => void> }
const hubs = new WeakMap<object, Hub>()

interface Recorder {
  readonly mode: CaptureMode
  readonly events: Entry[]
  nextId: () => number
}

const now = (): string => String(Math.round(performance.now()))

function add (log: Recorder, id: number, source: typeof SOURCE_TYPES[number], started: string, type: EventType, phase: number, params?: Record<string, unknown>, at: string = now()): void {
  log.events.push({ time: at, type: EVENT_TYPES.indexOf(type), source: { id, type: SOURCE_TYPES.indexOf(source), start_time: started }, phase, ...(params === undefined ? {} : { params }) })
}

function lines (log: Recorder, headers: HeaderPairs): string[] {
  return headers.map(([name, value]) => `${name}: ${log.mode === 'default' && PRIVATE.has(name.toLowerCase()) ? `[${value.length} bytes were stripped]` : value}`)
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** One request, told to every running log. */
function request (hub: Hub): RequestSeen {
  const open = [...hub.logs].map((log) => ({ log, id: log.nextId(), started: now() }))
  let done = false
  let answeredOnce = false
  // What was sent is written once the answer comes: Chromium writes none of it for a connection that is never made.
  let outgoing: { line: string, headers: HeaderPairs, at: string } | undefined
  const each = (run: (log: Recorder, id: number, started: string) => void): void => {
    for (const { log, id, started } of open) if (hub.logs.has(log)) run(log, id, started)
  }
  const emit = (type: EventType, phase: number, params?: (log: Recorder) => Record<string, unknown> | undefined, at?: string): void => {
    each((log, id, started) => { add(log, id, 'URL_REQUEST', started, type, phase, params?.(log), at) })
  }
  return {
    sent (method, url, headers) {
      emit('REQUEST_ALIVE', PHASE.begin, () => ({ priority: 'MEDIUM', url }))
      emit('URL_REQUEST_START_JOB', PHASE.begin, () => ({ url, method, load_flags: 0 }))
      let path = url
      try { const parsed = new URL(url); path = `${parsed.pathname}${parsed.search}` } catch {}
      outgoing = { line: `${method} ${path} HTTP/1.1\r\n`, headers, at: now() }
    },
    answered (status, statusText, httpVersion, headers) {
      answeredOnce = true
      const sent = outgoing
      if (sent !== undefined) {
        emit('HTTP_TRANSACTION_SEND_REQUEST', PHASE.begin, undefined, sent.at)
        emit('HTTP_TRANSACTION_SEND_REQUEST_HEADERS', PHASE.none, (log) => ({ line: sent.line, headers: lines(log, sent.headers) }), sent.at)
        emit('HTTP_TRANSACTION_SEND_REQUEST', PHASE.end, undefined, sent.at)
        emit('HTTP_TRANSACTION_READ_HEADERS', PHASE.begin, undefined, sent.at)
      }
      emit('HTTP_TRANSACTION_READ_RESPONSE_HEADERS', PHASE.none, (log) => ({ headers: [`HTTP/${httpVersion} ${status} ${statusText}`, ...lines(log, headers)] }))
      emit('HTTP_TRANSACTION_READ_HEADERS', PHASE.end)
      const location = headers.find(([name]) => name.toLowerCase() === 'location')?.[1]
      if (REDIRECTS.has(status) && location !== undefined) emit('URL_REQUEST_REDIRECTED', PHASE.none, () => ({ location }))
      emit('URL_REQUEST_START_JOB', PHASE.end)
    },
    body (bytes) {
      emit('URL_REQUEST_JOB_FILTERED_BYTES_READ', PHASE.none, (log) => ({ byte_count: bytes.length, ...(log.mode === 'everything' ? { bytes: BINARY(bytes) } : {}) }))
    },
    done (error) {
      if (done) return
      done = true
      const failed = error === undefined || error === null ? undefined : { net_error: errorNumber(error) }
      if (!answeredOnce) emit('URL_REQUEST_START_JOB', PHASE.end, () => failed)
      emit('REQUEST_ALIVE', PHASE.end, () => failed)
    }
  }
}

function observer (hub: Hub): NetObserver {
  return {
    request: () => request(hub),
    socket (host, port) {
      const open = [...hub.logs].map((log) => ({ log, id: log.nextId(), started: now() }))
      const emit = (type: EventType, phase: number, params?: Record<string, unknown>): void => {
        for (const { log, id, started } of open) if (hub.logs.has(log)) add(log, id, 'SOCKET', started, type, phase, params)
      }
      emit('SOCKET_ALIVE', PHASE.begin, { address: `${host}:${port}` })
      emit('TCP_CONNECT', PHASE.begin, { remote_address: `${host}:${port}` })
      return {
        connected: () => { emit('TCP_CONNECT', PHASE.end) },
        closed (error, received, sent) {
          emit('SOCKET_ALIVE', PHASE.end, { received_bytes: received, sent_bytes: sent, ...(error === null || error === undefined ? {} : { net_error: errorNumber(error) }) })
        }
      }
    }
  }
}

const pairs = (headers: Headers): Array<[string, string]> => [...headers]

/** Records what one realm's `fetch`, `XMLHttpRequest` and `WebSocket` ask for. Answers what puts them back. */
function wrapRealm (hub: Hub, realm: any): () => void {
  const undo: Array<() => void> = []
  const replace = (name: string, make: (own: any) => unknown): void => {
    const own = realm?.[name]
    if (typeof own !== 'function') return
    const made = make(own)
    realm[name] = made
    undo.push(() => { if (realm[name] === made) realm[name] = own })
  }
  const absolute = (address: unknown): string => {
    try { return new URL(String(address), realm.location?.href).href } catch { return String(address) }
  }
  replace('fetch', (own) => async function fetch (this: unknown, input: any, init?: any) {
    const seen = request(hub)
    const source = typeof input === 'object' && input !== null && 'url' in input ? input : undefined
    let headers: Array<[string, string]> = []
    try { headers = pairs(new (realm.Headers ?? Headers)(init?.headers ?? source?.headers)) } catch {}
    seen.sent(String(init?.method ?? source?.method ?? 'GET').toUpperCase(), absolute(source?.url ?? input), headers)
    try {
      const response = await own.call(realm, input, init)
      seen.answered(response.status, response.statusText, '1.1', pairs(response.headers))
      seen.done()
      return response
    } catch (error) {
      seen.done(error)
      throw error
    }
  })
  replace('XMLHttpRequest', (Own) => class XMLHttpRequest extends Own {
    #method = 'GET'
    #url = ''
    #headers: Array<[string, string]> = []
    open (method: string, url: string, ...rest: unknown[]): void {
      this.#method = String(method).toUpperCase()
      this.#url = absolute(url)
      this.#headers = []
      super.open(method, url, ...rest)
    }

    setRequestHeader (name: string, value: string): void {
      this.#headers.push([name, value])
      super.setRequestHeader(name, value)
    }

    send (body?: unknown): void {
      const seen = request(hub)
      seen.sent(this.#method, this.#url, this.#headers)
      this.addEventListener('loadend', () => {
        if (this.status !== 0) {
          const headers = String(this.getAllResponseHeaders()).trim().split(/\r?\n/).filter(Boolean)
            .map((line): [string, string] => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()])
          seen.answered(this.status, this.statusText, '1.1', headers)
          seen.done()
        } else seen.done(new Error('net::ERR_FAILED'))
      }, { once: true })
      super.send(body)
    }
  })
  replace('WebSocket', (Own) => class WebSocket extends Own {
    constructor (url: string, protocols?: string | string[]) {
      super(url, protocols)
      const seen = request(hub)
      seen.sent('GET', absolute(url), [['Upgrade', 'websocket']])
      this.addEventListener('open', () => { seen.answered(101, 'Switching Protocols', '1.1', []); seen.done() }, { once: true })
      this.addEventListener('close', () => { seen.done() }, { once: true })
    }
  })
  return () => { for (const each of undo.reverse()) each() }
}

/** The loads of a page that no wrapper sees (its scripts, images, styles), from their resource timing. */
function otherLoads (hub: Hub, log: Recorder, realms: unknown[], since: number): void {
  for (const realm of realms as any[]) {
    const entries: any[] = realm?.performance?.getEntriesByType?.('resource') ?? []
    for (const entry of entries) {
      if (entry.startTime < since || entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest') continue
      const id = log.nextId()
      const started = String(Math.round(entry.startTime))
      const status = entry.responseStatus || 200
      const event = (at: number, type: EventType, phase: number, params?: Record<string, unknown>): void => {
        log.events.push({ time: String(Math.round(at)), type: EVENT_TYPES.indexOf(type), source: { id, type: SOURCE_TYPES.indexOf('URL_REQUEST'), start_time: started }, phase, ...(params === undefined ? {} : { params }) })
      }
      event(entry.startTime, 'REQUEST_ALIVE', PHASE.begin, { url: entry.name })
      event(entry.startTime, 'URL_REQUEST_START_JOB', PHASE.begin, { url: entry.name, method: 'GET', load_flags: 0 })
      event(entry.responseStart || entry.startTime, 'HTTP_TRANSACTION_READ_RESPONSE_HEADERS', PHASE.none, { headers: [`HTTP/1.1 ${status}`] })
      event(entry.responseEnd, 'REQUEST_ALIVE', PHASE.end)
    }
  }
}

/** The words Electron refuses a path with. */
function notAPath (path: unknown): TypeError {
  if (path === '') return new TypeError('The first parameter must be a valid string')
  return new TypeError(`Error processing argument at index 0, conversion failure from ${path === undefined || path === null ? String(path) : ''}`)
}

/** A file that cannot be opened rejects with Chromium's name for why. */
function fileError (error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'ENOENT' || code === 'ENOTDIR') return new Error('FILE_ERROR_NOT_FOUND')
  if (code === 'EACCES' || code === 'EPERM') return new Error('FILE_ERROR_ACCESS_DENIED')
  return error
}

/** The text of the file, with the oldest events left out while it is over `limit` characters. */
export function netLogText (constants: object, events: readonly object[], limit?: number): string {
  const head = `{"constants":${JSON.stringify(constants)},\n"events": [\n`
  const tail = '],\n"polledData": {}}\n'
  const written = events.map((event) => JSON.stringify(event))
  let from = 0
  if (limit !== undefined) {
    let size = head.length + tail.length + written.reduce((sum, line) => sum + line.length + 2, 0)
    while (size > limit && from < written.length) size -= written[from++]!.length + 2
  }
  return head + written.slice(from).join(',\n') + (from < written.length ? '\n' : '') + tail
}

export function createNetLog (deps: NetLogDeps): NetLog {
  let running: { recorder: Recorder, path: string, since: number, limit: number | undefined, constants: object } | undefined
  let starting = false

  const hubOf = (): Hub => {
    let hub = hubs.get(deps.global)
    if (hub === undefined) { hub = { logs: new Set(), restore: [] }; hubs.set(deps.global, hub) }
    return hub
  }

  return {
    get currentlyLogging () { return running !== undefined },
    async startLogging (path, options) {
      if (typeof path !== 'string' || path === '') throw notAPath(path)
      const mode = options?.captureMode ?? 'default'
      if (mode !== 'default' && mode !== 'includeSensitive' && mode !== 'everything') throw new TypeError('Invalid value for captureMode')
      const size = options?.maxFileSize
      if (size !== undefined && typeof size !== 'number') throw new TypeError('Invalid value for maxFileSize')
      if (running !== undefined || starting) throw new TypeError('There is already a net log running')
      let ids = 0
      const recorder: Recorder = { mode, events: [], nextId: () => ++ids }
      const agent = (deps.global as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? ''
      const constants = constantsOf(mode, agent)
      starting = true
      // A path that cannot be written rejects here, as it does in Electron.
      try { await deps.write(path, netLogText(constants, [])) } catch (error) { throw fileError(error) } finally { starting = false }
      running = { recorder, path, constants, since: performance.now(), limit: typeof size === 'number' && size > 0 ? size : undefined }
      const hub = hubOf()
      hub.logs.add(recorder)
      if (hub.logs.size === 1) {
        const holder = deps.global as { [NET_OBSERVER]?: NetObserver }
        holder[NET_OBSERVER] = observer(hub)
        hub.restore = [() => { delete holder[NET_OBSERVER] }, ...deps.realms().map((realm) => wrapRealm(hub, realm))]
      }
    },
    async stopLogging () {
      if (running === undefined) throw new Error('No net log in progress')
      const { recorder, path, since, limit, constants } = running
      running = undefined
      const hub = hubOf()
      otherLoads(hub, recorder, deps.realms(), since)
      hub.logs.delete(recorder)
      if (hub.logs.size === 0) for (const each of hub.restore.splice(0)) each()
      await deps.write(path, netLogText(constants, recorder.events, limit))
    }
  }
}
