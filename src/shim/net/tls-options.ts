// Node's tls.connect options, translated into what orivon.net.connectSecure
// takes, and the post-handshake verdict a TLSSocket reports. The broker does
// the handshake and the verification it was asked for; this file decides
// what to ask for and, when the app brings its own checkServerIdentity,
// finishes verification the way Node's onConnectSecure does.

import { Buffer } from 'buffer'
import type { SecureConnectOptions } from '../../contracts/capability-api.js'
import type { PeerCertificate, SecureHandshake } from '../../contracts/handles.js'
import { isIP } from './isip.js'
import { refuseShim, type OrivonShimError } from '../errors.js'
import { heldCredentials, invalidContext, type HeldCredentials, type HeldPem } from './tls-context.js'
import { bundledRootCertificates } from './root-certificates.js'
import { verificationError } from './tls-verify-errors.js'
import { defaultCaOption } from './tls-default-ca.js'
import { extraCACertificates } from './tls-extra-ca.js'

export type BrokerTlsOptions = Omit<SecureConnectOptions, 'host' | 'port'>
/** The most entries the browser takes in a `ca`. */
const BROKER_CA_ENTRIES = 64
type IdentityCheck = (hostname: string, cert: Record<string, unknown>) => unknown

/** What one TLS connection asks the broker for, and what the shim enforces after it answers. */
export interface TlsPlan {
  readonly broker: BrokerTlsOptions
  /** The app's own `rejectUnauthorized`: anything but `false` means verify. */
  readonly rejectUnauthorized: boolean
  readonly checkServerIdentity: IdentityCheck | undefined
}

/** A TLSSocket's view of the handshake, including the error that must destroy it. */
export interface TlsVerdict {
  readonly authorized: boolean
  readonly authorizationError: string | null
  readonly error: Error | undefined
  /** What the app's `checkServerIdentity` threw, as it threw it: Node leaves that uncaught, and the socket without a verdict. */
  readonly thrown?: { readonly value: unknown }
}

const decoder = new TextDecoder()

/** A PEM value as Node accepts it (string or Buffer), as a string; undefined for anything else. */
export function pemText (value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return decoder.decode(value)
  return undefined
}

/** Node's `cert`/`key`/`pfx` may be a one-element array, or objects carrying their own passphrase; the broker takes one of each. */
export function single (value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value
}

/** Each name of a list in wire format (length-prefixed), with the offset of its length byte. */
export function alpnEntries (wire: Uint8Array): Array<{ at: number, name: Uint8Array }> {
  const entries: Array<{ at: number, name: Uint8Array }> = []
  for (let at = 0; at < wire.length;) {
    const length = wire[at] ?? 0
    entries.push({ at, name: wire.subarray(at + 1, at + 1 + length) })
    at += 1 + length
  }
  return entries
}

/** ALPNProtocols as Node takes it: an array of strings or buffers, or one buffer in wire format (length-prefixed). */
export function alpnList (value: unknown): string[] | undefined {
  if (Array.isArray(value)) return value.map(pemText).filter((entry): entry is string => entry !== undefined)
  if (!(value instanceof Uint8Array)) return undefined
  return alpnEntries(value).map(({ name }) => decoder.decode(name))
}

export function unsupported (api: string, what: string, why: string): OrivonShimError {
  return refuseShim(api, 'unimplemented', `${api}: ${what} is not available -- ${why}`)
}

