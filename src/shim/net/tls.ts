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
// tls.Server is the other direction, over orivon.net.listen: each accepted
// connection runs the shim's own TLS (../tls-engine/README.md), so every option,
// event and method of Node's server works.

import { planConnect, type LookupPlan } from './connect-lookup.js'
import { Socket, kDial, socketOptionsFrom, type NetDialFn, type SocketOptions } from './socket.js'
import { born, rootFrame } from './frames.js'
import { Server as NetServer, kSecureAccept, kListenKind, type NetListenFn, type SecureAcceptFn, type ServerOptions } from './server.js'
import { JSStreamSocket } from './js-stream-socket.js'
import { normalizeConnectArgs, type ConnectTarget } from './args.js'
import { getOrivon } from '../orivon-global.js'
import { retryLimited, retryLimitedListen } from '../limit-retry.js'
import { connectNeedsEngine } from '../tls-engine/route.js'
import { EngineSocket, type CipherInfo } from '../tls-engine/socket-state.js'
import { dialEngine, DialFailure, type ServerSide } from '../tls-engine/dial.js'
import { SecureListenerState } from '../tls-engine/listener.js'
import { loadTlsEngine } from '../tls-engine/engine.js'
import type { DuplexLike } from '../tls-engine/transport.js'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { isIP } from './isip.js'
import { refusedConnect } from './refused.js'
import { refuseShim, type OrivonShimError } from '../errors.js'
import { otherTlsMember } from './module-refusals.js'
import { ConnectAbandoned } from './connect-lookup.js'
import { frameHere, fromEventLoop, throwUncaught, uncaughtIsTaken } from '../uncaught.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import { pinNames } from '../pin-names.js'
import { checkServerIdentity } from './tls-identity.js'
import { SecureContext, convertALPNProtocols, getCiphers, tlsExports } from './tls-context.js'
import { createSecureContext } from '../tls-engine/secure-context.js'
import { X509Certificate, certificateFromDer } from '../polyfills/crypto-x509.js'
import { nodePeerCertificate, planTls, verdictFor, type TlsPlan, type TlsVerdict } from './tls-options.js'
import { isVerificationCode, verificationError } from './tls-verify-errors.js'
import { getCACertificates } from './tls-ca-certificates.js'
import { setDefaultCACertificates } from './tls-default-ca.js'
import { ROOT_CERTIFICATES, bundledRootCertificates } from './root-certificates.js'
import type { SecureConnectOptions } from '../../contracts/capability-api.js'
import type { SecureHandshake, TcpSocket } from '../../contracts/handles.js'

// The contexts, the ALPN and cipher helpers and the module's default values (./tls-context.ts).
export {
  CLIENT_RENEG_LIMIT, CLIENT_RENEG_WINDOW, DEFAULT_CIPHERS, DEFAULT_ECDH_CURVE, DEFAULT_MAX_VERSION, DEFAULT_MIN_VERSION,
  SecureContext, convertALPNProtocols, getCiphers
} from './tls-context.js'
export { createSecureContext } from '../tls-engine/secure-context.js'
import { callable } from '../callable-class.js'
import { checkServerArgument, kOwnListener, kTlsServer } from './tls-marks.js'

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
 * An address as `servername` is not sent, so the browser would check the certificate for `host`. Where the two differ
 * and the app has no check of its own, Node's default one runs here, on the address.
 */
function identityPlan (plan: TlsPlan, servername: unknown, host: string): TlsPlan {
  if (plan.checkServerIdentity !== undefined || typeof servername !== 'string' || isIP(servername) === 0 || servername === host) return plan
  return { ...plan, broker: { ...plan.broker, rejectUnauthorized: false }, checkServerIdentity }
}

/**
 * The dial a TLSSocket connects through: connectSecure with the planned
 * options, then the verdict. A failing verdict closes the handle and rejects
 * the dial, so net.Socket's queued writes never reach an unverified peer --
 * they wait on this same promise.
 */
