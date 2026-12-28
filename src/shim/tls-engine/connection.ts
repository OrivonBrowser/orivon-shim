// One TLS connection on the engine: ciphertext from a transport (./transport.ts) goes into OpenSSL's memory BIO,
// what OpenSSL has to send goes back out, and the plaintext side is shaped as an `orivon.net` TcpSocket, so
// `net.Socket` drives it as it drives any handle.

import { kHandleRef } from '../net/handle-ref.js'
import { Buffer } from 'buffer'
import type { TcpSocket } from '../../contracts/handles.js'
import { systemError } from '../node-errors.js'
import { codedError } from '../node-errors.js'
import type { ConnectionCallbacks, TlsEngine } from './engine.js'
import type { Transport } from './transport.js'
import { contextState } from '../net/tls-context.js'

/** How long a destroy waits for the close_notify or an alert to leave. */
const FLUSH_MS = 100

export interface ClientHello {
  readonly servername: string | undefined
  readonly sessionId: Buffer
  /** The offered protocols, in wire format. */
  readonly alpn: Buffer | undefined
  readonly ocspRequested: boolean
  readonly ticketSupported: boolean
}

export interface ConnectionEvents {
  /** A session ticket arrived (client), or a session was made to be stored (server). */
  session?: (id: Buffer, session: Buffer) => void
  keylog?: (line: Buffer) => void
  trace?: (text: string) => void
  /** Before the handshake goes past the client's hello; what it answers is applied to the connection. */
  clientHello?: (hello: ClientHello) => Promise<void>
  /** The connection failed after its handshake, or the peer closed without one. */
  failed?: (error: Error) => void
}

/** Whether the peer's certificate is asked for (1), and a client that sends none is refused too (2). */
export type VerifyMode = 0 | 1 | 2

const HIGH_WATER_MARK = 64 * 1024
/** The calls that run OpenSSL over a connection and report through `SSL_get_error`. */
const SSL_RUNS: ReadonlySet<string> = new Set(['handshake', 'read', 'write', 'shutdown', 'renegotiate'])

export class TlsConnection {
  readonly engine: TlsEngine
  readonly handle: number
  readonly callbacks: ConnectionCallbacks = {}
  readonly events: ConnectionEvents = {}
  private readonly transport: Transport
  private readonly server: boolean
  private controller!: ReadableStreamDefaultController<Uint8Array>
  private readableOpen = true
  private handshaken = false
  private helloPending = false
  private shutdownSent = false
  private freed = false
  private failure: Error | undefined
  private sent: Promise<void> = Promise.resolve()
  private handshakeWaiters: Array<{ resolve: () => void, reject: (error: Error) => void }> = []
  private closedSettle!: { resolve: () => void, reject: (error: Error) => void }
  private renegotiated: ((error: Error | null) => void) | undefined
  private inputWaiters: Array<() => void> = []
  private readonly closed: Promise<void>
  private readonly readable: ReadableStream<Uint8Array>

