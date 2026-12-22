// The server side of `tls.createServer` and `https.createServer`: which route a listener takes, and, on the
// engine, what one server holds: its SecureContext, the contexts `addContext` adds and its ticket keys. The route
// is settled when the server listens, so `addContext`, `setSecureContext` and `setTicketKeys` move a server that
// has not listened yet onto the engine.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import { createSecureContext, type SecureContextInstance } from '../net/tls-context.js'
import { listenNeedsEngine } from './route.js'
import { planSecureListen, refuseServerMethod, type BrokerListenTlsOptions } from '../net/tls-server-options.js'

export const DEFAULT_HANDSHAKE_TIMEOUT = 120_000

export class SecureListenerState {
  /** What the browser's listener is given, or undefined on the engine. */
  broker: BrokerListenTlsOptions | undefined
  /** Set once the server has asked for its port: the route is settled. */
  listening = false
  /** The options a connection on the engine reads. */
  options: Record<string, unknown>
  private context: SecureContextInstance | undefined
  private keys: Buffer | undefined
  private readonly names: Array<{ pattern: RegExp, context: SecureContextInstance }> = []

  constructor (options: Record<string, unknown>, private readonly api: string) {
    this.options = options
    if (listenNeedsEngine(options)) this.useEngine()
    else this.broker = planSecureListen(options, api)
  }

  get onEngine (): boolean { return this.broker === undefined }

  private useEngine (): void {
    this.broker = undefined
    this.context = this.build(this.options)
  }

  /** A server builds its context from `cert`, `key` and the rest: Node's ignores a `secureContext` option. */
  private build (options: Record<string, unknown>): SecureContextInstance {
    return createSecureContext({ honorCipherOrder: true, ...options, ticketKeys: options.ticketKeys ?? this.ticketKeys() })
  }

  private ticketKeys (): Buffer {
    if (this.keys === undefined) this.keys = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(48)))
    return this.keys
  }

  private move (method: 'addContext' | 'setSecureContext' | 'setTicketKeys' | 'getTicketKeys'): void {
    if (this.onEngine) return
    if (this.listening) throw refuseServerMethod(this.api === 'tls.createServer' ? 'tls.Server' : 'https.Server', method)
    this.useEngine()
  }

  secureContext (): SecureContextInstance {
    return this.context!
  }

  /** The context of a name a client asked for: the last `addContext` pattern that matches. */
  contextFor (servername: string): SecureContextInstance | undefined {
    for (let at = this.names.length - 1; at >= 0; at--) {
      if (this.names[at]!.pattern.test(servername)) return this.names[at]!.context
    }
    return undefined
  }

  get handshakeTimeout (): number {
    const { handshakeTimeout } = this.options
    if (handshakeTimeout === undefined) return DEFAULT_HANDSHAKE_TIMEOUT
    if (typeof handshakeTimeout !== 'number') throw invalidArgType('options.handshakeTimeout', 'of type number', handshakeTimeout)
    return handshakeTimeout
  }

  addContext (servername: unknown, context: unknown): void {
    if (typeof servername !== 'string' || servername === '') {
      throw codedError(Error, 'ERR_TLS_REQUIRED_SERVER_NAME', '"servername" is required for Server.addContext')
    }
    this.move('addContext')
    const holder = typeof context === 'object' && context !== null && 'context' in context ? context as SecureContextInstance : createSecureContext(context)
    // Node's pattern: everything but `*` is literal, and `*` stands for one label or part of one.
    const source = servername.replace(/[.^$+?\-\\[\]{}()|]/g, '\\$&').replaceAll('*', '[^.]*')
    this.names.push({ pattern: new RegExp(`^${source}$`, 'i'), context: holder })
  }

  setSecureContext (options: unknown): void {
    if (typeof options !== 'object' || options === null) throw invalidArgType('options', 'of type object', options)
    this.move('setSecureContext')
    this.options = { ...this.options, ...options as Record<string, unknown> }
    for (const name of ['cert', 'key', 'ca', 'pfx', 'passphrase'] as const) {
      this.options[name] = (options as Record<string, unknown>)[name]
    }
    this.context = this.build(this.options)
  }

  setTicketKeys (keys: unknown): void {
    if (!ArrayBuffer.isView(keys)) throw invalidArgType('buffer', 'an instance of Buffer, TypedArray, or DataView', keys)
    if (keys.byteLength !== 48) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'Session ticket keys must be a 48-byte buffer')
    this.move('setTicketKeys')
    this.keys = Buffer.from(keys.buffer.slice(keys.byteOffset, keys.byteOffset + keys.byteLength))
    this.context!.context.setTicketKeys(this.keys)
  }

  getTicketKeys (): Buffer {
    this.move('getTicketKeys')
    return Buffer.from(this.ticketKeys())
  }
}