function secureDial (dial: SecureDialFn, plan: TlsPlan | OrivonShimError, state: HandshakeState, servernameNow: () => unknown, chromium: boolean): NetDialFn {
  return async ({ host, port, signal, localPort }) => {
    if (plan instanceof Error) throw plan
    const servername = servernameNow()
    const held = identityPlan(plan, servername, host)
    // `app.importCertificate`'s choice (`src/shim-electron/client-certificates.ts`), for a request Chromium would make
    // in Electron that brings no certificate of its own.
    const choose = chromium && plan.broker.cert === undefined && plan.broker.pfx === undefined
      ? (globalThis as { [key: symbol]: ((host: string, port: number) => Promise<{ pfx: Uint8Array, passphrase: string } | undefined>) | undefined })[Symbol.for('orivon.tls.clientCertificate')]
      : undefined
    const chosen = choose === undefined ? undefined : await choose(typeof servername === 'string' && servername !== '' ? servername : host, port)
    const handle = await dial({ ...held.broker, ...chosen, host, port, ...(signal === undefined ? {} : { signal }), ...(localPort === undefined ? {} : { localPort }) })
    // Given up while the browser dialled: the socket may be on another connect by now, whose peer this one is not.
    if (signal?.aborted === true) {
      handle.close().catch(() => {})
      throw new ConnectAbandoned()
    }
    // Node checks identity against `servername || host`.
    const identity = typeof servername === 'string' && servername !== '' ? servername : host
    const verdict = verdictFor(handle, held, identity)
    state.handle = handle
    state.verdict = verdict
    if (verdict.thrown !== undefined) {
      // Node does not catch what a check throws (../net/tests/tls-identity-failure.test.ts): it is the process's uncaught
      // exception. A listener that takes it finds the socket open without a verdict, what was written before the check
      // written, as there. With none, Node's process ends: here the unchecked connection closes before a byte leaves.
      const taken = uncaughtIsTaken()
      throwUncaught(verdict.thrown.value)
      if (taken) return handle
      handle.close().catch(() => {})
      throw new ConnectAbandoned()
    }
    if (verdict.error !== undefined) {
      state.failure = verdict.error
      handle.close().catch(() => {})
      throw verdict.error
    }
    return handle
  }
}

/** `new TLSSocket(socket, options)`'s options besides Node's: the server that made it. */
type TlsSocketOptions = TlsConnectOptions & Record<string, unknown>

/** Set by `tls.connect`, whose handshake starts at once. */
const kStart: unique symbol = Symbol('orivon-node-shim.start')
/** How an accepted socket finds the context `addContext` gave a name. */
const kContextFor: unique symbol = Symbol('orivon-node-shim.context-for')

class NodeTLSSocket extends Socket {
  readonly encrypted = true
  authorized = false
  /** Node's: true once the handshake is done. */
  _secureEstablished = false
  /** Node's value: the verification error's code string, null until verification fails. */
  authorizationError: string | null = null
  alpnProtocol: string | false = false
  servername: string | false = false
  /** The server that accepted this socket, on the engine. */
  server: ServerSide | undefined
  private readonly plan: TlsPlan | OrivonShimError | undefined
  private readonly state: HandshakeState
  private tlsOptions: TlsSocketOptions
  /** Set when the handshake runs on the shim's own engine (../tls-engine/README.md). */
  private engine: EngineSocket | undefined
  private readonly wrapped: DuplexLike | undefined
  /** A client's side made by hand over a socket: as Node's, its handshake waits for the first write. */
  private idle = false
  private secureContext: unknown

