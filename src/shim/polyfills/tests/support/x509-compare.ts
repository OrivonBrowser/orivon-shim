// What the `X509Certificate` tests compare: a call run against Node's class and against the page's, each outcome turned
// into plain data (bytes as hex, dates as ISO text, a key as its SubjectPublicKeyInfo, an object with its prototype and
// key order) so two of them are equal exactly when a program could not tell them apart.

import * as nodeCrypto from 'node:crypto'
import * as page from '../../crypto.js'

// A certificate is read member by member by name, so what a member holds is left untyped.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CertificateClass = new (input: unknown) => Record<string, any>

export const nodeX509 = nodeCrypto.X509Certificate as unknown as CertificateClass
export const pageX509 = page.X509Certificate as unknown as CertificateClass

const hex = (bytes: Uint8Array): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')

export function norm (value: unknown): unknown {
  if (value === undefined) return '(undefined)'
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString()
  if (value instanceof Uint8Array) return `bytes:${hex(value)}`
  if (Array.isArray(value)) return value.map(norm)
  if (typeof value === 'object' && value !== null) {
    const key = value as { type?: unknown, export?: (options: object) => unknown }
    if (typeof key.export === 'function' && typeof key.type === 'string') {
      const text = key.type === 'secret' ? (key.export as () => unknown)() : key.export({ type: key.type === 'public' ? 'spki' : 'pkcs8', format: 'der' })
      return `${key.type} key:${hex(text as Uint8Array)}`
    }
    return Object.fromEntries([['(prototype)', Object.getPrototypeOf(value) === null ? 'null' : 'object'], ...Object.entries(value).map(([name, inner]) => [name, norm(inner)])])
  }
  return value
}

export interface Outcome { returned?: unknown, threw?: Record<string, unknown> }

export function outcome (run: () => unknown): Outcome {
  try {
    return { returned: norm(run()) }
  } catch (error) {
    const failure = error as Error & { code?: unknown, library?: unknown, reason?: unknown }
    return { threw: { constructor: failure.constructor.name, code: failure.code, message: failure.message, library: failure.library, reason: failure.reason } }
  }
}

/** Every public property of a certificate and each method that takes nothing, as outcomes. */
export const PROPERTIES = ['subject', 'subjectAltName', 'issuer', 'issuerCertificate', 'infoAccess', 'validFrom', 'validTo', 'validFromDate', 'validToDate', 'fingerprint', 'fingerprint256', 'fingerprint512', 'keyUsage', 'serialNumber', 'signatureAlgorithm', 'signatureAlgorithmOid', 'raw', 'publicKey', 'ca'] as const

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function snapshot (certificate: Record<string, any>): Record<string, Outcome> {
  const entries: Array<[string, Outcome]> = PROPERTIES.map((name) => [name, outcome(() => certificate[name])])
  for (const method of ['toString', 'toJSON', 'toLegacyObject']) entries.push([`${method}()`, outcome(() => (certificate[method] as () => unknown).call(certificate))])
  return Object.fromEntries(entries)
}
