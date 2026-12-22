// `tls` module target: tls.connect()/TLSSocket over orivon.net.connectSecure.
// The broker performs the handshake under the app's own TLS options (trust
// anchors, rejectUnauthorized, client certificate, SNI, ALPN) and hands back
// a plaintext TcpSocket plus what the handshake established (ADR-0017). A
// TLSSocket is therefore a net.Socket with a different dial, plus the
// TLS-shaped members libraries read. ./tls-options.ts translates the
// options and finishes verification when the app brings its own
// checkServerIdentity; what cannot cross to the broker refuses by name. A
// `secureContext` (./tls-context.ts) stands for the trust, certificate and key it holds.
//
// tls.Server is the other direction, over orivon.net.listenSecure: the broker
// terminates TLS with the app's own certificate and key, and each connection
// arrives after its handshake, already plaintext, with what the handshake
// established. A server-side TLSSocket is that connection. ./tls-server-options.ts
// translates the options and refuses by name what the listener cannot honour.

import { Socket, kDial, socketOptionsFrom, type NetDialFn, type SocketOptions } from './socket.js'
import { rootFrame } from './frames.js'
import { Server as NetServer, kSecureAccept, kListenKind, type NetListenFn, type SecureAcceptFn, type ServerOptions } from './server.js'
import { normalizeConnectArgs, type ConnectTarget } from './args.js'
import { getOrivon } from '../orivon-global.js'
import { isIP } from './isip.js'
import { refusedConnect } from './refused.js'
import { refuseShim, type OrivonShimError } from '../errors.js'
import { otherTlsMember } from './module-refusals.js'
import { throwUncaught } from '../uncaught.js'
import { refusingProxy } from '../unimplemented.js'
import { checkServerIdentity } from './tls-identity.js'
import { SecureContext, convertALPNProtocols, createSecureContext, getCiphers, tlsExports } from './tls-context.js'
import { nodePeerCertificate, planTls, verdictFor, type TlsPlan, type TlsVerdict } from './tls-options.js'
import { isVerificationCode, verificationError } from './tls-verify-errors.js'
import { planSecureListen, refuseServerMethod } from './tls-server-options.js'
import { getCACertificates } from './tls-ca-certificates.js'
import { setDefaultCACertificates } from './tls-default-ca.js'
import { ROOT_CERTIFICATES, bundledRootCertificates } from './root-certificates.js'
import type { SecureConnectOptions } from '../../contracts/capability-api.js'
import type { SecureHandshake, TcpSocket } from '../../contracts/handles.js'
import type { AcceptedSecureSocket } from '../../contracts/secure-listen.js'

// The contexts, the ALPN and cipher helpers and the module's default values (./tls-context.ts).
export {
  CLIENT_RENEG_LIMIT, CLIENT_RENEG_WINDOW, DEFAULT_CIPHERS, DEFAULT_ECDH_CURVE, DEFAULT_MAX_VERSION, DEFAULT_MIN_VERSION,
  SecureContext, convertALPNProtocols, createSecureContext, getCiphers
} from './tls-context.js'

export type TlsConnectOptions = ConnectTarget & { [kDial]?: NetDialFn }

type SecureHandle = TcpSocket & Partial<SecureHandshake>
type SecureDialFn = (opts: SecureConnectOptions) => Promise<SecureHandle>

/** What one TLSSocket's dial learned, filled in before its connect promise settles. */
interface HandshakeState {
  handle?: SecureHandle
  verdict?: TlsVerdict
  /** The error verification destroyed the socket with, passed to the app unchanged. */
  failure?: Error
}

/**
 * The dial a TLSSocket connects through: connectSecure with the planned
 * options, then the verdict. A failing verdict closes the handle and rejects
 * the dial, so net.Socket's queued writes never reach an unverified peer --
 * they wait on this same promise.
 */
