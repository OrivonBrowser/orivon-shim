// `tls.createSecureContext` as Node answers it: the options held and checked for their types (../net/tls-context.ts),
// and what a context cannot be built from (a certificate or key that does not read, a pair that does not match, a
// cipher list or a curve that names nothing) refused at once, by the engine that will use it.

import { createSecureContext as holdSecureContext, tlsExports, type SecureContextInstance } from '../net/tls-context.js'
import { engineContext } from './context.js'
import { loadTlsEngineSync } from './engine.js'

/** The options OpenSSL reads and can refuse. */
const READ = ['cert', 'key', 'pfx', 'ca', 'crl', 'dhparam', 'sigalgs'] as const

function refusable (options: Record<string, unknown>): boolean {
  return READ.some((name) => options[name] !== undefined && options[name] !== null) ||
    (options.ciphers !== undefined && options.ciphers !== null && options.ciphers !== tlsExports.DEFAULT_CIPHERS) ||
    (options.ecdhCurve !== undefined && options.ecdhCurve !== 'auto')
}

export function createSecureContext (options?: unknown): SecureContextInstance {
  const context = holdSecureContext(options)
  if (refusable((options || {}) as Record<string, unknown>)) engineContext(loadTlsEngineSync(), context)
  return context
}
