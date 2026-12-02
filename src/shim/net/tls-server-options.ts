// Node's tls.createServer options, translated into what orivon.net.listenSecure
// takes. The broker serves the one certificate and key it is given and runs
// every handshake; this file decides what to ask for. An option the broker
// cannot honour refuses by name when the server is built, never later and
// never silently: an app that passed `SNICallback` expects a certificate
// chosen by name, and would serve the wrong one without knowing. The options
// tls.connect drops without an error (`minVersion`, `ciphers`, ...) are
// dropped here too.

import type { SecureListenOptions } from '../../contracts/capability-api.js'
import { refuseShim, type OrivonShimError } from '../errors.js'
import { alpnList, pemText, single, unsupported } from './tls-options.js'

/** What a listener asks the broker for besides its port and scope. */
export type BrokerListenTlsOptions = Omit<SecureListenOptions, 'port' | 'scope'>

/** Options that change what a server does and that the broker has no field for: each with the reason to show. */
const NOT_OFFERED: ReadonlyArray<readonly [name: string, why: string]> = [
  ['SNICallback', 'Orivon serves the one certificate it is given and does not offer choosing a certificate by the name a client sent. Pass cert and key, or run one server per name.'],
  ['ALPNCallback', 'Orivon does not offer choosing the protocol with a callback. Pass ALPNProtocols, in order of preference.'],
  ['secureContext', 'Orivon does not offer a prebuilt context: a native context cannot cross to the broker. Pass its ca, cert, key, pfx and passphrase options instead.'],
  ['sessionTimeout', 'Orivon does not offer session-resumption options on a TLS listener.'],
  ['ticketKeys', 'Orivon does not offer session-ticket options on a TLS listener.'],
  ['pskCallback', 'Orivon does not offer pre-shared-key TLS.']
]

const ONE_PEM = 'Orivon serves one certificate and one key: pass one PEM string or Buffer each (a certificate chain is one string), and a key\'s passphrase in the passphrase option.'

/** The `tls.Server` methods that need a second context, or a swap of the running one. */
const SERVER_METHODS = {
  addContext: 'Orivon serves the one certificate it is given and does not offer another for a name.',
  setSecureContext: 'Orivon does not offer replacing a running listener\'s certificate. Close the server and listen again with the new cert and key.',
  setTicketKeys: 'Orivon does not offer session-ticket options on a TLS listener.',
  getTicketKeys: 'Orivon does not offer session-ticket options on a TLS listener.'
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
 * `rejectUnauthorized` and `ALPNProtocols`. Refused: the `NOT_OFFERED` options,
 * more than one certificate or key, and a `{ pem, passphrase }` or
 * `{ buf, passphrase }` object.
 */
export function planSecureListen (options: Record<string, unknown>, api: string): BrokerListenTlsOptions {
  for (const [name, why] of NOT_OFFERED) {
    const value = options[name]
    if (value !== undefined && value !== null) throw unsupported(api, `the '${name}' option`, why)
  }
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
    broker.ca = ca as string | string[]
  }
  if (options.requestCert === true) broker.requestCert = true
  if (options.rejectUnauthorized === false) broker.rejectUnauthorized = false
  const alpn = alpnList(options.ALPNProtocols)
  if (alpn !== undefined && alpn.length > 0) broker.alpnProtocols = alpn
  return broker
}