  /** `new TLSSocket(socket[, options])` upgrades an existing socket, as the `socket` option of `tls.connect` does. */
  constructor (socket?: unknown, options: TlsConnectOptions = {}) {
    const given = options as TlsSocketOptions
    const wrapped = (socket ?? given.socket ?? undefined) as DuplexLike | undefined
    if (wrapped !== undefined && typeof wrapped.on !== 'function') throw invalidArgType('options.socket', 'an instance of Duplex', wrapped)
    const onEngine = connectNeedsEngine(wrapped === undefined ? given : { ...given, socket: wrapped })
    const plan = onEngine ? undefined : planTls(given, 'tls.connect')
    const state: HandshakeState = {}
    // The dial reaches the socket only once connect() runs it, after super() has returned.
    const self: { socket?: TLSSocket } = {}
    const brokerDial = secureDial((given[kDial] as SecureDialFn | undefined) ?? (async (opts) => await retryLimited(async () => await getOrivon().net.connectSecure(opts))), plan ?? planTls({ ...given, socket: undefined }, 'tls.connect'), state, () => self.socket?.tlsOptions.servername ?? given.servername, (given as { [key: symbol]: unknown })[Symbol.for('orivon.tls.chromiumRequest')] === true)
    // Node's TLSSocket takes `highWaterMark` alone of the three.
    super(socketOptionsFrom({ ...given, readableHighWaterMark: undefined, writableHighWaterMark: undefined }, async (opts) => {
      const own = self.socket!
      // A listener added right after connect() asks for what only the engine reports: the route is decided once, when
      // the code that called connect() has run, and before any dial waits its turn.
      await undefined
      if (own.engine !== undefined || own.wantsEngineEvents()) return await own.engineDial(opts.host, opts.port, opts.signal)
      return await brokerDial(opts)
    }))
    self.socket = this
    this.plan = plan
    this.state = state
    this.tlsOptions = given
    this.wrapped = wrapped
    this.server = given.server as ServerSide | undefined
    if (!onEngine) return
    // Node builds the context here, so a bad option throws from the constructor.
    this.secureContext = given.secureContext ?? createSecureContext(given.isServer === true ? { honorCipherOrder: true, ...given } : given)
    this.engine = new EngineSocket((event, session) => { this.emit(event, session) })
    if (wrapped === undefined) return
    if (given.isServer === true || (given as Record<symbol, unknown>)[kStart] === true) {
      this.upgrade(wrapped)
    } else {
      this.idle = true
    }
  }

  /** The handshake of a side that was waiting for one. */
  _start (): void {
    if (!this.idle || this.destroyed) return
    this.idle = false
    this.upgrade(this.wrapped!)
  }

  override write (chunk: unknown, callback?: (error?: Error | null) => void): boolean
  override write (chunk: unknown, encoding?: BufferEncoding, callback?: (error?: Error | null) => void): boolean
  override write (chunk: unknown, encoding?: unknown, callback?: unknown): boolean {
    this._start()
    return super.write(chunk, encoding as BufferEncoding, callback as (error?: Error | null) => void)
  }

  override end (callback?: () => void): this
  override end (chunk: unknown, callback?: () => void): this
  override end (chunk: unknown, encoding: BufferEncoding, callback?: () => void): this
  override end (chunk?: unknown, encoding?: unknown, callback?: unknown): this {
    this._start()
    return super.end(chunk, encoding as BufferEncoding, callback as () => void)
  }

  /** Node's handle, as far as a program reaches into it: over a stream that is no socket, the class that wraps one. */
  get _handle (): { _parentWrap: object } | undefined {
    if (this.wrapped === undefined || this.wrapped instanceof Socket) return undefined
    return { _parentWrap: Object.create(JSStreamSocket.prototype) as object }
  }

  private wantsEngineEvents (): boolean {
    const asked = ['session', 'keylog', 'OCSPResponse'].some((event) => this.listeners(event).some((listener) => !(kOwnListener in listener)))
    if (!asked) return false
    this.useEngine()
    return true
  }

  /** Runs the handshake over `wrapped`, which may still be connecting. */
  private upgrade (wrapped: DuplexLike): void {
    const raw = wrapped as DuplexLike & { connecting?: boolean, once?: (event: string, listener: (error?: Error) => void) => void }
    if (raw.connecting === true) raw.once?.('connect', () => { this.connecting = false; this.emit('connect') })
    // An error before the engine has loaded ends the handshake, as one after does; it is never the process's own.
    wrapped.on('error', () => {})
    this.dialThrough(async (signal) => {
      // The socket under it failing to connect is this socket's error, the engine's handshake never begun.
      if (raw.connecting === true) await connected(raw).catch((error: Error) => { this.state.failure = error; throw error })
      return await this.engineDial('', 0, signal)
    }, '', 0)
    // As Node, an upgraded socket is connecting only while the one under it is: the handshake is not part of it, and
    // code that waits for 'connect' while `connecting` would wait for ever.
    this.connecting = raw.connecting === true
  }

  override get pending (): boolean { return this.wrapped === undefined ? super.pending : this.connecting }

