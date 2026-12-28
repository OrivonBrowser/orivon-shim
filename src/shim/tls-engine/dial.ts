// The handshake of a TLSSocket that runs on the engine: a client over a connection the shim dials itself or over
// the socket it wraps, or a server over an accepted one. The checks a client makes are Node's `onConnectSecure`,
// against the shim's own root certificates or the caller's `ca`; a server's are `onServerSocketSecure`.

import { Buffer } from 'buffer'
import type { TcpSocket } from '../../contracts/handles.js'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { getOrivon } from '../orivon-global.js'
import { retryLimitedListen } from '../limit-retry.js'
import { dialFrom, type LocalEnd } from '../net/local-end.js'
import { refusedConnect } from '../net/refused.js'
import { alpnEntries } from '../net/tls-options.js'
import { verificationError } from '../net/tls-verify-errors.js'
import { checkServerIdentity } from '../net/tls-identity.js'
import { isIP } from '../net/isip.js'
import { TlsConnection, type ClientHello, type VerifyMode } from './connection.js'
import { engineContext } from './context.js'
import { loadTlsEngine } from './engine.js'
import { handleTransport, streamTransport, type DuplexLike, type Transport } from './transport.js'
import type { EngineSocket } from './socket-state.js'

/** What a server asks of its client, as Node's `requestCert` and `rejectUnauthorized` say. */
function serverVerifyMode (options: Record<string, unknown>): VerifyMode {
  if (options.requestCert !== true) return 0
  return options.rejectUnauthorized === false ? 1 : 2
}

/** What the dial tells the TLSSocket about the peer, as the browser's handshake tells it for its own. */
export interface EngineVerdict {
  readonly authorized: boolean
  readonly authorizationError: string | null
  /** The error a failed verification destroys the socket with. */
  readonly error: Error | undefined
  readonly alpnProtocol: string | false
  readonly servername: string | false
}

export interface EngineDialResult {
  readonly handle: TcpSocket
  readonly verdict: EngineVerdict
}

export interface EngineDialRequest {
  readonly options: Record<string, unknown>
  readonly secureContext: unknown
  readonly state: EngineSocket
  /** The socket to upgrade; absent, the shim dials `host` and `port` with `orivon.net.connect`. */
  readonly wrapped: DuplexLike | undefined
  readonly host: string
  readonly port: number
  readonly signal: AbortSignal | undefined
  /** The end of its own the connect asked for (../net/local-end.ts). */
  readonly from?: LocalEnd | undefined
  /** Whether the app listens for an event on the socket, or on the server that made it. */
  readonly listening: (event: 'keylog' | 'OCSPResponse' | 'session') => boolean
  readonly emit: (event: string, ...args: unknown[]) => void
  /** Node's `ERR_TLS_...` for a server's handshake that fails is the server's, not the socket's. */
  readonly server: ServerSide | undefined
  /** The TLSSocket itself, the receiver of a server's callbacks, as in Node. */
  readonly socket: object
  /** `addContext`'s list of the server: the context of the name a client asked for. */
  readonly contextFor?: ((servername: string) => unknown) | undefined
}

/** The server a server-side TLSSocket came from, for its events. */
export interface ServerSide {
  listenerCount: (event: string) => number
  emit: (event: string, ...args: unknown[]) => boolean
}

/** A plain dial that failed, apart from a handshake that did: the socket words it as `net` would. */
export class DialFailure extends Error {
  constructor (readonly error: unknown) { super('the connection could not be made') }
}

/** `ALPNProtocols` in wire format. A name that comes as bytes goes as those bytes, whatever text they are. */
function toWire (protocols: unknown): Uint8Array | undefined {
  let parts: Uint8Array[]
  if (protocols instanceof Uint8Array) parts = alpnEntries(protocols).map((entry) => entry.name)
  else if (Array.isArray(protocols)) {
    const encoder = new TextEncoder()
    parts = protocols.flatMap((entry) => typeof entry === 'string' ? [encoder.encode(entry)] : entry instanceof Uint8Array ? [entry] : [])
  } else return undefined
  if (parts.length === 0) return undefined
  const out = new Uint8Array(parts.reduce((total, part) => total + 1 + part.length, 0))
  let at = 0
  for (const part of parts) {
    out[at++] = part.length
    out.set(part, at)
    at += part.length
  }
  return out
}

