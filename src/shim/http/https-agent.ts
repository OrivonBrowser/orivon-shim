// `https.Agent` and `https.globalAgent`. Ported from Node 24.11.1's lib/https.js (MIT, Copyright Joyent, Inc. and other
// Node contributors): the pool of http's `Agent`, keyed by the TLS options too, whose connections are `tls.connect`'s.
// The browser makes the TLS connection unless an option needs the shim's engine (see ../net/tls.ts). The session cache
// holds what a socket announces with 'session', which only an engine socket does.

import { Agent, kDefaultServername, type AgentConstructor, type AgentOptions, type ConnectionOptions, type OnCreate } from './agent.js'
import { pinNames } from '../pin-names.js'
import { connectTls } from '../net/tls.js'
import { kOwnListener } from '../net/tls-marks.js'
import { connectNeedsEngine } from '../tls-engine/route.js'
import { kDial, type NetDialFn } from '../net/socket.js'
import { checkShouldUseProxy, kProxyConfig } from './proxy.js'
import { isIP } from '../net/isip.js'
import { checkServerIdentity } from '../net/tls-identity.js'
import { openTunnel } from './proxy-tunnel.js'
import type { RequestSocket } from './client.js'

export interface HttpsAgent extends Agent {
  maxCachedSessions: number
  _sessionCache: { map: Record<string, unknown>, list: string[] }
  _getSession(key: string): unknown
  _cacheSession(key: string, session: unknown): void
  _evictSession(key: string): void
}

export interface HttpsAgentConstructor extends AgentConstructor {
  new (options?: AgentOptions): HttpsAgent
  (options?: AgentOptions): HttpsAgent
  prototype: HttpsAgent
}

function init (this: HttpsAgent, options?: AgentOptions): HttpsAgent | undefined {
  if (!(this instanceof (HttpsAgent as unknown as new () => HttpsAgent))) return new HttpsAgent(options)
  const merged = { __proto__: null, ...options } as AgentOptions
  merged.defaultPort ??= 443
  merged.protocol ??= 'https:'
  ;(Agent as unknown as (this: unknown, options: AgentOptions) => void).call(this, merged)
  this.maxCachedSessions = this.options.maxCachedSessions as number
  if (this.maxCachedSessions === undefined) this.maxCachedSessions = 100
  this._sessionCache = { map: {}, list: [] }
  return undefined
}

export const HttpsAgent = function Agent (this: HttpsAgent, options?: AgentOptions) {
  return init.call(this, options)
} as unknown as HttpsAgentConstructor

Object.setPrototypeOf(HttpsAgent.prototype, Agent.prototype)
Object.setPrototypeOf(HttpsAgent, Agent)

/** Node's `createConnection(options[, cb])` and `(port, host, options[, cb])`. */
function connectionArgs (args: readonly unknown[]): { options: ConnectionOptions, callback: OnCreate | undefined } {
  let options: ConnectionOptions
  if (args[0] !== null && typeof args[0] === 'object') options = args[0] as ConnectionOptions
  else if (args[1] !== null && typeof args[1] === 'object') options = { ...args[1] as ConnectionOptions }
  else if (args[2] === null || typeof args[2] !== 'object') options = {}
  else options = { ...args[2] as ConnectionOptions }
  if (typeof args[0] === 'number') options.port = args[0]
  if (typeof args[1] === 'string') options.host = args[1]
  const last = args[args.length - 1]
  return { options, callback: typeof last === 'function' ? last as OnCreate : undefined }
}

const proto = HttpsAgent.prototype

proto.createConnection = function createConnection (this: HttpsAgent, ...args: unknown[]): RequestSocket | undefined {
  let { options, callback } = connectionArgs(args)
  const key = options._agentKey as string | undefined
  if (key) {
    const session = this._getSession(key)
    if (session) options = { session, ...options }
  }

  const { path: _path, socketPath, [kDial]: dial, [kDefaultServername]: defaulted, ...rest } = options
  const tls: Record<string, unknown> = { ...rest, ...(dial === undefined ? {} : { [kDial]: dial as NetDialFn }) }
  // A `socketPath` is where Node would connect: the TLS socket refuses it, and the request never goes to the host instead.
  if (socketPath) tls.path = socketPath
  const config = this[kProxyConfig]
  if ((options.protocol ?? this.protocol) === 'https:' && config && checkShouldUseProxy(config, options)) {
    openTunnel(config, options, tls, this.keepAlive, (error, tunnelled) => { callback?.(error, tunnelled) })
    return undefined
  }

  // The browser sends the dialled name as SNI by itself, and none for an address, so a name the agent filled in is left
  // out there. The shim's engine sends only what it is given, and a name the app wrote is always passed on.
  const { host, servername } = tls as { host?: string, servername?: string }
  if (servername === '') {
    if (isIP(host ?? '') !== 0) delete tls.servername
  } else if (defaulted === true && servername?.toLowerCase() === host?.toLowerCase() && !connectNeedsEngine(tls)) {
    delete tls.servername
  }
  const socket = connectTls(tls, callback as unknown as () => void) as unknown as RequestSocket

  if (key) {
    const cache = Object.assign((session: unknown) => { this._cacheSession(key, session) }, { [kOwnListener]: true })
    socket.on('session', cache)
    socket.once('close', (failed: unknown) => { if (failed) this._evictSession(key) })
  }
  return socket
}

