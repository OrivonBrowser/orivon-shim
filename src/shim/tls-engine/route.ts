// Which connections the browser's TLS (`orivon.net.connectSecure`, `listenSecure`) makes exactly as Node would, and
// which the shim's own engine makes: every option the browser takes no field for, and every event it never reports.

import {
  contextState, createSecureContext, tlsExports, DEFAULT_CIPHERS, DEFAULT_ECDH_CURVE, DEFAULT_MAX_VERSION, DEFAULT_MIN_VERSION,
  type SecureContextInstance
} from '../net/tls-context.js'

/** The client options the browser has no field for. */
const CLIENT_ONLY_ENGINE = [
  'ciphers', 'sigalgs', 'session', 'pskCallback', 'requestOCSP', 'secureProtocol', 'secureOptions', 'crl', 'dhparam',
  'allowPartialTrustChain', 'enableTrace', 'maxSendFragment', 'minDHSize', 'keylog', 'ticketKeys'
] as const

/** The listener options the browser has no field for. */
const SERVER_ONLY_ENGINE = [
  'SNICallback', 'ALPNCallback', 'sessionTimeout', 'ticketKeys', 'pskCallback', 'pskIdentityHint', 'ciphers',
  'sigalgs', 'secureProtocol', 'secureOptions', 'crl', 'dhparam', 'honorCipherOrder', 'allowPartialTrustChain', 'enableTrace',
  'handshakeTimeout', 'sessionIdContext'
] as const

function set (value: unknown): boolean {
  return value !== undefined && value !== null && value !== false
}

/** A version pin or a curve list the browser would not apply. The browser negotiates TLS 1.2 and 1.3 with its own curves. */
function tunedVersions (options: Record<string, unknown>): boolean {
  const { minVersion, maxVersion, ecdhCurve } = options
  return (set(minVersion) && minVersion !== 'TLSv1.2') || (set(maxVersion) && maxVersion !== 'TLSv1.3') || (set(ecdhCurve) && ecdhCurve !== 'auto')
}

/** Whether the app assigned one of `tls`'s four defaults, which only a context built on the engine reads. */
function defaultsAssigned (): boolean {
  return tlsExports.DEFAULT_MIN_VERSION !== DEFAULT_MIN_VERSION || tlsExports.DEFAULT_MAX_VERSION !== DEFAULT_MAX_VERSION ||
    tlsExports.DEFAULT_CIPHERS !== DEFAULT_CIPHERS || tlsExports.DEFAULT_ECDH_CURVE !== DEFAULT_ECDH_CURVE
}

let defaultContext: SecureContextInstance | undefined

/** Whether a SecureContext holds something the browser would not apply. */
export function contextNeedsEngine (secureContext: unknown): boolean {
  const state = contextState(secureContext)
  if (state === undefined) return false
  defaultContext ??= createSecureContext({ ciphers: DEFAULT_CIPHERS })
  const usual = contextState(defaultContext)!.tuning
  const { tuning } = state
  return state.minProto !== 0x0303 || state.maxProto !== 0x0304 ||
    state.cert.length > 1 || state.key.length > 1 || state.pfx.length > 1 ||
    (tuning.ciphers !== undefined && tuning.ciphers !== usual.ciphers) ||
    (tuning.cipherSuites !== undefined && tuning.cipherSuites !== usual.cipherSuites) || tuning.sigalgs !== undefined ||
    (tuning.curve !== undefined && tuning.curve !== 'auto') || tuning.dh !== undefined || tuning.options !== undefined ||
    tuning.ticketKeys !== undefined || tuning.sessionIdContext !== undefined || tuning.sessionTimeout !== undefined ||
    tuning.partialChain === true || tuning.crl.length > 0
}

function several (value: unknown): boolean {
  return Array.isArray(value) && value.length > 1
}

/** What `createSecureContext` reads, and a `secureContext` therefore replaces: Node ignores these beside one. */
const CONTEXT_OPTIONS = [
  'minVersion', 'maxVersion', 'ecdhCurve', 'cert', 'key', 'pfx', 'ciphers', 'sigalgs', 'secureProtocol', 'secureOptions', 'crl',
  'dhparam', 'allowPartialTrustChain', 'ticketKeys'
]

/** Whether `tls.connect(options)` needs the engine. A wrapped `socket` always does: the browser only dials. */
export function connectNeedsEngine (options: Record<string, unknown>): boolean {
  if (set(options.socket) || options.isServer === true || (!set(options.secureContext) && defaultsAssigned())) return true
  let own = options
  if (set(options.secureContext)) {
    if (contextNeedsEngine(options.secureContext)) return true
    own = Object.fromEntries(Object.entries(options).filter(([name]) => !CONTEXT_OPTIONS.includes(name)))
  }
  return tunedVersions(own) || several(own.cert) || several(own.key) || several(own.pfx) || CLIENT_ONLY_ENGINE.some((name) => set(own[name]))
}

/** Whether a listener's options need the engine. */
export function listenNeedsEngine (options: Record<string, unknown>): boolean {
  if (defaultsAssigned() || SERVER_ONLY_ENGINE.some((name) => set(options[name]))) return true
  if (tunedVersions(options) || several(options.cert) || several(options.key) || several(options.pfx)) return true
  // `{ pem, passphrase }` and `{ buf, passphrase }` are Node's shapes for keys and bundles with their own passphrase.
  const wrapped = (value: unknown): boolean => {
    const entry = Array.isArray(value) ? value[0] : value
    return typeof entry === 'object' && entry !== null && !ArrayBuffer.isView(entry)
  }
  return wrapped(options.cert) || wrapped(options.key) || wrapped(options.pfx)
}