function secureDial (dial: SecureDialFn, plan: TlsPlan | OrivonShimError, state: HandshakeState, servername: unknown): NetDialFn {
  return async ({ host, port, signal }) => {
    if (plan instanceof Error) throw plan
    const handle = await dial({ ...plan.broker, host, port, ...(signal === undefined ? {} : { signal }) })
    // Node checks identity against `servername || host`.
    const identity = typeof servername === 'string' && servername !== '' ? servername : host
    const verdict = verdictFor(handle, plan, identity)
    state.handle = handle
    state.verdict = verdict
    if (verdict.thrown !== undefined) {
      // Node does not catch what a check throws (../net/tests/tls-identity-failure.test.ts): it is the process's uncaught
      // exception, and the socket stays open without a verdict, whatever `rejectUnauthorized` says. What was written
      // before the check is written, as it is there.
      throwUncaught(verdict.thrown.value)
      return handle
    }
    if (verdict.error !== undefined) {
      state.failure = verdict.error
      handle.close().catch(() => {})
      throw verdict.error
    }
    return handle
  }
}

export class TLSSocket extends Socket {
  readonly encrypted = true
  authorized = false
  /** Node's value: the verification error's code string, null until verification fails. */
  authorizationError: string | null = null
  alpnProtocol: string | false = false
  servername: string | false = false
  private readonly plan: TlsPlan | OrivonShimError
  private readonly state: HandshakeState

  /** `new TLSSocket(socket)` wraps an existing socket in Node; here the first argument must be absent. */
  constructor (socket?: unknown, options: TlsConnectOptions = {}) {
    const plan = planTls(options, 'tls.connect')
    const state: HandshakeState = {}
    const dial = (options[kDial] as SecureDialFn | undefined) ?? ((opts) => getOrivon().net.connectSecure(opts))
    super(socketOptionsFrom(options, secureDial(dial, plan, state, options.servername)))
    if (socket !== undefined && socket !== null) {
      throw refuseShim('new tls.TLSSocket(socket)', 'unimplemented',
        'new tls.TLSSocket(socket): wrapping an existing socket is not available -- orivon.net.connectSecure opens a ' +
        'connection that is TLS from its first byte. Use tls.connect() to open a new TLS connection.')
    }
    this.plan = plan
    this.state = state
  }

  /** The named refusal for options nothing could apply, or undefined. */
  planRefusal (): OrivonShimError | undefined {
    return this.plan instanceof Error ? this.plan : undefined
  }

  /** TLS over a local socket is not offered: the browser makes TLS connections over TCP only. */
  protected override connectPath (path: string, callback: (() => void) | undefined): this {
    if (callback !== undefined) this.once('connect', callback)
    this.connecting = true
    queueMicrotask(() => {
      this.connecting = false
      this.destroy(refuseShim('tls.connect(path)', 'not-applicable',
        `TLS over the local socket '${path}' is not available: orivon.net makes TLS connections to TCP peers only.`))
    })
    return this
  }

  /** The browser verifies the certificate for the name it is dialled by, so this socket never dials an address of its own choosing. */
  protected override resolvePlan (): undefined {
    return undefined
  }

  override connect (...args: readonly unknown[]): this {
    const { options } = normalizeConnectArgs(args)
    const host = typeof options.host === 'string' && options.host !== '' ? options.host : 'localhost'
    const servername = typeof options.servername === 'string' ? options.servername : host
    this.servername = servername !== '' && isIP(servername) === 0 ? servername : false
    return super.connect(...args)
  }

  /**
   * A connection a secure listener accepted: the broker finished the handshake
   * before it reached the app, so the socket is connected and secure at once,
   * and 'connect' and 'secureConnect' never fire, as on a Node server.
   * `getPeerCertificate()` is the CLIENT's, `{}` when it presented none.
   */
  static fromAcceptedSecure (handle: AcceptedSecureSocket, options: SocketOptions = {}): TLSSocket {
    const socket = new TLSSocket(undefined, { ...options })
    socket.state.handle = handle
    socket.authorized = handle.authorized
    socket.authorizationError = handle.authorizationError ?? null
    socket.alpnProtocol = handle.alpnProtocol
    socket.servername = handle.servername
    socket.attachHandle(handle)
    // Read in the server's context, as Node's TLS handle is made there; closed with the connection under it.
    socket.closedIn = rootFrame()
    return socket
  }

  protected override onConnected (): void {
    this.authorized = this.state.verdict?.authorized ?? true
    this.authorizationError = this.state.verdict?.authorizationError ?? null
    this.alpnProtocol = this.state.handle?.alpnProtocol ?? false
    super.onConnected()
    if (this.state.verdict?.thrown === undefined) this.emit('secureConnect')
  }

