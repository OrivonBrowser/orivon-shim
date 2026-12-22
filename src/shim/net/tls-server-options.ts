// Node's tls.createServer options, translated into what orivon.net.listenSecure
// takes. The broker serves the one certificate and key it is given and runs
// every handshake; this file decides what to ask for. A server with an option
// the broker cannot honour never comes here: it runs on the shim's own TLS
// (../tls-engine/route.ts).

import type { SecureListenOptions } from '../../contracts/capability-api.js'
import { refuseShim, type OrivonShimError } from '../errors.js'
import { alpnList, caOption, pemText, single, unsupported } from './tls-options.js'

/** What a listener asks the broker for besides its port and scope. */
export type BrokerListenTlsOptions = Omit<SecureListenOptions, 'port' | 'scope'>

const ONE_PEM = 'Orivon serves one certificate and one key: pass one PEM string or Buffer each (a certificate chain is one string), and a key\'s passphrase in the passphrase option.'

/** The `tls.Server` methods that change a certificate or the ticket keys, which the browser's listener cannot do once it listens. */
const ENGINE_FROM_THE_START = 'call it before listen(), or give createServer an option only the shim\'s own TLS applies, such as sessionTimeout'
const SERVER_METHODS = {
  addContext: `Orivon's listener is already serving one certificate: ${ENGINE_FROM_THE_START}.`,
  setSecureContext: `Orivon does not offer replacing the certificate of a listener the browser serves: ${ENGINE_FROM_THE_START}.`,
  setTicketKeys: `The browser holds this listener's ticket keys: ${ENGINE_FROM_THE_START}.`,
  getTicketKeys: `The browser holds this listener's ticket keys: ${ENGINE_FROM_THE_START}.`
} as const

/** The named refusal a `tls.Server` or `https.Server` throws when one of `SERVER_METHODS` is called. */
export function refuseServerMethod (owner: 'tls.Server' | 'https.Server', method: keyof typeof SERVER_METHODS): OrivonShimError {
  const api = `${owner}#${method}`
  return refuseShim(api, 'unimplemented', `${api} is not available -- ${SERVER_METHODS[method]}`)
}

function pemField (options: Record<string, unknown>, field: 'cert' | 'key', api: string): string | undefined {
  const raw = single(options[field])
  if (raw === undefined || raw === null) return undefined
  const text = pemText(raw)
  if (text === undefined) throw unsupported(api, `this '${field}' shape`, ONE_PEM)
  return text
}

/**
 * The options the broker takes for `options`, or a thrown named refusal.
 * Taken: `cert`, `key`, `pfx`, `passphrase`, `ca`, `requestCert`,
 * `rejectUnauthorized` and `ALPNProtocols`. Refused: a value that is neither
 * text nor bytes.
 */
export function planSecureListen (options: Record<string, unknown>, api: string): BrokerListenTlsOptions {
  const broker: { -readonly [K in keyof BrokerListenTlsOptions]: BrokerListenTlsOptions[K] } = {}
  const cert = pemField(options, 'cert', api)
  if (cert !== undefined) broker.cert = cert
  const key = pemField(options, 'key', api)
  if (key !== undefined) broker.key = key
  const pfx = single(options.pfx)
  if (pfx !== undefined && pfx !== null) {
    if (!(pfx instanceof Uint8Array)) throw unsupported(api, "this 'pfx' shape", 'pass one PKCS#12 Buffer, and its passphrase in the passphrase option.')
    broker.pfx = new Uint8Array(pfx)
  }
  if (typeof options.passphrase === 'string') broker.passphrase = options.passphrase
  if (options.ca !== undefined && options.ca !== null) {
    const ca = Array.isArray(options.ca) ? options.ca.map(pemText) : pemText(options.ca)
    if (Array.isArray(ca) ? ca.includes(undefined) : ca === undefined) throw unsupported(api, "this 'ca' shape", 'pass PEM strings or Buffers.')
    broker.ca = caOption(ca as string | string[])
  }
  if (options.requestCert === true) broker.requestCert = true
  if (options.rejectUnauthorized === false) broker.rejectUnauthorized = false
  const alpn = alpnList(options.ALPNProtocols)
  if (alpn !== undefined && alpn.length > 0) broker.alpnProtocols = alpn
  return broker
}