  private async engineDial (host: string, port: number, signal: AbortSignal | undefined): Promise<SecureHandle> {
    const engine = this.engine!
    const socket = this
    // The server name is read when the hello is written: `setServername` may still change it while TCP connects.
    const options = { ...this.tlsOptions, ...(this.wrapped === undefined ? { host, port } : {}), get servername () { return socket.tlsOptions.servername } }
    if (this.wrapped !== undefined) Object.assign(this, pickAddresses(this.wrapped))
    try {
      const { handle, verdict } = await dialEngine({
        options,
        secureContext: this.secureContext,
        state: engine,
        wrapped: this.wrapped,
        host,
        port,
        signal,
        from: this.leaving,
        listening: (event) => this.listenerCount(event) > 0,
        emit: (event, ...args) => { fromEventLoop(() => { this.emit(event, ...args) }) },
        server: this.server,
        socket: this,
        contextFor: (this.tlsOptions as Record<symbol, unknown>)[kContextFor] as ((name: string) => unknown) | undefined
      })
      this.servername = verdict.servername
      this.state.handle = Object.assign(handle, { alpnProtocol: verdict.alpnProtocol }) as SecureHandle
      this.state.verdict = { authorized: verdict.authorized, authorizationError: verdict.authorizationError, error: verdict.error }
      if (verdict.error !== undefined) {
        this.state.failure = verdict.error
        handle.close().catch(() => {})
        throw verdict.error
      }
      return this.state.handle
    } catch (error) {
      // A refused or failed plain dial reads as `net`'s; what the handshake threw is the app's as it is.
      if (error instanceof DialFailure) throw error.error
      this.state.failure = error as Error
      // As Node, a client whose handshake failed has no server name; a refused certificate came after one.
      if (this.tlsOptions.isServer !== true && error !== this.state.verdict?.error) (this as { servername: string | false | null }).servername = null
      const at = error as Error & { code?: string, host?: string, port?: number }
      if (at.code === 'ECONNRESET') Object.assign(at, { host: options.host, port: options.port })
      throw error
    }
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

  /**
   * The browser verifies the certificate for the name it is dialled by, so this socket never dials an address of its own
   * choosing: an app's own `lookup` is asked about the name (`connect-lookup.ts`), and `family` is not applied.
   */
  protected override resolvePlan (options: ConnectTarget, host: string): LookupPlan | undefined {
    if (options.lookup === undefined || options.lookup === null) return undefined
    const plan = planConnect(options, host)
    return plan?.custom === true ? { ...plan, byName: true } : undefined
  }

  /** A TLS connection is a TCP handle with a TLS one over it, which is what reads it. */
  protected override handleBorn (): void {
    super.handleBorn()
    this.made = born('TLSWRAP', this, this.made)
    this.wraps.push(this.made)
  }

  override connect (...args: readonly unknown[]): this {
    // A wrapped socket is connected, or connecting, on its own.
    if (this.wrapped !== undefined) return this
    const { options } = normalizeConnectArgs(args)
    const host = typeof options.host === 'string' && options.host !== '' ? options.host : 'localhost'
    const servername = typeof options.servername === 'string' ? options.servername : host
    this.servername = servername !== '' && isIP(servername) === 0 ? servername : false
    return super.connect(...args)
  }

  protected override onConnected (): void {
    // As Node, a connected socket reads before anyone listens, so the peer's end is seen.
    this.read(0)
    this._secureEstablished = true
    this.authorized = this.state.verdict?.authorized ?? true
    this.authorizationError = this.state.verdict?.authorizationError ?? null
    this.alpnProtocol = this.state.handle?.alpnProtocol ?? false
    // A wrapped socket was connected already, and a server's side only becomes secure.
    if (this.wrapped === undefined) super.onConnected()
    if (this.tlsOptions.isServer !== true && this.state.verdict?.thrown === undefined) this.emit('secureConnect')
    if (this.engine !== undefined) {
      this.engine.releaseSessions()
      this.emit('secure')
    }
  }

  /**
   * A failed verification, the broker's or the app's check's, fails as Node's does: the TCP connection was made and the
   * handshake is over, so the socket is 'connect'ed and 'ready' before 'error' and 'close', and its authorization error
   * is the error's code, or its message. Any other failed dial is an error alone.
   */
  protected override failDial (error: unknown, host: string, port: number): void {
    const failure = this.connectFailure(error, host, port)
    const { code } = failure as { code?: unknown }
    if (this.tlsOptions.isServer === true) {
      // As Node, an unauthorized client's socket is destroyed with no 'error'. Any other failed handshake is the
      // socket's 'error', which whoever upgraded it hears, and then the server's to report.
      if ((failure as { silent?: boolean }).silent === true) { this.destroy(); return }
      this.once('error', () => { this.emit('_tlsError', failure) })
      this.destroy(failure)
      return
    }
    if (error !== this.state.failure && !isVerificationCode(code)) { this.destroy(failure); return }
    this._secureEstablished = true
    this.authorized = false
    this.authorizationError = typeof code === 'string' ? code : failure.message
    if (this.wrapped === undefined) {
      this.emit('connect')
      this.emit('ready')
    }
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
   * an accepted one) in Node's shape; `{}` before the handshake or when none was
   * presented, null once destroyed. The browser reports no chain, so only a
   * socket on the engine answers `detailed` with `issuerCertificate`.
   */
  getPeerCertificate (detailed?: boolean): Record<string, unknown> | null {
    if (this.destroyed) return null
    if (this.engine !== undefined) return this.engine.peerCertificate(detailed === true)
    return nodePeerCertificate(this.state.handle?.peerCertificate)
  }

  getCertificate (): Record<string, unknown> | null { return this.destroyed ? null : this.engine === undefined ? {} : this.engine.certificate() }

  /** The peer's certificate as `crypto.X509Certificate`; undefined when it showed none, or once destroyed. */
  getPeerX509Certificate (): X509Certificate | undefined {
    const raw = this.destroyed ? undefined : this.getPeerCertificate()?.raw
    return raw === undefined ? undefined : certificateFromDer(raw as Buffer)
  }

  /** Our own certificate as `crypto.X509Certificate`; undefined when there is none, or once destroyed. */
  getX509Certificate (): X509Certificate | undefined {
    if (this.destroyed) return undefined
    if (this.engine !== undefined) {
      const der = this.engine.certificate().raw as Buffer | undefined
      return der === undefined ? undefined : certificateFromDer(der)
    }
    const raw = this.tlsOptions.cert
    const one = Array.isArray(raw) ? raw[0] : raw
    return one === undefined || one === null ? undefined : new X509Certificate(one as Buffer)
  }

  // Once destroyed these answer null, as Node's do; on a connection the browser made they answer undefined.
  getProtocol (): string | null { return this.destroyed ? null : this.engine?.protocol() ?? null }
  getSession (): Buffer | null | undefined { return this.destroyed ? null : this.engine?.session() }
  isSessionReused (): boolean { return (this.destroyed ? null : this.engine?.isReused() ?? false) as boolean }
  getCipher (): CipherInfo | null | undefined { return this.destroyed ? null : this.engine?.cipher() }
  getTLSTicket (): Buffer | null | undefined { return this.destroyed ? null : this.engine?.ticket() }
  setSession (session: unknown): void { this.engine?.setSession(session) }
  getEphemeralKeyInfo (): Record<string, unknown> | null { return this.destroyed || this.tlsOptions.isServer === true ? null : this.engine?.ephemeralKeyInfo() ?? null }
  getFinished (): Buffer | null | undefined { return this.destroyed ? null : this.engine?.finished(false) }
  getPeerFinished (): Buffer | null | undefined { return this.destroyed ? null : this.engine?.finished(true) }
  getSharedSigalgs (): string[] | null { return this.destroyed ? null : this.engine?.sharedSigalgs() ?? [] }

  /** The certificate and key this side presents, set before the handshake needs them (from `SNICallback`, `ALPNCallback`, or at once). */
  setKeyCert (context: unknown): void {
    if (this.destroyed) return
    const secureContext = context instanceof (SecureContext as unknown as Function) ? context : createSecureContext(context)
    this.useEngine().setKeyCert(secureContext)
  }

  setServername (name: string): void {
    if (typeof name !== 'string') throw invalidArgType('name', 'of type string', name)
    if (this.tlsOptions.isServer === true) throw codedError(Error, 'ERR_TLS_SNI_FROM_SERVER', 'Cannot issue SNI from a TLS server-side socket')
    this.tlsOptions = { ...this.tlsOptions, servername: name }
    if (this.plan !== undefined && !(this.plan instanceof Error)) (this.plan.broker as { servername?: string }).servername = name
    this.engine?.setServername(name)
  }

  /** Node frees the TLS state here; the connection cannot go on without it. */
  _destroySSL (): void { this.destroy() }

  /** The engine's side of this socket; asked for before the dial, it takes the connection off the browser's route. */
  private useEngine (): EngineSocket {
    if (this.engine !== undefined) return this.engine
    this.secureContext = this.tlsOptions.secureContext ?? createSecureContext(this.tlsOptions)
    return (this.engine = new EngineSocket((event, session) => { this.emit(event, session) }))
  }

  setMaxSendFragment (size: number): boolean { return this.engine?.setMaxSendFragment(size) ?? false }
  enableTrace (): void { this.engine?.enableTrace() }
  disableRenegotiation (): void { if (this.engine !== undefined) this.engine.pending.renegotiationOff = true }

  exportKeyingMaterial (length: number, label: string, context?: Buffer): Buffer {
    if (this.engine === undefined) {
      throw refuseShim('tls.TLSSocket#exportKeyingMaterial', 'unimplemented',
        'exportKeyingMaterial is not available on a connection the browser made: name an option only the shim\'s own TLS applies, such as minVersion.')
    }
    return this.engine.exportKeyingMaterial(length, label, context)
  }

  renegotiate (options: unknown, callback?: (error: Error | null) => void): boolean | undefined {
    if (typeof options !== 'object' || options === null) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "options" argument must be of type object')
    if (callback !== undefined && typeof callback !== 'function') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "callback" argument must be of type function')
    const conn = this.engine?.conn
    if (this.destroyed) return undefined
    if (conn === undefined || this.engine!.pending.renegotiationOff === true) {
      const error = codedError(Error, 'ERR_TLS_RENEGOTIATION_DISABLED', 'TLS session renegotiation disabled for this socket')
      queueMicrotask(() => callback?.(error))
      return false
    }
    return conn.renegotiate((error) => { callback?.(error) })
  }
}
export const TLSSocket = callable(NodeTLSSocket, 'TLSSocket', 2)
export type TLSSocket = NodeTLSSocket

/** Resolves when a connecting socket connects; rejects with what ended it first. */
async function connected (raw: { once?: (event: string, listener: (error?: Error) => void) => void }): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    raw.once?.('connect', () => { resolve() })
    raw.once?.('error', (error) => { reject(error!) })
    raw.once?.('close', () => { reject(codedError(Error, 'ECONNRESET', 'socket hang up')) })
  })
}