function bufferOf (value: unknown, name: string): Buffer {
  if (!ArrayBuffer.isView(value)) throw invalidArgType(name, 'an instance of Buffer, TypedArray, or DataView', value)
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
}

async function dialTransport (request: EngineDialRequest): Promise<Transport> {
  if (request.wrapped !== undefined) return streamTransport(request.wrapped)
  const { host, port, signal } = request
  try {
    const handle = await dialFrom(async (opts) => await retryLimitedListen(async () => await getOrivon().net.connect(opts)), { host, port, ...(signal === undefined ? {} : { signal }) }, request.from)
    return handleTransport(handle)
  } catch (error) {
    // The permission this call needs is the plain connection's.
    throw new DialFailure(refusedConnect(error, host, port, false) ?? error)
  }
}

function configureClient (conn: TlsConnection, request: EngineDialRequest): void {
  const { options } = request
  const servername = options.servername
  if (typeof servername === 'string' && servername !== '' && isIP(servername) === 0) {
    conn.engine.withString(servername, (pointer) => conn.call('conn_set_name', pointer))
  }
  const alpn = toWire(options.ALPNProtocols)
  if (alpn !== undefined) conn.give('conn_set_alpn', alpn)
  const session = request.state.pending.session ?? (options.session ? bufferOf(options.session, 'options.session') : undefined)
  if (session !== undefined) conn.give('conn_set_session', session)
  if (options.requestOCSP === true) conn.call('conn_request_ocsp')
  const psk = options.pskCallback
  if (psk !== undefined && psk !== null) {
    if (typeof psk !== 'function') throw invalidArgType('pskCallback', 'of type function', psk)
    conn.callbacks.pskClient = (hint) => {
      const answer = (psk as (hint: string | null) => unknown)(hint)
      if (answer === undefined || answer === null) return null
      if (typeof answer !== 'object') throw invalidArgType('pskCallbackResult', 'of type object', answer)
      const { psk: key, identity } = answer as { psk?: unknown, identity?: unknown }
      if (typeof identity !== 'string') throw invalidArgType('pskCallbackResult.identity', 'of type string', identity)
      return { identity, psk: bufferOf(key, 'pskCallbackResult.psk') }
    }
    conn.call('conn_psk', 0)
  }
}

/** The `ALPNCallback` of a server: Node's arguments, and its errors for an answer it did not offer. */
function alpnChooser (callback: (info: { servername: string | false, protocols: string[] }) => unknown, servername: () => string | false): (offered: Uint8Array) => number {
  return (offered) => {
    // As Node, a name is one character per byte, read as ASCII; its offset is the client's list's own.
    const entries = alpnEntries(offered).map(({ at, name }) => ({ at, name: Buffer.from(name).toString('ascii') }))
    const protocols = entries.map((entry) => entry.name)
    const chosen = callback({ servername: servername(), protocols })
    if (chosen === undefined) return -1
    const found = entries.find((entry) => entry.name === chosen)
    if (found === undefined) {
      throw codedError(Error, 'ERR_TLS_ALPN_CALLBACK_INVALID_RESULT',
        `ALPN callback returned a value (${String(chosen)}) that did not match any of the client's offered protocols (${protocols.join(', ')})`)
    }
    return found.at
  }
}

