// `http.Agent` and `http.globalAgent`: the connection pool `ClientRequest` asks for a socket. Ported from Node 24.11.1's
// lib/_http_agent.js (MIT, Copyright Joyent, Inc. and other Node contributors), with the same members a subclass or a
// proxy agent overrides (addRequest, createSocket, createConnection, keepSocketAlive, reuseSocket, removeSocket) and the
// same three tables. https-agent.ts is `https`'s subclass.
//
// It is a function and not a `class`, as Node's is: a library may call it without `new`, or apply it to an object that
// inherits from it (`util.inherits` and `http.Agent.call(this, options)`).

import { EventEmitter } from 'events'
import { createConnection as netConnection } from '../net/net.js'
import { createConnectFactory, kAsyncReset, kDial, type NetDialFn } from '../net/socket.js'
import { connectTls } from '../net/tls.js'
import { AsyncResource } from '../polyfills/async-resource.js'
import { invalidArgType, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { isIP } from '../net/isip.js'
import { blockListOption, isBlocked } from '../net/block-list-option.js'
import { pinNames } from '../pin-names.js'
import { checkShouldUseProxy, kProxyConfig, parseProxyConfigFromEnv, type ProxyConfig } from './proxy.js'
import type { ClientRequest, RequestSocket } from './client.js'

export interface AgentOptions {
  keepAlive?: boolean
  keepAliveMsecs?: number
  maxSockets?: number
  maxTotalSockets?: number
  maxFreeSockets?: number
  scheduling?: 'fifo' | 'lifo'
  timeout?: number
  [key: string]: unknown
}

/** A request's connection options as the agent sees them: the request's, with the agent's over them. */
export type ConnectionOptions = Record<string, unknown> & { [kDial]?: NetDialFn, [kDefaultServername]?: boolean }
export type OnCreate = (error: Error | null | undefined, socket?: RequestSocket) => void

/** Where a request waits for a socket keeps what it asked for, and the async context it was made in. */
export const kRequestOptions: unique symbol = Symbol('requestOptions')
export const kRequestAsyncResource: unique symbol = Symbol('requestAsyncResource')
const kOnKeylog: unique symbol = Symbol('onkeylog')

export type WaitingRequest = ClientRequest & {
  [kRequestOptions]?: ConnectionOptions | undefined
  [kRequestAsyncResource]?: AsyncResource | null | undefined
}

export type PooledSocket = RequestSocket & {
  _httpMessage?: ClientRequest | null
  timeout?: number | undefined
  destroyed: boolean
  writable: boolean
  ref?: () => unknown
  unref?: () => unknown
}

export interface Agent extends EventEmitter {
  options: ConnectionOptions & AgentOptions
  defaultPort: number
  protocol: string
  keepAlive: boolean
  keepAliveMsecs: number
  maxSockets: number
  maxTotalSockets: number
  maxFreeSockets: number
  scheduling: 'fifo' | 'lifo'
  totalSocketCount: number
  agentKeepAliveTimeoutBuffer: number
  requests: Record<string, WaitingRequest[]>
  sockets: Record<string, PooledSocket[]>
  freeSockets: Record<string, PooledSocket[]>
  [kProxyConfig]?: ProxyConfig | null
  [kOnKeylog]?: (this: PooledSocket, keylog: unknown) => void
  createConnection(options: ConnectionOptions, callback?: OnCreate): RequestSocket | null | undefined
  createSocket(request: ClientRequest, options: ConnectionOptions, callback: OnCreate): void
  getName(options?: ConnectionOptions): string
  addRequest(request: ClientRequest, options: ConnectionOptions | string, port?: number, localAddress?: string): void
  removeSocket(socket: PooledSocket, options: ConnectionOptions): void
  keepSocketAlive(socket: PooledSocket): boolean
  reuseSocket(socket: PooledSocket, request: ClientRequest): void
  destroy(): void
}

export interface AgentConstructor {
  new (options?: AgentOptions): Agent
  (options?: AgentOptions): Agent
  prototype: Agent
  defaultMaxSockets: number
}

function freeSocketErrorListener (this: PooledSocket): void {
  this.destroy()
  this.emit('agentRemove')
}

/** An error on a socket nothing is using: the socket goes, and leaves the pool. */
export { freeSocketErrorListener }

function validateAtLeastOne (value: unknown, name: string): void {
  if (typeof value !== 'number') throw invalidArgType(name, 'of type number', value)
  if (Number.isNaN(value) || value < 1) throw outOfRangeError(name, '>= 1', value)
}

function once<A extends unknown[]> (run: (...args: A) => void): (...args: A) => void {
  let done = false
  return (...args: A) => {
    if (done) return
    done = true
    run(...args)
  }
}

function init (this: Agent, options?: AgentOptions): Agent | undefined {
  if (!(this instanceof (Agent as unknown as new () => Agent))) return new Agent(options)
  ;(EventEmitter as unknown as (this: unknown) => void).call(this)

  this.options = { __proto__: null, ...options } as ConnectionOptions & AgentOptions
  this.defaultPort = (this.options.defaultPort as number | undefined) || 80
  this.protocol = (this.options.protocol as string | undefined) || 'http:'
  if (this.options.noDelay === undefined) this.options.noDelay = true
  // So net does not take the request's path for a local endpoint.
  this.options.path = null
  this.requests = Object.create(null) as Record<string, WaitingRequest[]>
  this.sockets = Object.create(null) as Record<string, PooledSocket[]>
  this.freeSockets = Object.create(null) as Record<string, PooledSocket[]>
  this.keepAliveMsecs = this.options.keepAliveMsecs || 1000
  this.keepAlive = this.options.keepAlive || false
  this.maxSockets = this.options.maxSockets || Agent.defaultMaxSockets
  this.maxFreeSockets = this.options.maxFreeSockets || 256
  this.scheduling = this.options.scheduling || 'lifo'
  this.maxTotalSockets = this.options.maxTotalSockets as number
  this.totalSocketCount = 0

  const buffer = this.options.agentKeepAliveTimeoutBuffer
  this.agentKeepAliveTimeoutBuffer = typeof buffer === 'number' && buffer >= 0 && Number.isFinite(buffer) ? buffer : 1000

  const proxyEnv = this.options.proxyEnv
  if (typeof proxyEnv === 'object' && proxyEnv !== null) {
    this[kProxyConfig] = parseProxyConfigFromEnv(proxyEnv as Record<string, string | undefined>, this.protocol)
  }

  if (this.scheduling !== 'fifo' && this.scheduling !== 'lifo') {
    throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'scheduling' must be one of: 'fifo', 'lifo'. Received '${String(this.scheduling)}'`)
  }
  if (this.maxTotalSockets !== undefined) validateAtLeastOne(this.maxTotalSockets, 'maxTotalSockets')
  else this.maxTotalSockets = Infinity

  this.on('free', (socket: PooledSocket, forOptions: ConnectionOptions) => { freed(this, socket, forOptions) })
  // 'keylog' events are only listened for once somebody asks.
  this.on('newListener', maybeEnableKeylog)
  return undefined
}

/** For the request that was waiting: `reuseSocket` does the same for one that takes a free connection. */
function asyncReset (socket: PooledSocket): void {
  ;(socket as { [kAsyncReset]?: () => void })[kAsyncReset]?.()
}

/**
 * Whether the `blockList` of the request these are the options of holds the address `socket` is connected to: the list
 * is checked at a dial, so such a socket is closed rather than handed to it. `https` takes no list, as Node's.
 */
function barred (agent: Agent, socket: PooledSocket, options: ConnectionOptions | undefined): boolean {
  if (options === undefined || agent.protocol === 'https:') return false
  const screen = blockListOption(options as { readonly blockList?: unknown })
  const address = (socket as { remoteAddress?: unknown }).remoteAddress
  return screen !== undefined && typeof address === 'string' && isBlocked(screen, address, isIP(address))
}

/** A socket has finished a request: the next one waiting for this origin takes it, else it is kept or closed. */
function freed (agent: Agent, socket: PooledSocket, options: ConnectionOptions): void {
  const name = agent.getName(options)
  if (!socket.writable) { socket.destroy(); return }

  const requests = agent.requests[name]
  if (requests?.length) {
    // Its close opens another for the one waiting.
    if (barred(agent, socket, requests[0]?.[kRequestOptions])) { socket.destroy(); return }
    const request = requests.shift() as WaitingRequest
    const context = request[kRequestAsyncResource]
    if (context) {
      context.runInAsyncScope(() => { asyncReset(socket); setRequestSocket(agent, request, socket) })
      request[kRequestAsyncResource] = null
    } else {
      asyncReset(socket)
      setRequestSocket(agent, request, socket)
    }
    if (requests.length === 0) delete agent.requests[name]
    return
  }

  const request = socket._httpMessage as (ClientRequest & { shouldKeepAlive: boolean }) | null | undefined
  if (!request || !request.shouldKeepAlive || !agent.keepAlive) { socket.destroy(); return }

  const freeSockets = agent.freeSockets[name] ?? []
  const count = freeSockets.length + (agent.sockets[name]?.length ?? 0)
  if (agent.totalSocketCount > agent.maxTotalSockets || count > agent.maxSockets || freeSockets.length >= agent.maxFreeSockets || !agent.keepSocketAlive(socket)) {
    socket.destroy()
    return
  }
  agent.freeSockets[name] = freeSockets
  socket._httpMessage = null
  agent.removeSocket(socket, options)
  socket.once('error', freeSocketErrorListener)
  freeSockets.push(socket)
}

function maybeEnableKeylog (this: Agent, eventName: string): void {
  if (eventName !== 'keylog') return
  this.removeListener('newListener', maybeEnableKeylog)
  const agent = this
  this[kOnKeylog] = function onkeylog (this: PooledSocket, keylog: unknown) { agent.emit('keylog', keylog, this) }
  for (const sockets of Object.values(this.sockets)) {
    ;(sockets as unknown as PooledSocket).on('keylog', this[kOnKeylog] as (keylog: unknown) => void)
  }
}

export const Agent = function Agent (this: Agent, options?: AgentOptions) {
  return init.call(this, options)
} as unknown as AgentConstructor

Object.setPrototypeOf(Agent.prototype, EventEmitter.prototype)
Object.setPrototypeOf(Agent, EventEmitter)
Agent.defaultMaxSockets = Infinity

const proto = Agent.prototype

/** The connection for one request: `net.createConnection`, or the proxy `proxyEnv` names. */
proto.createConnection = function createConnection (this: Agent, options: ConnectionOptions, callback?: OnCreate): RequestSocket {
  const config = this[kProxyConfig]
  const dial = options[kDial]
  const connect = dial === undefined ? netConnection : createConnectFactory(dial)
  if (!config || !checkShouldUseProxy(config, options)) return connect(options, callback as unknown as () => void) as unknown as RequestSocket
  const onConnect = callback as unknown as () => void
  if (config.protocol === 'https:') return connectTls({ ...config.proxyConnectionOptions }, onConnect) as unknown as RequestSocket
  return connect({ ...config.proxyConnectionOptions }, onConnect) as unknown as RequestSocket
}

proto.getName = function getName (this: Agent, options: ConnectionOptions = {}): string {
  let name = String(options.host || 'localhost')
  name += ':'
  if (options.port) name += String(options.port)
  name += ':'
  if (options.localAddress) name += String(options.localAddress)
  if (options.family === 4 || options.family === 6) name += `:${options.family}`
  if (options.socketPath) name += `:${String(options.socketPath)}`
  return name
}

/** Marks a `servername` the agent filled in itself, apart from one the app wrote. */
export const kDefaultServername: unique symbol = Symbol('kDefaultServername')

function calculateServerName (options: ConnectionOptions, request: ClientRequest): string {
  let servername = options.host as string
  const hostHeader = request.getHeader('host')
  if (hostHeader) {
    if (typeof hostHeader !== 'string') throw invalidArgType('options.headers.host', 'of type string', hostHeader)
    if (hostHeader[0] === '[') {
      const index = hostHeader.indexOf(']')
      servername = index === -1 ? hostHeader : hostHeader.substring(1, index)
    } else {
      servername = hostHeader.split(':', 1)[0] as string
    }
  }
  // An address is never an SNI name.
  return isIP(servername) === 0 ? servername : ''
}

function normalizeServerName (options: ConnectionOptions, request: ClientRequest): void {
  if (options.servername || options.servername === '') return
  options.servername = calculateServerName(options, request)
  options[kDefaultServername] = true
}

export function setRequestSocket (agent: Agent, request: ClientRequest, socket: PooledSocket): void {
  request.onSocket(socket)
  const agentTimeout = agent.options.timeout || 0
  const { timeout } = request as ClientRequest & { timeout?: number }
  if (timeout === undefined || timeout === agentTimeout) return
  socket.setTimeout?.(timeout)
}

proto.addRequest = function addRequest (this: Agent, request: ClientRequest, options: ConnectionOptions | string, port?: number, localAddress?: string): void {
  // The legacy form: addRequest(request, host, port, localAddress).
  if (typeof options === 'string') options = { host: options, port, localAddress }
  options = { __proto__: null, ...options, ...this.options } as ConnectionOptions
  if (options.socketPath) options.path = options.socketPath
  normalizeServerName(options, request)

  const name = this.getName(options)
  this.sockets[name] ||= []

  const freeSockets = this.freeSockets[name]
  let socket: PooledSocket | undefined
  if (freeSockets) {
    // A socket destroyed while it waited is dropped wherever it sits: its 'close' has not yet removed it.
    for (let at = freeSockets.length - 1; at >= 0; at--) {
      const free = freeSockets[at] as PooledSocket
      if (barred(this, free, options)) free.destroy()
      if (free.destroyed) freeSockets.splice(at, 1)
    }
    socket = this.scheduling === 'fifo' ? freeSockets.shift() : freeSockets.pop()
    if (!freeSockets.length) delete this.freeSockets[name]
  }
  const count = (freeSockets?.length ?? 0) + (this.sockets[name] as PooledSocket[]).length

  if (socket) {
    this.reuseSocket(socket, request)
    setRequestSocket(this, request, socket)
    ;(this.sockets[name] as PooledSocket[]).push(socket)
  } else if (count < this.maxSockets && this.totalSocketCount < this.maxTotalSockets) {
    this.createSocket(request, options, (error, created) => {
      if (error) {
        request.onSocket(created, error)
        return
      }
      setRequestSocket(this, request, created as PooledSocket)
    })
  } else {
    this.requests[name] ||= []
    const waiting = request as WaitingRequest
    waiting[kRequestOptions] = options
    waiting[kRequestAsyncResource] = new AsyncResource('QueuedRequest')
    ;(this.requests[name] as WaitingRequest[]).push(waiting)
  }
}

proto.createSocket = function createSocket (this: Agent, request: ClientRequest, options: ConnectionOptions, callback: OnCreate): void {
  options = { __proto__: null, ...options, ...this.options } as ConnectionOptions
  if (options.socketPath) options.path = options.socketPath
  normalizeServerName(options, request)

  const timeout = (request as ClientRequest & { timeout?: number }).timeout || this.options.timeout || undefined
  if (timeout) options.timeout = timeout

  const name = this.getName(options)
  options._agentKey = name
  options.encoding = null

  const oncreate = once((error: Error | null | undefined, socket?: RequestSocket) => {
    if (error) { callback(error); return }
    const pooled = socket as PooledSocket
    this.sockets[name] ||= []
    ;(this.sockets[name] as PooledSocket[]).push(pooled)
    this.totalSocketCount++
    installListeners(this, pooled, options)
    callback(null, pooled)
  })
  if (this.keepAlive) {
    options.keepAlive = this.keepAlive
    options.keepAliveInitialDelay = this.keepAliveMsecs
  }
  const created = this.createConnection(options, oncreate)
  if (created) oncreate(null, created)
}

function installListeners (agent: Agent, socket: PooledSocket, options: ConnectionOptions): void {
  const onFree = (): void => { agent.emit('free', socket, options) }
  // The one place a socket leaves the pool: every socket error ends in a 'close' too.
  const onClose = (): void => {
    agent.totalSocketCount--
    agent.removeSocket(socket, options)
  }
  const onTimeout = (): void => {
    if (Object.values(agent.freeSockets).some((sockets) => sockets.includes(socket))) socket.destroy()
  }
  // For a socket an 'upgrade' takes for good.
  const onRemove = (): void => {
    agent.totalSocketCount--
    agent.removeSocket(socket, options)
    socket.removeListener('close', onClose)
    socket.removeListener('free', onFree)
    socket.removeListener('timeout', onTimeout)
    socket.removeListener('agentRemove', onRemove)
  }
  socket.on('free', onFree)
  socket.on('close', onClose)
  socket.on('timeout', onTimeout)
  socket.on('agentRemove', onRemove)
  const onKeylog = agent[kOnKeylog]
  if (onKeylog) socket.on('keylog', onKeylog)
}

proto.removeSocket = function removeSocket (this: Agent, socket: PooledSocket, options: ConnectionOptions): void {
  const name = this.getName(options)
  const tables = [this.sockets]
  if (!socket.writable) tables.push(this.freeSockets)
  for (const table of tables) {
    const sockets = table[name]
    if (!sockets) continue
    const index = sockets.indexOf(socket)
    if (index === -1) continue
    sockets.splice(index, 1)
    if (sockets.length === 0) delete table[name]
  }

  let request: WaitingRequest | undefined
  let forOptions: ConnectionOptions | undefined = options
  if (this.requests[name]?.length) {
    request = this.requests[name][0]
    // Its own options: a `blockList` is no part of the name, and the new socket's dial is checked against it.
    forOptions = request?.[kRequestOptions] ?? options
  } else {
    for (const origin of Object.keys(this.requests)) {
      if (this.sockets[origin]?.length) break
      request = (this.requests[origin] as WaitingRequest[])[0]
      forOptions = request?.[kRequestOptions]
      break
    }
  }
  if (!request || !forOptions) return
  const waiting = request
  waiting[kRequestOptions] = undefined
  this.createSocket(waiting, forOptions, (error, created) => {
    if (error) { waiting.onSocket(undefined, error); return }
    created?.emit('free')
  })
}

proto.keepSocketAlive = function keepSocketAlive (this: Agent, socket: PooledSocket): boolean {
  socket.setKeepAlive?.(true, this.keepAliveMsecs)
  socket.unref?.()

  let agentTimeout = this.options.timeout || 0
  let keep = true
  const response = (socket._httpMessage as { res?: { headers: Record<string, unknown> } | null } | null | undefined)?.res
  if (response) {
    const header = response.headers['keep-alive']
    const hint = typeof header === 'string' ? /^timeout=(\d+)/.exec(header)?.[1] : undefined
    if (hint) {
      // Expire before the server's own timeout, so a request is not written to a socket it is closing.
      const serverTimeout = Math.max(0, Number.parseInt(hint, 10) * 1000 - this.agentKeepAliveTimeoutBuffer)
      if (serverTimeout === 0) keep = false
      else if (serverTimeout < agentTimeout) agentTimeout = serverTimeout
    }
  }
  if (socket.timeout !== agentTimeout) socket.setTimeout?.(agentTimeout)
  return keep
}

proto.reuseSocket = function reuseSocket (this: Agent, socket: PooledSocket, request: ClientRequest): void {
  socket.removeListener('error', freeSocketErrorListener)
  ;(request as ClientRequest & { reusedSocket: boolean }).reusedSocket = true
  socket.ref?.()
  ;(socket as PooledSocket & { [kAsyncReset]?: () => void })[kAsyncReset]?.()
}

proto.destroy = function destroy (this: Agent): void {
  for (const table of [this.freeSockets, this.sockets]) {
    for (const name of Object.keys(table)) {
      for (const socket of table[name] as PooledSocket[]) socket.destroy()
    }
  }
}

Object.defineProperty(Agent, 'name', { value: 'Agent' })
// A minified bundle drops a function expression's name, and a bundle renames one that collides, so each is pinned.
pinNames({ Agent }, {
  'Agent#addRequest': 'addRequest',
  'Agent#createConnection': 'createConnection',
  'Agent#createSocket': 'createSocket',
  'Agent#destroy': 'destroy',
  'Agent#getName': 'getName',
  'Agent#keepSocketAlive': 'keepSocketAlive',
  'Agent#removeSocket': 'removeSocket',
  'Agent#reuseSocket': 'reuseSocket'
})

export const globalAgent: Agent = new Agent({ keepAlive: true, scheduling: 'lifo', timeout: 5000 })