/** The addresses of the socket an upgrade wraps, which the upgraded socket reports as its own. */
function pickAddresses (from: DuplexLike): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const name of ['remoteAddress', 'remotePort', 'localAddress', 'localPort'] as const) {
    if (from[name] !== undefined) picked[name] = from[name]
  }
  return picked
}

/** Node's tls.connect overloads: `(options[, cb])`, `(port[, host][, options][, cb])`. The third-position options object is merged in. */
function normalizeTlsArgs (args: readonly unknown[]): { options: TlsConnectOptions, callback: (() => void) | undefined } {
  const { options, callback } = normalizeConnectArgs(args)
  const extra = [args[1], args[2]].find((value) => typeof value === 'object' && value !== null)
  return { options: extra !== undefined && extra !== args[0] ? { ...options, ...(extra as object) } : options, callback }
}

let warnedUnverified = false

/**
 * `NODE_TLS_REJECT_UNAUTHORIZED=0`, which Node reads at every connect: a call whose options name no
 * `rejectUnauthorized` then does not verify, and the process is warned once.
 */
function environmentDefaults (options: TlsConnectOptions): TlsConnectOptions {
  if ('rejectUnauthorized' in options || process.env?.NODE_TLS_REJECT_UNAUTHORIZED !== '0') return options
  if (!warnedUnverified) {
    warnedUnverified = true
    process.emitWarning?.("Setting the NODE_TLS_REJECT_UNAUTHORIZED environment variable to '0' makes TLS connections and HTTPS requests insecure by disabling certificate verification.")
  }
  return { ...options, rejectUnauthorized: false } as TlsConnectOptions
}