/** The credential fields, or the named refusal for a shape the broker has no single field for. */
function credentials (options: Record<string, unknown>, api: string): Partial<Record<'cert' | 'key' | 'passphrase', string>> & { pfx?: Uint8Array } | OrivonShimError {
  const out: Partial<Record<'cert' | 'key' | 'passphrase', string>> & { pfx?: Uint8Array } = {}
  if (typeof options.passphrase === 'string') out.passphrase = options.passphrase
  for (const field of ['cert', 'key'] as const) {
    const raw = single(options[field])
    if (raw === undefined || raw === null) continue
    const entry = typeof raw === 'object' && !(raw instanceof Uint8Array) && !Array.isArray(raw) ? raw as { pem?: unknown, passphrase?: unknown } : { pem: raw }
    const text = pemText(entry.pem)
    if (text === undefined) return unsupported(api, `this '${field}' shape`, 'pass one PEM string or Buffer.')
    out[field] = text
    if (typeof entry.passphrase === 'string') out.passphrase = entry.passphrase
  }
  const pfx = single(options.pfx)
  if (pfx !== undefined && pfx !== null) {
    const entry = pfx instanceof Uint8Array ? { buf: pfx } : pfx as { buf?: unknown, passphrase?: unknown }
    if (!(entry.buf instanceof Uint8Array)) return unsupported(api, "this 'pfx' shape", 'pass one PKCS#12 Buffer.')
    out.pfx = new Uint8Array(entry.buf)
    if (typeof entry.passphrase === 'string') out.passphrase = entry.passphrase
  }
  return out
}

/**
 * Builds the plan for `options`, or the named refusal. Refused: a wrapped
 * socket and a credential array holding more than one entry, which only the
 * shim's own TLS applies (../tls-engine/route.ts). A `secureContext` that is no SecureContext
 * throws Node's own error. One that is takes the place of the options it was
 * built from, as in Node: `ca`, `cert`, `key`, `pfx` and `passphrase` are
 * read from it and the same fields of `options` are ignored. Its trust is what
 * it was when the context was made, so the list `setDefaultCACertificates` holds
 * now is never added to a call that names a `secureContext`.
 */
export function planTls (options: Record<string, unknown>, api: string): TlsPlan | OrivonShimError {
  if (options.socket !== undefined && options.socket !== null) {
    return unsupported(api, 'upgrading an existing socket (the `socket` option, STARTTLS)',
      'orivon.net.connectSecure opens a connection that is TLS from its first byte, and has no operation that upgrades a plain one in place.')
  }
  let source = options
  let contextTrust = false
  if (options.secureContext) {
    const held = heldCredentials(options.secureContext)
    if (held === undefined) throw invalidContext()
    // Trust of its own and the built-in roots together is one list to the browser, which replaces its store with it.
    const ca = held.trustsCaAndRoots ? [...rootsOf(held), ...(held.ca as HeldPem[])] : held.ca
    source = { ...options, ca, cert: held.cert, key: held.key, pfx: held.pfx, passphrase: undefined }
    contextTrust = true
  }
  const check = options.checkServerIdentity
  if (check !== undefined && typeof check !== 'function') {
    return unsupported(api, 'a checkServerIdentity that is not a function', 'pass a function, as Node requires.')
  }
  const creds = credentials(source, api)
  if (creds instanceof Error) return creds

  const broker: Partial<Record<keyof BrokerTlsOptions, unknown>> = { ...creds }
  const rejectUnauthorized = options.rejectUnauthorized !== false
  // A custom identity check replaces the default one, as in Node, so the
  // broker must not refuse on the default check first: the shim enforces the
  // chain and runs the app's check itself (verdictFor below).
  if (!rejectUnauthorized || check !== undefined) broker.rejectUnauthorized = false
  if (source.ca !== undefined && source.ca !== null) {
    const ca = Array.isArray(source.ca) ? source.ca.map(pemText) : pemText(source.ca)
    if (Array.isArray(ca) ? ca.includes(undefined) : ca === undefined) return unsupported(api, "this 'ca' shape", 'pass PEM strings or Buffers.')
    broker.ca = caOption(ca as string | string[])
  } else {
    // A call that names no `ca` trusts Node's default list, which `tls.setDefaultCACertificates` replaces. A
    // `secureContext` never reaches the list as it is now: its trust was fixed when the context was made.
    const configured = contextTrust ? undefined : defaultCaOption()
    // The browser's store is replaced by a `ca`, so the extra roots go with Node's own.
    if (configured !== undefined) broker.ca = configured
    else if (extraCACertificates().length > 0) broker.ca = caOption([...bundledRootCertificates(), ...extraCACertificates()].join('\n'))
  }
  // An address is never sent as SNI (RFC 6066); Node warns and will drop it.
  if (typeof options.servername === 'string' && isIP(options.servername) === 0) broker.servername = options.servername
  const alpn = alpnList(options.ALPNProtocols)
  if (alpn !== undefined && alpn.length > 0) broker.alpnProtocols = alpn
  return { broker: broker as BrokerTlsOptions, rejectUnauthorized, checkServerIdentity: check as IdentityCheck | undefined }
}