  /**
   * A failed verification, the broker's or the app's check's, fails as Node's does: the TCP connection was made and the
   * handshake is over, so the socket is 'connect'ed and 'ready' before 'error' and 'close', and its authorization error
   * is the error's code, or its message. Any other failed dial is an error alone.
   */
  protected override failDial (error: unknown, host: string, port: number): void {
    const failure = this.connectFailure(error, host, port)
    const { code } = failure as { code?: unknown }
    if (error !== this.state.failure && !isVerificationCode(code)) { this.destroy(failure); return }
    this.authorized = false
    this.authorizationError = typeof code === 'string' ? code : failure.message
    this.emit('connect')
    this.emit('ready')
    this.destroy(failure)
  }

  protected override connectFailure (error: unknown, host: string, port: number): Error {
    if (error !== undefined && error === this.state.failure) return this.state.failure
    const mapped = refusedConnect(error, host, port, true) ?? super.connectFailure(error, host, port)
    const { code, orivonCode } = mapped as { code?: unknown, orivonCode?: unknown }
    if (!isVerificationCode(code)) return mapped
    // The broker's message is a fixed sentence; an app prints Node's text instead.
    return Object.assign(verificationError(code), { orivonCode })
  }

  /**
   * The peer's certificate (the server's on a dialled socket, the client's on
   * an accepted one) as the broker reported it, in Node's shape
   * (`raw`/`pubkey` as Buffers); `{}` before the handshake or when none was
   * presented, null once destroyed. No chain: `detailed` adds no
   * `issuerCertificate`, which the broker does not report.
   */
  getPeerCertificate (_detailed?: boolean): Record<string, unknown> | null {
    if (this.destroyed) return null
    return nodePeerCertificate(this.state.handle?.peerCertificate)
  }

  getCertificate (): Record<string, never> { return {} }
  /** null is Node's answer for a socket whose protocol is unknown to it. */
  getProtocol (): string | null { return null }
  getSession (): undefined { return undefined }
  isSessionReused (): boolean { return false }
}

/** Node's tls.connect overloads: `(options[, cb])`, `(port[, host][, options][, cb])`. The third-position options object is merged in. */
function normalizeTlsArgs (args: readonly unknown[]): { options: TlsConnectOptions, callback: (() => void) | undefined } {
  const { options, callback } = normalizeConnectArgs(args)
  const extra = [args[1], args[2]].find((value) => typeof value === 'object' && value !== null)
  return { options: extra !== undefined && extra !== args[0] ? { ...options, ...(extra as object) } : options, callback }
}

/** tls.connect with already-normalised options; https.request dials through this too. The callback listens for 'secureConnect', as in Node. */
export function connectTls (options: TlsConnectOptions, callback?: () => void): TLSSocket {
  const socket = new TLSSocket(undefined, options)
  if (callback !== undefined) socket.once('secureConnect', callback)
  const refusal = socket.planRefusal()
  if (refusal !== undefined) {
    queueMicrotask(() => socket.destroy(refusal))
    return socket
  }
  if (typeof options.timeout === 'number') socket.setTimeout(options.timeout)
  return socket.connect(options)
}

export function connect (...args: readonly unknown[]): TLSSocket {
  const { options, callback } = normalizeTlsArgs(args)
  return connectTls(options, callback)
}

/** What a TLS listener asks the broker for, and how it wraps what it accepts. */
export interface SecureListener {
  readonly listen: NetListenFn
  readonly accept: SecureAcceptFn
}

/**
 * The listener behind `tls.createServer` and `https.createServer`: throws the
 * named refusal for an option the broker cannot honour, now and not at
 * `listen()`. `orivon.net.listenSecure` is looked up when `listen()` runs.
 */
