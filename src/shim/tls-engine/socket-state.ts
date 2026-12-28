// What an engine TLSSocket answers about its connection: Node's `TLSSocket` methods over ./connection.ts.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { localCertificate, peerCertificate } from './certificate.js'
import { engineContext } from './context.js'
import type { TlsConnection } from './connection.js'
import { verifyName } from './verify.js'

export interface CipherInfo { name: string, standardName: string, version: string }

/** A TLSSocket's engine side: the connection once it exists, and what was asked of it before. */
export class EngineSocket {
  conn: TlsConnection | undefined
  /** The session the handshake made, as `getSession()` answers it. */
  sessionData: Buffer | undefined
  /** Applied to the connection when it is made. */
  readonly pending: { maxSendFragment?: number, trace?: boolean, session?: Buffer, renegotiationOff?: boolean, keyCert?: unknown } = {}
  /** `'session'` events wait for the peer to be verified, as Node's do. */
  private verified = false
  private held: Buffer[] = []
  private readonly emit: (event: 'session', session: Buffer) => void

  constructor (emit: (event: 'session', session: Buffer) => void) {
    this.emit = emit
  }

  newSession (session: Buffer): void {
    this.sessionData = session
    if (this.verified) this.emit('session', session)
    else this.held.push(session)
  }

  releaseSessions (): void {
    this.verified = true
    for (const session of this.held.splice(0)) this.emit('session', session)
  }

  peerCertificate (detailed: boolean): Record<string, unknown> {
    const json = this.conn?.text('peer_chain')
    return json === undefined ? {} : peerCertificate(json, detailed)
  }

  certificate (): Record<string, unknown> {
    const json = this.conn?.text('local_certificate')
    return json === undefined ? {} : localCertificate(json)
  }

  protocol (): string | null {
    return this.conn?.text('protocol') ?? null
  }

  cipher (): CipherInfo | undefined {
    const text = this.conn?.text('cipher')
    if (text === undefined) return undefined
    const [name = '', standardName = '', version = ''] = text.split('\n')
    return { name, standardName, version }
  }

  session (): Buffer | undefined {
    return this.conn?.bytes('session') ?? this.sessionData
  }

  setServername (name: string): void {
    if (this.conn !== undefined && !this.conn.isHandshaken) this.conn.engine.withString(name, (pointer) => this.conn!.call('conn_set_name', pointer))
  }

  setKeyCert (secureContext: unknown): void {
    const conn = this.conn
    if (conn === undefined || conn.isHandshaken) this.pending.keyCert = secureContext
    else {
      conn.hold(secureContext)
      conn.call('conn_set_key_cert', engineContext(conn.engine, secureContext))
    }
  }

  setSession (session: unknown): void {
    const bytes = typeof session === 'string' ? Buffer.from(session, 'latin1') : ArrayBuffer.isView(session) ? Buffer.from(session.buffer, session.byteOffset, session.byteLength) : undefined
    if (bytes === undefined) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "session" argument must be an instance of Buffer, TypedArray, or DataView')
    if (this.conn !== undefined && !this.conn.isHandshaken) this.conn.give('conn_set_session', bytes)
    else this.pending.session = bytes
  }

  ticket (): Buffer | undefined {
    return this.conn?.bytes('ticket')
  }

  isReused (): boolean {
    return this.conn !== undefined && this.conn.call('reused') === 1
  }

  ephemeralKeyInfo (): Record<string, unknown> | null {
    if (this.conn === undefined) return null
    const text = this.conn.text('ephemeral') ?? ''
    if (text === '') return {}
    const [type, name, size] = text.split('\n')
    return { type, ...(name === '' ? {} : { name }), size: Number(size) }
  }

  finished (peer: boolean): Buffer | undefined {
    return this.conn?.bytes('finished', peer ? 1 : 0)
  }

  exportKeyingMaterial (length: unknown, label: unknown, context?: unknown): Buffer {
    if (typeof length !== 'number') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "length" argument must be of type number. Received ${typeof length}`)
    if (!Number.isInteger(length) || length < 1) {
      throw codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "length" is out of range. It must be an integer >= 1. Received ${String(length)}`)
    }
    if (typeof label !== 'string') throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "label" argument must be of type string')
    if (context !== undefined && !ArrayBuffer.isView(context)) throw codedError(TypeError, 'ERR_INVALID_ARG_TYPE', 'The "context" argument must be an instance of Buffer, TypedArray, or DataView')
    const conn = this.conn
    if (conn === undefined) throw codedError(Error, 'ERR_TLS_INVALID_STATE', 'TLS socket connection must be securely established')
    const engine = conn.engine
    const encoded = new TextEncoder().encode(label)
    const bytes = context === undefined ? undefined : new Uint8Array(context.buffer, context.byteOffset, context.byteLength)
    const found = engine.withBytes(encoded, (labelPointer, labelLength) => engine.withBytes(bytes ?? new Uint8Array(0), (contextPointer, contextLength) =>
      conn.bytes('export_keying_material', length, labelPointer, labelLength, contextPointer, bytes === undefined ? -1 : contextLength)))
    if (found === undefined) throw engine.takeError() ?? codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'export failed')
    return found
  }

  sharedSigalgs (): string[] {
    const text = this.conn?.text('shared_sigalgs') ?? ''
    return text === '' ? [] : text.split('\n')
  }

  setMaxSendFragment (size: number): boolean {
    if (this.conn === undefined) {
      this.pending.maxSendFragment = size
      return true
    }
    return this.conn.call('set_max_send_fragment', size) === 1
  }

  enableTrace (): void {
    if (this.conn === undefined) this.pending.trace = true
    else this.conn.call('conn_trace')
  }

  verifyResult (): { code: number, name: string, text: string } {
    const code = this.conn?.call('verify_result') ?? 0
    return { code, name: verifyName(code), text: this.conn?.engine.text('verify_text', code) ?? '' }
  }
}