  constructor (engine: TlsEngine, contextHandle: number, transport: Transport, server: boolean, verify: VerifyMode) {
    this.engine = engine
    this.transport = transport
    this.server = server
    engine.clearErrors()
    this.handle = engine.call('conn_new', contextHandle, server ? 1 : 0, verify) >>> 0
    if (this.handle === 0) throw engine.takeError() ?? new Error('unable to create a TLS connection')
    engine.connections.set(this.handle, this.callbacks)
    this.closed = new Promise<void>((resolve, reject) => { this.closedSettle = { resolve, reject } })
    this.closed.catch(() => {})
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => { this.controller = controller },
      pull: () => { this.transport.resume() },
      cancel: () => { this.readableOpen = false }
    }, { highWaterMark: HIGH_WATER_MARK, size: (chunk) => chunk.byteLength })
  }

  /** The peer has sent its close_notify. */
  private peerClosed = false

  /** The SecureContexts this connection has been given. */
  private readonly contexts: unknown[] = []

  /**
   * Keeps `context` alive as long as the connection: collected, its engine context is freed, and OpenSSL would seal this
   * connection's session tickets with keys read from freed memory.
   */
  hold (context: unknown): void { this.contexts.push(contextState(context)) }

  call (name: string, ...args: number[]): number {
    if (this.freed) return -1
    this.freshErrors(name)
    return this.engine.call(name, this.handle, ...args)
  }

  /** OpenSSL answers for a connection by its one error queue, so what another left there is dropped before it runs. */
  private freshErrors (name: string): void {
    if (SSL_RUNS.has(name)) this.engine.clearErrors()
  }

  bytes (name: string, ...args: number[]): Buffer | undefined {
    return this.freed ? undefined : this.engine.bytes(name, this.handle, ...args)
  }

  text (name: string, ...args: number[]): string | undefined {
    return this.freed ? undefined : this.engine.text(name, this.handle, ...args)
  }

  /** `bytes` copied into the module for one call that takes `(connection, pointer, length)`. */
  give (name: string, bytes: Uint8Array): number {
    if (this.freed) return -1
    this.freshErrors(name)
    return this.engine.withBytes(bytes, (pointer, length) => this.engine.call(name, this.handle, pointer, length))
  }

  get isHandshaken (): boolean { return this.handshaken }

  /** Starts reading the transport and the handshake; resolves when it is done. */
  async handshake (): Promise<void> {
    const done = new Promise<void>((resolve, reject) => { this.handshakeWaiters.push({ resolve, reject }) })
    this.transport.start({
      data: (bytes) => { this.receive(bytes) },
      end: () => { this.peerEnded() },
      // What the transport says after the peer's close_notify ends nothing that has not ended.
      error: (error) => { if (!this.peerClosed) this.fail(error) }
    })
    this.pump()
    await done
  }

  private receive (bytes: Uint8Array): void {
    if (this.freed || this.failure !== undefined) return
    // The memory BIO takes all of it.
    this.give('feed', bytes)
    this.pump()
    for (const wake of this.inputWaiters.splice(0)) wake()
  }

  /** Runs OpenSSL over what it has: the handshake, then the plaintext; sends what it wrote. */
  private pump (): void {
    if (this.freed || this.failure !== undefined) return
    try {
      if (!this.handshaken) this.step()
      if (this.handshaken) this.drainPlaintext()
      if (this.renegotiated !== undefined && this.call('renegotiate_pending') === 0 && this.call('is_init_finished') === 1) {
        const done = this.renegotiated
        this.renegotiated = undefined
        done(null)
      }
    } catch (error) {
      this.fail(error as Error)
      return
    }
    this.dispatch()
    this.flush()
  }

  private step (): void {
    if (this.helloPending) return
    const result = this.call('handshake')
    if (this.callbacks.thrown !== undefined) throw this.callbacks.thrown as Error
    if (result === 1) {
      this.handshaken = true
      this.engine.clearErrors()
      this.dispatch()
      for (const waiter of this.handshakeWaiters.splice(0)) waiter.resolve()
    } else if (result === 2) {
      this.helloPending = true
      const hello: ClientHello = {
        servername: this.text('hello_name'),
        sessionId: this.bytes('hello_session_id') ?? Buffer.alloc(0),
        alpn: this.bytes('hello_alpn'),
        ocspRequested: (this.call('hello_flags') & 1) !== 0,
        ticketSupported: (this.call('hello_flags') & 2) !== 0
      }
      const answer = this.events.clientHello?.(hello) ?? Promise.resolve()
      answer.then(() => {
        if (this.freed) return
        this.helloPending = false
        this.call('hello_continue')
        this.pump()
      }, (error: unknown) => { this.fail(error as Error) })
    } else if (result === -1) {
      const error = this.engine.takeError() ?? systemError('ECONNRESET', 'handshake', {})
      // The alert OpenSSL wrote goes to the peer before the connection closes.
      this.flush()
      throw error
    }
  }

  private drainPlaintext (): void {
    for (;;) {
      const count = this.call('read')
      if (this.callbacks.thrown !== undefined) throw this.callbacks.thrown as Error
      if (count > 0) {
        const chunk = this.engine.result(count)
        if (this.readableOpen) {
          this.controller.enqueue(chunk)
          if ((this.controller.desiredSize ?? 1) <= 0) this.transport.pause()
        }
      } else if (count === -2) {
        this.peerClosed = true
        this.endReadable()
        return
      } else if (count === -1) {
        throw this.engine.takeError() ?? systemError('ECONNRESET', 'read', {})
      } else return
    }
  }

  private dispatch (): void {
    for (;;) {
      const type = this.call('next_event')
      if (type <= 0) break
      const packed = this.engine.result(this.engine.call('result_length'))
      if (type === 1) {
        const idLength = packed[0] ?? 0
        this.events.session?.(packed.subarray(1, 1 + idLength), packed.subarray(1 + idLength))
      } else this.events.keylog?.(packed)
    }
    const trace = this.text('conn_read_trace')
    if (trace !== undefined) this.events.trace?.(trace)
  }

  /** Sends what OpenSSL wrote, in the order it wrote it. */
  private flush (): void {
    const bytes = this.bytes('drain')
    if (bytes === undefined) return
    this.sent = this.sent.then(async () => { await this.transport.write(bytes) })
    // The peer may close as soon as its close_notify is out: ours then has nowhere to go, which is no error.
    this.sent.catch((error: unknown) => { if (!(this.peerClosed && this.shutdownSent)) this.fail(error as Error) })
  }

  /** What is written so far has left, or the peer is not reading: a destroy waits no longer, or it would never end. */
  private async flushed (): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, FLUSH_MS) })
    await Promise.race([this.sent.catch(() => {}), late])
    clearTimeout(timer)
  }

  private endReadable (): void {
    if (!this.readableOpen) return
    this.readableOpen = false
    this.controller.close()
  }

  private peerEnded (): void {
    if (this.freed || this.failure !== undefined) return
    if (!this.handshaken) {
      this.fail(codedError(Error, 'ECONNRESET', this.server
        ? 'socket hang up'
        : 'Client network socket disconnected before secure TLS connection was established'))
      return
    }
    this.endReadable()
  }

  fail (error: Error): void {
    if (this.failure !== undefined || this.freed) return
    this.failure = error
    const waiters = this.handshakeWaiters.splice(0)
    for (const waiter of waiters) waiter.reject(error)
    if (this.readableOpen) {
      this.readableOpen = false
      this.controller.error(error)
    }
    this.renegotiated?.(error)
    this.renegotiated = undefined
    for (const wake of this.inputWaiters.splice(0)) wake()
    if (waiters.length === 0) this.events.failed?.(error)
    void this.flushed().then(async () => { await this.transport.destroy() }).catch(() => {}).then(() => { this.release(); this.closedSettle.reject(error) })
  }

  private async write (bytes: Uint8Array): Promise<void> {
    for (let at = 0; at < bytes.length;) {
      if (this.failure !== undefined) throw this.failure
      if (this.freed || this.shutdownSent) throw systemError('EPIPE', 'write', {})
      const part = bytes.subarray(at, at + HIGH_WATER_MARK)
      const wrote = this.give('write', part)
      this.flush()
      if (wrote > 0) at += wrote
      else if (wrote === 0) await new Promise<void>((resolve) => { this.inputWaiters.push(resolve) })
      else {
        const error = this.engine.takeError() ?? systemError('EPIPE', 'write', {})
        this.fail(error)
        throw error
      }
      await this.sent
    }
    this.dispatch()
  }

  /** close_notify and this side's end. */
  private async shutdown (): Promise<void> {
    if (this.freed || this.shutdownSent || this.failure !== undefined) return
    this.shutdownSent = true
    if (this.handshaken) {
      this.call('shutdown')
      this.engine.clearErrors()
      this.flush()
    }
    try {
      await this.sent
      await this.transport.end()
    } catch (error) {
      if (!this.peerClosed) throw error
    }
  }

  async close (): Promise<void> {
    if (this.freed) return
    for (const waiter of this.handshakeWaiters.splice(0)) waiter.reject(systemError('ECONNRESET', 'handshake', {}))
    try {
      if (this.handshaken && !this.shutdownSent && this.failure === undefined) {
        this.shutdownSent = true
        this.call('shutdown')
        this.engine.clearErrors()
        this.flush()
      }
      await this.flushed()
      await this.transport.destroy()
    } finally {
      if (this.readableOpen) this.endReadable()
      this.release()
      this.closedSettle.resolve()
    }
  }

  private release (): void {
    if (this.freed) return
    this.freed = true
    this.engine.connections.delete(this.handle)
    this.engine.call('conn_free', this.handle)
  }

  renegotiate (done: (error: Error | null) => void): boolean {
    if (this.freed || this.failure !== undefined || this.call('renegotiate') <= 0) {
      done(this.engine.takeError() ?? new Error('renegotiation is not possible on this connection'))
      return false
    }
    this.renegotiated = done
    this.handshaken = true
    this.call('handshake')
    this.flush()
    return true
  }

  /** The plaintext side as an `orivon.net` TcpSocket. */
  asTcpSocket (): TcpSocket {
    const { addresses } = this.transport
    const socket = {
      readable: this.readable,
      writable: new WritableStream<Uint8Array>({
        write: async (chunk) => { await this.write(chunk) },
        close: async () => { await this.shutdown() },
        abort: async () => {
          this.shutdownSent = true
          await this.transport.destroy(new Error('aborted'))
        }
      }),
      closed: this.closed,
      close: async () => { await this.close() },
      [kHandleRef]: (held: boolean) => { this.transport.hold(held) },
      // Nothing more is sent after it, a close_notify included.
      ...(this.transport.reset === undefined ? {} : { reset: async () => { this.shutdownSent = true; await this.transport.reset?.() } }),
      setNoDelay: this.transport.setNoDelay,
      setKeepAlive: this.transport.setKeepAlive,
      remoteAddress: addresses.remoteAddress,
      remotePort: addresses.remotePort,
      localAddress: addresses.localAddress,
      localPort: addresses.localPort
    }
    return socket as unknown as TcpSocket
  }
}