let warnedIpName = false

/** Node's DEP0123, once: a `servername` that is an address is never sent. */
function warnIpServername (servername: unknown): void {
  if (warnedIpName || typeof servername !== 'string' || isIP(servername) === 0) return
  warnedIpName = true
  process.emitWarning?.('Setting the TLS ServerName to an IP address is not permitted by RFC 6066. This will be ignored in a future version.', 'DeprecationWarning', 'DEP0123')
}

/** A local socket or pipe name is dialled as `net` dials it, and the shim's own TLS runs over that connection. */
function overLocalSocket (options: TlsConnectOptions): TlsConnectOptions {
  const { path, socket, [kDial]: dial } = options as TlsConnectOptions & { path?: unknown, socket?: unknown }
  if (typeof path !== 'string' || path === '' || dial !== undefined || (socket !== undefined && socket !== null)) return options
  return { ...options, path: undefined, socket: new Socket().connect({ path }) } as TlsConnectOptions
}

/** tls.connect with already-normalised options; https.request dials through this too. The callback listens for 'secureConnect', as in Node. */
export function connectTls (given: TlsConnectOptions, callback?: () => void): TLSSocket {
  warnIpServername(given.servername)
  const options = overLocalSocket(environmentDefaults(given))
  const socket = new TLSSocket(undefined, { ...options, [kStart]: true } as TlsConnectOptions)
  if (callback !== undefined) socket.once('secureConnect', callback)
  const refusal = socket.planRefusal()
  if (refusal !== undefined) {
    process.nextTick(() => socket.destroy(refusal))
    return socket
  }
  if (typeof options.timeout === 'number') socket.setTimeout(options.timeout)
  return socket.connect(options)
}

