// An engine context (an SSL_CTX) built from what a SecureContext holds (../net/tls-context.ts), in the order
// Node's `configSecureContext` applies it. One engine context is kept for each state of a SecureContext, so the
// connections of one server share its session cache and ticket keys, as Node's share one SSL_CTX.

import { Buffer } from 'buffer'
import { codedError } from '../node-errors.js'
import { bundledRootCertificates } from '../net/root-certificates.js'
import { extraCACertificates } from '../net/tls-extra-ca.js'
import { contextState, invalidContext, type ContextState, type HeldPem } from '../net/tls-context.js'
import type { TlsEngine } from './engine.js'

const built = new WeakMap<ContextState, { revision: number, handle: number }>()
const rootsLoaded = new WeakSet<TlsEngine>()
const registry = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<{ engine: TlsEngine, handle: number }>(({ engine, handle }) => { engine.call('ctx_free', handle) })
  : undefined

const encoder = new TextEncoder()

function pemBytes (pem: HeldPem): Uint8Array {
  return typeof pem === 'string' ? encoder.encode(pem) : pem
}

function failure (engine: TlsEngine, fallback: string): Error {
  return engine.takeError() ?? codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', fallback)
}

function loadRoots (engine: TlsEngine): void {
  if (rootsLoaded.has(engine)) return
  engine.withBytes(encoder.encode([...bundledRootCertificates(), ...extraCACertificates()].join('\n')), (pointer, length) => engine.call('roots_add', pointer, length))
  rootsLoaded.add(engine)
}

/** Applies `state` to the new context `handle`; throws Node's error for what OpenSSL refuses. */
function configure (engine: TlsEngine, handle: number, state: ContextState): void {
  const check = (ok: number, what: string): void => {
    if (ok <= 0) throw failure(engine, what)
  }
  const string = (name: string, value: string, what: string): void => {
    check(engine.withString(value, (pointer) => engine.call(name, handle, pointer)), what)
  }
  const bytes = (name: string, value: Uint8Array, what: string, ...rest: number[]): void => {
    check(engine.withBytes(value, (pointer, length) => engine.call(name, handle, pointer, length, ...rest)), what)
  }
  const { tuning } = state
  if (tuning.cipherSuites !== undefined) string('ctx_ciphersuites', tuning.cipherSuites, 'no cipher match')
  // An empty list means TLS 1.3 alone, which the version range already says.
  if (tuning.ciphers !== undefined && tuning.ciphers !== '') string('ctx_cipher_list', tuning.ciphers, 'no cipher match')

  // A list from `setDefaultCACertificates` replaces the built-in roots: it goes into the context's own, empty store.
  if (state.roots) {
    const list = state.rootsCa
    if (list === undefined) {
      loadRoots(engine)
      engine.call('ctx_use_roots', handle)
    }
    for (const pem of typeof list === 'string' ? [list] : list ?? []) bytes('ctx_add_ca', encoder.encode(pem), 'bad ca')
  }
  for (const pem of state.ca) {
    const result = engine.withBytes(pemBytes(pem), (pointer, length) => engine.call('ctx_add_ca', handle, pointer, length))
    if (result < 0) throw failure(engine, 'bad ca')
  }
  if (tuning.partialChain === true) engine.call('ctx_partial_chain', handle)
  for (const pem of state.cert) bytes('ctx_use_cert_chain', pemBytes(pem), 'bad certificate')
  for (const { pem, passphrase } of state.key) {
    check(engine.withString(passphrase, (pass) => engine.withBytes(pemBytes(pem), (pointer, length) =>
      engine.call('ctx_use_key', handle, pointer, length, pass))), 'bad key')
  }
  if (tuning.sigalgs !== undefined) string('ctx_sigalgs', tuning.sigalgs, 'no suitable signature algorithm')
  if (tuning.curve !== undefined && tuning.curve !== 'auto') {
    const ok = engine.withString(tuning.curve, (pointer) => engine.call('ctx_groups', handle, pointer))
    if (ok <= 0) { engine.clearErrors(); throw codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to set ECDH curve') }
  }
  if (tuning.dh !== undefined) {
    const result = tuning.dh === true
      ? engine.call('ctx_dh', handle, 0, 0)
      : engine.withBytes(pemBytes(tuning.dh), (pointer, length) => engine.call('ctx_dh', handle, pointer, length))
    if (result === -2) throw codedError(Error, 'ERR_INVALID_ARG_VALUE', "The property 'options.dhparam' is invalid. DH parameter is less than 1024 bits")
  }
  for (const pem of tuning.crl) {
    if (engine.withBytes(pemBytes(pem), (pointer, length) => engine.call('ctx_add_crl', handle, pointer, length)) <= 0) {
      engine.clearErrors()
      throw codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to parse CRL')
    }
  }
  if (tuning.sessionIdContext !== undefined) bytes('ctx_session_id_context', encoder.encode(tuning.sessionIdContext), 'bad session id context')
  for (const { buf, passphrase } of state.pfx) {
    const ok = engine.withString(passphrase, (pass) => engine.withBytes(buf, (pointer, length) => engine.call('ctx_use_pfx', handle, pointer, length, pass)))
    if (ok <= 0) {
      // Node throws OpenSSL's reason for a bundle it cannot open, with no code.
      const { reason } = failure(engine, 'unable to load PFX certificate') as Error & { reason?: string }
      throw new Error(reason || 'unable to load PFX certificate')
    }
  }
  // A mask holding bit 31 (SSL_OP_ALL) is negative as `|` makes it, and the engine reads a negative number as none.
  if (tuning.options !== undefined) engine.call('ctx_options', handle, tuning.options < 0 ? tuning.options >>> 0 : tuning.options)
  if (tuning.ticketKeys !== undefined) engine.withBytes(tuning.ticketKeys, (pointer) => engine.call('ctx_ticket_keys', handle, pointer))
  if (tuning.sessionTimeout !== undefined) engine.call('ctx_session_timeout', handle, tuning.sessionTimeout)
  engine.clearErrors()
}

/** The engine context of a SecureContext, built on first use and again after the SecureContext changes. */
export function engineContext (engine: TlsEngine, secureContext: unknown): number {
  const state = contextState(secureContext)
  if (state === undefined) throw invalidContext()
  const found = built.get(state)
  if (found !== undefined && found.revision === state.revision) return found.handle
  engine.clearErrors()
  const handle = engine.call('ctx_new', state.minProto, state.maxProto) >>> 0
  if (handle === 0) throw failure(engine, 'unable to create a TLS context')
  try {
    configure(engine, handle, state)
  } catch (error) {
    engine.call('ctx_free', handle)
    throw error
  }
  built.set(state, { revision: state.revision, handle })
  registry?.register(state, { engine, handle })
  return handle
}

/** The 48 ticket keys a context uses: Node's `server.getTicketKeys()`. */
export function ticketKeysOf (engine: TlsEngine, handle: number): Buffer {
  return engine.bytes('ctx_get_ticket_keys', handle) ?? Buffer.alloc(48)
}