/** What happens between the client's hello and the server's answer: the name's context, a stored session, an OCSP response. */
function clientHelloHook (conn: TlsConnection, request: EngineDialRequest, server: ServerSide | undefined): (hello: ClientHello) => Promise<void> {
  const { options } = request
  const sni = options.SNICallback as ((name: string, done: (error: unknown, context?: unknown) => void) => void) | undefined
  if (sni !== undefined && typeof sni !== 'function') throw invalidArgType('options.SNICallback', 'of type function', sni)
  return async (hello) => {
    const engine = conn.engine
    const use = (context: unknown): void => {
      const holder = typeof context === 'object' && context !== null && 'context' in context ? context : undefined
      if (holder === undefined) return
      const handle = engineContext(engine, holder)
      conn.hold(holder)
      conn.call('conn_set_context', handle)
      conn.call('conn_set_verify', serverVerifyMode(options))
    }
    // As Node, the server's socket has the name before the callback answers, and keeps it when the handshake fails.
    ;(request.socket as { servername?: string }).servername = hello.servername ?? (false as unknown as string)
    if (hello.servername !== undefined) {
      if (sni !== undefined) {
        const context = await new Promise<unknown>((resolve, reject) => {
          sni.call(request.socket, hello.servername!, (error, found) => {
            if (error !== null && error !== undefined) reject(error as Error)
            else if (found !== undefined && found !== null && (typeof found !== 'object' || !('context' in found))) reject(new TypeError('Invalid SNI context'))
            else resolve(found)
          })
        })
        use(context)
      } else use(request.contextFor?.(hello.servername))
    }
    if (server !== undefined && server.listenerCount('resumeSession') > 0 && hello.sessionId.length > 0 && !hello.ticketSupported) {
      const stored = await new Promise<unknown>((resolve, reject) => {
        server.emit('resumeSession', hello.sessionId, (error: unknown, data: unknown) => {
          if (error !== null && error !== undefined) reject(error as Error)
          else resolve(data)
        })
      })
      if (stored !== undefined && stored !== null) conn.give('conn_offer_session', bufferOf(stored, 'sessionData'))
    }
    if (server !== undefined && server.listenerCount('OCSPRequest') > 0 && hello.ocspRequested) {
      const certificate = request.state.certificate().raw as Buffer | undefined
      const response = await new Promise<unknown>((resolve, reject) => {
        server.emit('OCSPRequest', certificate, undefined, (error: unknown, data: unknown) => {
          if (error !== null && error !== undefined) reject(error as Error)
          else resolve(data)
        })
      })
      if (response !== undefined && response !== null) conn.give('conn_set_ocsp', bufferOf(response, 'response'))
    }
  }
}

function configureServer (conn: TlsConnection, request: EngineDialRequest): void {
  const { options, server } = request
  if (options.ALPNCallback !== undefined && options.ALPNCallback !== null) {
    if (typeof options.ALPNCallback !== 'function') throw invalidArgType('options.ALPNCallback', 'of type function', options.ALPNCallback)
    if (options.ALPNProtocols !== undefined && options.ALPNProtocols !== null) {
      throw codedError(TypeError, 'ERR_TLS_ALPN_CALLBACK_WITH_PROTOCOLS', 'The ALPNCallback and ALPNProtocols TLS options are mutually exclusive')
    }
    conn.callbacks.alpnSelect = alpnChooser((options.ALPNCallback as (info: unknown) => unknown).bind(request.socket), () => conn.text('hello_name') ?? false)
    conn.call('conn_alpn_callback')
  } else {
    const alpn = toWire(options.ALPNProtocols)
    if (alpn !== undefined) conn.give('conn_set_alpn', alpn)
  }
  const psk = options.pskCallback
  if (psk !== undefined && psk !== null) {
    if (typeof psk !== 'function') throw invalidArgType('pskCallback', 'of type function', psk)
    conn.callbacks.pskServer = (identity) => {
      const found = (psk as (socket: unknown, identity: string) => unknown).call(request.socket, request.socket, identity)
      return found === undefined || found === null ? null : bufferOf(found, 'pskCallbackResult')
    }
    const hint = typeof options.pskIdentityHint === 'string' ? options.pskIdentityHint : undefined
    conn.engine.withString(hint, (pointer) => conn.call('conn_psk', pointer))
  }
  if (options.SNICallback !== undefined || (server !== undefined && (server.listenerCount('resumeSession') > 0 || server.listenerCount('OCSPRequest') > 0)) ||
      request.contextFor !== undefined) {
    conn.events.clientHello = clientHelloHook(conn, request, server)
    conn.call('hello_wait')
  }
}

