// The server side of `tls.createServer` and `https.createServer`: what one server holds. Its SecureContext, the
// contexts `addContext` adds, its ticket keys and the options each connection reads. Every server runs on the engine
// over `orivon.net.listen`, so all of it can change at any time, listening or not, as in Node.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { invalidArgType } from '../arg-errors.js'
import type { SecureContextInstance } from '../net/tls-context.js'
import { createSecureContext } from './secure-context.js'

export const DEFAULT_HANDSHAKE_TIMEOUT = 120_000

/** What `setSecureContext` replaces as a whole, as Node's does: an absent one is cleared. */
const CONTEXT_OPTIONS = [
  'pfx', 'key', 'passphrase', 'cert', 'ca', 'minVersion', 'maxVersion', 'secureProtocol', 'crl', 'sigalgs', 'ciphers',
  'ecdhCurve', 'dhparam', 'honorCipherOrder', 'secureOptions'
] as const

/** Node's checks of the options a server takes besides those of its context. */
function checkServerOptions (options: Record<string, unknown>): void {
  const { ALPNCallback, ALPNProtocols, SNICallback, pskCallback, pskIdentityHint, handshakeTimeout } = options
  if (ALPNCallback) {
    if (ALPNProtocols) throw codedError(TypeError, 'ERR_TLS_ALPN_CALLBACK_WITH_PROTOCOLS', 'The ALPNCallback and ALPNProtocols TLS options are mutually exclusive')
    if (typeof ALPNCallback !== 'function') throw invalidArgType('options.ALPNCallback', 'of type function', ALPNCallback)
  }
  if (handshakeTimeout && typeof handshakeTimeout !== 'number') throw invalidArgType('options.handshakeTimeout', 'of type number', handshakeTimeout)
  if (SNICallback && typeof SNICallback !== 'function') throw invalidArgType('options.SNICallback', 'of type function', SNICallback)
  if (pskCallback && typeof pskCallback !== 'function') throw invalidArgType('options.pskCallback', 'of type function', pskCallback)
  if (pskIdentityHint && typeof pskIdentityHint !== 'string') throw invalidArgType('options.pskIdentityHint', 'of type string', pskIdentityHint)
}

function copyOf (keys: ArrayBufferView): Buffer {
  return Buffer.from(keys.buffer.slice(keys.byteOffset, keys.byteOffset + keys.byteLength))
}

export class SecureListenerState {
  /** The options a connection reads. */
  options: Record<string, unknown>
  private context: SecureContextInstance
  private keys: Buffer = Buffer.alloc(0)
  private readonly names: Array<{ pattern: RegExp, context: SecureContextInstance }> = []

  constructor (options: Record<string, unknown>) {
    checkServerOptions(options)
    this.options = options
    this.context = this.build(options)
  }

  /** A server builds its context from `cert`, `key` and the rest: Node's ignores a `secureContext` option. */
  private build (options: Record<string, unknown>): SecureContextInstance {
    // Keys nobody gave are new with each context, as Node's are.
    const ticketKeys = options.ticketKeys ?? globalThis.crypto.getRandomValues(new Uint8Array(48))
    const context = createSecureContext({ ...options, honorCipherOrder: options.honorCipherOrder === undefined ? true : Boolean(options.honorCipherOrder), ticketKeys })
    this.keys = copyOf(ticketKeys as ArrayBufferView) // The context has checked them.
    return context
  }

  secureContext (): SecureContextInstance {
    return this.context
  }

  /** The context of a name a client asked for: the last `addContext` pattern that matches. */
  contextFor (servername: string): SecureContextInstance | undefined {
    for (let at = this.names.length - 1; at >= 0; at--) {
      if (this.names[at]!.pattern.test(servername)) return this.names[at]!.context
    }
    return undefined
  }

  get handshakeTimeout (): number {
    return (this.options.handshakeTimeout as number | undefined) || DEFAULT_HANDSHAKE_TIMEOUT
  }

  addContext (servername: unknown, context: unknown): void {
    if (typeof servername !== 'string' || servername === '') {
      throw codedError(Error, 'ERR_TLS_REQUIRED_SERVER_NAME', '"servername" is required for Server.addContext')
    }
    const holder = typeof context === 'object' && context !== null && 'context' in context ? context as SecureContextInstance : createSecureContext(context)
    // Node's pattern: everything but `*` is literal, and `*` stands for one label or part of one.
    const source = servername.replace(/[.^$+?\-\\[\]{}()|]/g, '\\$&').replaceAll('*', '[^.]*')
    this.names.push({ pattern: new RegExp(`^${source}$`, 'i'), context: holder })
  }

  setSecureContext (options: unknown): void {
    if (typeof options !== 'object' || options === null) throw invalidArgType('options', 'of type object', options)
    const given = options as Record<string, unknown>
    const next: Record<string, unknown> = { ...this.options }
    for (const name of CONTEXT_OPTIONS) next[name] = given[name]
    // Node keeps these when the new options name none.
    for (const name of ['sessionIdContext', 'sessionTimeout', 'ticketKeys'] as const) {
      if (given[name]) next[name] = given[name]
    }
    this.context = this.build(next)
    this.options = next
  }

  setTicketKeys (keys: unknown): void {
    if (!ArrayBuffer.isView(keys)) throw invalidArgType('buffer', 'an instance of Buffer, TypedArray, or DataView', keys)
    if (keys.byteLength !== 48) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'Session ticket keys must be a 48-byte buffer')
    this.keys = copyOf(keys)
    this.context.context.setTicketKeys(this.keys)
  }

  getTicketKeys (): Buffer {
    return Buffer.from(this.keys)
  }
}