export function secureListener (options: Record<string, unknown>, api: string): SecureListener {
  const broker = planSecureListen(options, api)
  // Listeners of the same certificate and options may take over each other's kept handle (listener.ts).
  const kind = `tls:${JSON.stringify(broker, (_key, value: unknown) => value instanceof Uint8Array ? Array.from(value).join(',') : value)}`
  return {
    listen: Object.assign(async ({ port, scope }: Parameters<NetListenFn>[0]) => await getOrivon().net.listenSecure({ ...broker, port, scope }), { [kListenKind]: kind }),
    accept: (handle, socketOptions) => TLSSocket.fromAcceptedSecure(handle as AcceptedSecureSocket, socketOptions)
  }
}

/** The options of `net.createServer` that reach an accepted socket, as `net.Server` passes them. */
function acceptedSocketOptions (options: Record<string, unknown>): SocketOptions {
  const picked: SocketOptions = {}
  if (typeof options.allowHalfOpen === 'boolean') picked.allowHalfOpen = options.allowHalfOpen
  if (options.noDelay === true) picked.noDelay = true
  if (options.keepAlive === true) picked.keepAlive = true
  if (typeof options.keepAliveInitialDelay === 'number') picked.keepAliveInitialDelay = options.keepAliveInitialDelay
  return picked
}

export type SecureConnectionListener = (socket: TLSSocket) => void

/**
 * `new tls.Server([options][, secureConnectionListener])`: a `net.Server` that
 * listens through `orivon.net.listenSecure`. Every connection reaches the app
 * after its handshake: 'connection' is emitted with the secure socket, then
 * 'secureConnection' with the same one. (In Node 'connection' carries the
 * socket before the handshake; a handler that tracks sockets for shutdown
 * works as it does there.) 'tlsClientError' is never emitted: the broker
 * resets a failed handshake and counts it, and the app never sees it.
 */
export class Server extends NetServer {
  constructor (optionsOrListener?: Record<string, unknown> | SecureConnectionListener, maybeListener?: SecureConnectionListener) {
    const options = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    const secure = secureListener(options, 'tls.createServer')
    const serverOptions: ServerOptions = { ...acceptedSocketOptions(options), [kSecureAccept]: secure.accept }
    // `tls.Server` is a `net.Server` in Node, so it takes the list and checks it, though `tls.connect` takes none.
    if (options.blockList) serverOptions.blockList = options.blockList
    super(secure.listen, serverOptions)
    if (typeof listener === 'function') this.on('secureConnection', listener)
  }

  addContext (): never { throw refuseServerMethod('tls.Server', 'addContext') }
  setSecureContext (): never { throw refuseServerMethod('tls.Server', 'setSecureContext') }
  setTicketKeys (): never { throw refuseServerMethod('tls.Server', 'setTicketKeys') }
  getTicketKeys (): never { throw refuseServerMethod('tls.Server', 'getTicketKeys') }
}

/** `tls.createServer([options][, secureConnectionListener])`. */
export function createServer (optionsOrListener?: Record<string, unknown> | SecureConnectionListener, listener?: SecureConnectionListener): Server {
  return new Server(optionsOrListener, listener)
}

export { checkServerIdentity }
export { getCACertificates, setDefaultCACertificates }
export { ROOT_CERTIFICATES as rootCertificates }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/tls.js'

// The default export is built by a function and marked pure, so a bundle that imports only `connect` from here (https
// does) drops the object, and with it the list of root certificates its getter reads. The object is the one
// createSecureContext reads the DEFAULT_* values from, so an app's assignment to one reaches it. `rootCertificates` is an
// accessor that cannot be redefined, as Node's is: assigning to it throws, and the list is built when it is first read.
// A bundle that names the `rootCertificates` export builds it when this module is evaluated instead (./root-certificates.ts).
function tlsDefaultExport (): typeof tlsExports {
  const exported = Object.assign(tlsExports, {
    connect,
    TLSSocket,
    Server,
    createServer,
    checkServerIdentity,
    SecureContext,
    convertALPNProtocols,
    createSecureContext,
    getCiphers,
    getCACertificates,
    setDefaultCACertificates
  })
  // orivon:locked-global -- the property of the tls object that Node defines as an accessor that cannot be redefined or deleted; the object is no page global
  Object.defineProperty(exported, 'rootCertificates', { get: bundledRootCertificates, enumerable: true, configurable: false })
  return exported
}

export default /* @__PURE__ */ refusingProxy(/* @__PURE__ */ tlsDefaultExport(), otherTlsMember)