/** Runs the handshake and Node's checks; the handle it answers carries the connection's plaintext. */
export async function dialEngine (request: EngineDialRequest): Promise<EngineDialResult> {
  const { options, state } = request
  const server = options.isServer === true
  const engine = await loadTlsEngine()
  const contextHandle = engineContext(engine, request.secureContext)
  const transport = await dialTransport(request)
  const rejectUnauthorized = options.rejectUnauthorized !== false
  const conn = new TlsConnection(engine, contextHandle, transport, server, server ? serverVerifyMode(options) : 1)
  conn.hold(request.secureContext)
  state.conn = conn
  const abort = (): void => { void conn.close() }
  request.signal?.addEventListener('abort', abort, { once: true })
  try {
    // A socket destroyed while the engine loaded or the socket connected sends nothing.
    if (request.signal?.aborted === true) throw new DialFailure(new Error('Socket closed'))
    if (server) configureServer(conn, request)
    else configureClient(conn, request)
    conn.events.session = (id, session) => {
      if (server) {
        if (request.server?.listenerCount('newSession') === 0 || request.server === undefined) return
        request.server.emit('newSession', id, session, () => {})
      } else state.newSession(session)
    }
    if (request.listening('keylog') || (request.server?.listenerCount('keylog') ?? 0) > 0) {
      conn.events.keylog = (line) => { request.emit('keylog', line) }
      conn.call('conn_keylog')
    }
    if (state.pending.trace === true || options.enableTrace === true) conn.call('conn_trace')
    if (state.pending.keyCert !== undefined) {
      conn.hold(state.pending.keyCert)
      conn.call('conn_set_key_cert', engineContext(engine, state.pending.keyCert))
    }
    conn.events.trace = (text) => { console.error(text) }
    const fragment = state.pending.maxSendFragment ?? options.maxSendFragment
    if (typeof fragment === 'number') conn.call('set_max_send_fragment', fragment)
    conn.events.failed = (error) => { request.emit('_tlsError', error) }
    await conn.handshake()
    return { handle: conn.asTcpSocket(), verdict: server ? serverVerdict(conn, request) : clientVerdict(conn, request, rejectUnauthorized) }
  } catch (error) {
    await conn.close().catch(() => {})
    throw error
  } finally {
    request.signal?.removeEventListener('abort', abort)
  }
}

/** The protocol agreed, one character per byte as Node reads it. */
function negotiated (conn: TlsConnection): string | false {
  const name = conn.bytes('alpn')
  return name === undefined ? false : Buffer.from(name).toString('latin1')
}

function serverVerdict (conn: TlsConnection, request: EngineDialRequest): EngineVerdict {
  const { options } = request
  const servername = conn.text('servername') ?? false
  const alpnProtocol = negotiated(conn)
  if (options.requestCert !== true) return { authorized: false, authorizationError: null, error: undefined, alpnProtocol, servername }
  const found = request.state.verifyResult()
  if (found.code === 0) return { authorized: true, authorizationError: null, error: undefined, alpnProtocol, servername }
  // Node destroys an unauthorized client with no error.
  const error = options.rejectUnauthorized === false ? undefined : Object.assign(new Error(found.text), { code: found.name, silent: true })
  return { authorized: false, authorizationError: found.name, error, alpnProtocol, servername }
}

function clientVerdict (conn: TlsConnection, request: EngineDialRequest, rejectUnauthorized: boolean): EngineVerdict {
  const { options, state } = request
  const alpnProtocol = negotiated(conn)
  const ocsp = conn.bytes('conn_get_ocsp')
  if (options.requestOCSP === true) request.emit('OCSPResponse', ocsp ?? null)
  const minDHSize = typeof options.minDHSize === 'number' ? options.minDHSize : 1024
  const key = state.ephemeralKeyInfo() as { type?: string, size?: number } | null
  if (key?.type === 'DH' && (key.size ?? 0) < minDHSize) {
    return { authorized: false, authorizationError: null, error: codedError(Error, 'ERR_TLS_DH_PARAM_SIZE', `DH parameter size ${String(key.size)} is less than ${String(minDHSize)}`), alpnProtocol, servername: false }
  }
  const verified = state.verifyResult()
  let failure: Error | undefined = verified.code === 0 ? undefined : verificationError(verified.name)
  if (failure === undefined && !state.isReused()) {
    const check = (options.checkServerIdentity ?? checkServerIdentity) as (host: string, cert: unknown) => unknown
    if (typeof check !== 'function') throw invalidArgType('options.checkServerIdentity', 'of type function', check)
    const hostname = (typeof options.servername === 'string' && options.servername !== '' ? options.servername : undefined) ??
      (typeof options.host === 'string' && options.host !== '' ? options.host : undefined) ??
      (request.wrapped as { _host?: string } | undefined)?._host ?? 'localhost'
    const answer = check(hostname, state.peerCertificate(true))
    // As Node, any truthy answer refuses, not only an Error.
    if (answer) failure = answer as Error
  }
  const servername = typeof options.servername === 'string' ? options.servername : false
  if (failure === undefined) return { authorized: true, authorizationError: null, error: undefined, alpnProtocol, servername }
  const code = (failure as { code?: unknown }).code
  return {
    authorized: false,
    authorizationError: typeof code === 'string' ? code : failure.message,
    error: rejectUnauthorized ? failure : undefined,
    alpnProtocol,
    servername
  }
}