/** The default roots a context trusts beside its own `ca`: the list `setDefaultCACertificates` had set, else Node's. */
function rootsOf (held: HeldCredentials): readonly string[] {
  const list = held.rootsCa
  return list === undefined ? [...bundledRootCertificates(), ...extraCACertificates()] : typeof list === 'string' ? [list] : list
}

/** The browser takes 64 entries at most, and one entry may hold any number of certificates: a longer list is joined. */
export function caOption (ca: string | readonly string[]): string | readonly string[] {
  return typeof ca !== 'string' && ca.length > BROKER_CA_ENTRIES ? ca.join('\n') : ca
}

/** The certificate in Node's getPeerCertificate() shape: its bytes as Buffers. `{}` when the peer presented none, as in Node. */
export function nodePeerCertificate (cert: PeerCertificate | null | undefined): Record<string, unknown> {
  if (cert === null || cert === undefined) return {}
  const shaped: Record<string, unknown> = { ...cert, subject: { ...cert.subject }, issuer: { ...cert.issuer }, raw: Buffer.from(cert.raw) }
  if (cert.pubkey !== undefined) shaped.pubkey = Buffer.from(cert.pubkey)
  return shaped
}

/**
 * What the TLSSocket reports once the broker's handshake completed, and the
 * error that must destroy it before a byte is written, if any.
 *
 * With no custom check, the broker already applied the app's own
 * `rejectUnauthorized`, so its report stands. With one, the broker was told
 * not to refuse, and this runs Node's order: a chain error decides alone;
 * otherwise the app's check replaces the default hostname check. The broker
 * reports a hostname failure only as ERR_TLS_CERT_ALTNAME_INVALID -- Node's
 * default check has no other code -- so that code means the chain was fine.
 */
export function verdictFor (handshake: Partial<SecureHandshake>, plan: TlsPlan, identityHost: string): TlsVerdict {
  // A broker that reports no facts verified by default and refused on failure.
  const authorized = handshake.authorized ?? true
  const reported = handshake.authorizationError ?? 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
  const check = plan.checkServerIdentity
  if (check === undefined) return { authorized, authorizationError: authorized ? null : reported, error: undefined }

  let error: Error | undefined
  if (!authorized && reported !== 'ERR_TLS_CERT_ALTNAME_INVALID') {
    error = verificationError(reported)
  } else {
    let result: unknown
    try {
      result = check(identityHost, nodePeerCertificate(handshake.peerCertificate))
    } catch (thrown) {
      // Node's onConnectSecure does not catch it: the throw is the process's uncaught exception, 'secureConnect' is
      // never emitted, and the socket is neither authorized nor given an authorization error.
      return { authorized: false, authorizationError: null, error: undefined, thrown: { value: thrown } }
    }
    // As Node, any truthy answer refuses, not only an Error.
    error = result ? result as Error : undefined
  }
  if (error === undefined) return { authorized: true, authorizationError: null, error: undefined }
  const code = (error as { code?: unknown }).code
  return { authorized: false, authorizationError: typeof code === 'string' ? code : error.message, error: plan.rejectUnauthorized ? error : undefined }
}