/** The options that change which TLS connection a request may share, in the order Node writes them. */
const NAME_PARTS: ReadonlyArray<readonly [string, 'truthy' | 'defined' | 'json' | 'servername']> = [
  ['ca', 'truthy'], ['cert', 'truthy'], ['clientCertEngine', 'truthy'], ['ciphers', 'truthy'], ['key', 'truthy'], ['pfx', 'truthy'],
  ['rejectUnauthorized', 'defined'], ['servername', 'servername'], ['minVersion', 'truthy'], ['maxVersion', 'truthy'],
  ['secureProtocol', 'truthy'], ['crl', 'truthy'], ['honorCipherOrder', 'defined'], ['ecdhCurve', 'truthy'], ['dhparam', 'truthy'],
  ['secureOptions', 'defined'], ['sessionIdContext', 'truthy'], ['sigalgs', 'json'], ['privateKeyIdentifier', 'truthy'], ['privateKeyEngine', 'truthy']
]

/**
 * A `key` or `pfx` as the name holds it: the object form, `{ buf or pem, passphrase }`, by what is in it, where its own
 * text is `[object Object]` for every one, which would give two identities one connection.
 */
function identity (value: unknown): string {
  if (Array.isArray(value)) return value.map(identity).join(',')
  if (typeof value !== 'object' || value === null) return String(value)
  const { buf, pem, passphrase } = value as { buf?: unknown, pem?: unknown, passphrase?: unknown }
  if (buf === undefined && pem === undefined) return String(value)
  return JSON.stringify([String(buf ?? pem), passphrase ?? null])
}

/** A number for each object a connection is checked with, which has no content to name it by. */
const numbers = new WeakMap<object, number>()
let numbered = 0
function numberOf (value: unknown): string {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') return ''
  let number = numbers.get(value as object)
  if (number === undefined) numbers.set(value as object, number = ++numbered)
  return String(number)
}

proto.getName = function getName (this: HttpsAgent, options: ConnectionOptions = {}): string {
  let name = Agent.prototype.getName.call(this, options)
  for (const [field, kind] of NAME_PARTS) {
    name += ':'
    const value = options[field]
    if (kind === 'defined') { if (value !== undefined) name += String(value) } else if (kind === 'servername') { if (value && value !== options.host) name += String(value) } else if (kind === 'json') { if (value) name += JSON.stringify(value) } else if (value) name += identity(value)
  }
  // Beyond Node's name: a connection or a session accepted under one check is not handed to a request with another.
  const { checkServerIdentity: check, secureContext } = options as { checkServerIdentity?: unknown, secureContext?: unknown }
  if (check !== undefined && check !== checkServerIdentity) name += `:check=${numberOf(check)}`
  if (secureContext !== undefined) name += `:context=${numberOf(secureContext)}`
  // Set by the Electron half on a request Chromium would make there (`app.importCertificate`): its connections are kept
  // apart from Node's own, which present no imported certificate.
  if ((options as { [key: symbol]: unknown })[Symbol.for('orivon.tls.chromiumRequest')] === true) name += ':chromium'
  return name
}

proto._getSession = function _getSession (this: HttpsAgent, key: string): unknown {
  return this._sessionCache.map[key]
}

proto._cacheSession = function _cacheSession (this: HttpsAgent, key: string, session: unknown): void {
  if (this.maxCachedSessions === 0) return
  if (this._sessionCache.map[key]) { this._sessionCache.map[key] = session; return }
  if (this._sessionCache.list.length >= this.maxCachedSessions) {
    const oldest = this._sessionCache.list.shift() as string
    delete this._sessionCache.map[oldest]
  }
  this._sessionCache.list.push(key)
  this._sessionCache.map[key] = session
}

proto._evictSession = function _evictSession (this: HttpsAgent, key: string): void {
  const index = this._sessionCache.list.indexOf(key)
  if (index === -1) return
  this._sessionCache.list.splice(index, 1)
  delete this._sessionCache.map[key]
}

Object.defineProperty(HttpsAgent, 'name', { value: 'Agent' })
// A minified bundle drops a function expression's name, and a bundle renames one that collides, so each is pinned.
pinNames({ HttpsAgent }, {
  'HttpsAgent#_cacheSession': '_cacheSession',
  'HttpsAgent#_evictSession': '_evictSession',
  'HttpsAgent#_getSession': '_getSession',
  'HttpsAgent#createConnection': 'createConnection',
  'HttpsAgent#getName': 'getName'
})

export const httpsGlobalAgent: HttpsAgent = new HttpsAgent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 })