export function connect (...args: readonly unknown[]): TLSSocket {
  const { options, callback } = normalizeTlsArgs(args)
  return connectTls(options, callback)
}

/** What a TLS listener asks for, and how it wraps what it accepts. */
export interface SecureListener {
  readonly listen: NetListenFn
  readonly accept: SecureAcceptFn
  readonly state: SecureListenerState
}

/**
 * The listener behind `tls.createServer` and `https.createServer`: `orivon.net.listen`, with the shim's own TLS over
 * each connection it accepts.
 */
export function secureListener (options: Record<string, unknown>): SecureListener {
  const state = new SecureListenerState(options)
  const listen = Object.assign(async (opts: Parameters<NetListenFn>[0]): ReturnType<NetListenFn> => {
    // Loaded ahead of the first connection; a failure is that connection's own.
    void loadTlsEngine().catch(() => {})
    return await retryLimitedListen(async () => await getOrivon().net.listen(opts))
  }, { [kListenKind]: 'tcp' })
  return {
    state,
    listen,
    accept: {
      accept: (handle, socketOptions) => Socket.fromAccepted(handle, { ...socketOptions, allowHalfOpen: true }),
      announce: (server, socket) => { upgradeAccepted(state, server as unknown as ServerSide, socket) }
    }
  }
}

/** The handshake of one accepted connection on the engine: 'secureConnection', or the server's 'tlsClientError'. */
function upgradeAccepted (state: SecureListenerState, server: ServerSide, raw: Socket): void {
  const options = state.options
  const socket = new TLSSocket(raw, {
    ...options,
    secureContext: state.secureContext(),
    isServer: true,
    server,
    [kContextFor]: (name: string) => state.contextFor(name),
    allowHalfOpen: (raw as Socket & { allowHalfOpen?: boolean }).allowHalfOpen === true && options.allowHalfOpen === true
  } as TlsConnectOptions)
  let settled = false
  const timeout = state.handshakeTimeout
  const timer = timeout > 0
    ? setTimeout(() => { fail(codedError(Error, 'ERR_TLS_HANDSHAKE_TIMEOUT', 'TLS handshake timeout')); socket.destroy() }, timeout)
    : undefined
  const fail = (error: Error): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    server.emit('tlsClientError', error, socket)
  }
  socket.on('_tlsError', fail)
  // As Node's, a server's socket always listens: an error nobody else hears is not the process's own.
  socket.on('error', () => {})
  socket.on('keylog', (line: Buffer) => { server.emit('keylog', line, socket) })
  socket.once('secure', () => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    // Read in the server's context, as Node's TLS handle is made there; closed with the connection under it.
    ;(socket as unknown as { closedIn: object | undefined }).closedIn = rootFrame()
    server.emit('secureConnection', socket)
  })
  socket.once('close', () => {
    // As Node, a connection that ends before 'secureConnection', an unauthorized client's among them, is told.
    fail(codedError(Error, 'ECONNRESET', 'socket hang up'))
  })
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
 * `new tls.Server([options][, secureConnectionListener])`: a `net.Server` whose
 * 'connection' carries the plain socket and whose 'secureConnection' carries the
 * `TLSSocket` once its handshake is done, as in Node; a handshake that fails is
 * 'tlsClientError'.
 */
class TlsServer extends NetServer {
  private readonly secure: SecureListenerState
  /** The `ALPNProtocols` option in its wire form, as Node's server holds it. */
  declare ALPNProtocols?: Buffer

  constructor (optionsOrListener?: Record<string, unknown> | SecureConnectionListener, maybeListener?: SecureConnectionListener) {
    checkServerArgument(optionsOrListener)
    const options = typeof optionsOrListener === 'function' ? {} : optionsOrListener ?? {}
    const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
    const secure = secureListener(options)
    // As Node's, the handshake is the server's own 'connection' listener, the first: a socket the app emits there
    // itself (one it took from a net.Server, or any duplex) is served as an accepted one is, so nothing announces.
    const serverOptions: ServerOptions = { ...acceptedSocketOptions(options), [kSecureAccept]: { accept: secure.accept.accept, announce: () => {} } }
    // `tls.Server` is a `net.Server` in Node, so it takes the list and checks it, though `tls.connect` takes none.
    if (options.blockList) serverOptions.blockList = options.blockList
    super(secure.listen, serverOptions)
    this.secure = secure.state
    if (options.ALPNProtocols) convertALPNProtocols(options.ALPNProtocols, this)
    this.on('connection', (socket: Socket) => { secure.accept.announce(this, socket) })
    if (typeof listener === 'function') this.on('secureConnection', listener)
  }

  addContext (servername: string, context: unknown): void { this.secure.addContext(servername, context) }
  setSecureContext (options: unknown): void { this.secure.setSecureContext(options) }
  setTicketKeys (keys: unknown): void { this.secure.setTicketKeys(keys) }
  getTicketKeys (): Buffer { return this.secure.getTicketKeys() }

  /** `https.Server` is a `tls.Server` in Node; here it is an `http.Server` carrying this brand. */
  static override [Symbol.hasInstance] (value: unknown): boolean {
    return Function.prototype[Symbol.hasInstance].call(this, value) || (this.prototype === TlsServer.prototype && typeof value === 'object' && value !== null && kTlsServer in value)
  }
}
export const Server = callable(TlsServer, 'Server', 2)
export type Server = TlsServer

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
  // A minified bundle drops function names; Node's stay (its getCiphers has none).
  for (const name of ['connect', 'createServer', 'checkServerIdentity', 'convertALPNProtocols', 'createSecureContext', 'getCACertificates', 'setDefaultCACertificates'] as const) {
    // orivon:locked-global -- the name of a function of the tls object, which is no page global
    Object.defineProperty(exported[name], 'name', { value: name, configurable: true })
  }
  // orivon:locked-global -- the property of the tls object that Node defines as an accessor that cannot be redefined or deleted; the object is no page global
  Object.defineProperty(exported, 'rootCertificates', { get: bundledRootCertificates, enumerable: true, configurable: false })
  return exported
}

// A bundle renames a binding (`Server` becomes `Server2`, `connect` becomes `a`), so each name is pinned as Node has it.
// Marked pure with the object, so it goes with the object when a bundle drops it.
export default /* @__PURE__ */ pinNames(/* @__PURE__ */ refusingProxy(/* @__PURE__ */ tlsDefaultExport(), otherTlsMember, REFUSED_NAMES.tls ?? []), {
  Server: 'Server',
  TLSSocket: 'TLSSocket',
  checkServerIdentity: 'checkServerIdentity',
  connect: 'connect',
  convertALPNProtocols: 'convertALPNProtocols',
  createSecureContext: 'createSecureContext',
  createServer: 'createServer',
  getCACertificates: 'getCACertificates',
  getCiphers: 'getCiphers',
  setDefaultCACertificates: 'setDefaultCACertificates'
})
