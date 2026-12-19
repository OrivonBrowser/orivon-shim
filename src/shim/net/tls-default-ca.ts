// The trust anchors `tls.setDefaultCACertificates` sets, and what a connection sends of them. A connection that names
// no `ca` is verified by the browser against its own store; once an app has set a list, every such connection sends it
// as its `ca`, which replaces the browser's store for that connection as Node's default list replaces Node's. A
// `secureContext` takes the list as it stands when the context is made (./tls-context.ts), as Node's does. Kept apart
// from the list of bundled roots (./tls-ca-certificates.ts, ./root-certificates.ts) so that a bundle that only
// connects carries none of those.

import { invalidArgType } from '../arg-errors.js'
import { certificatesIn, noCertificatesError, pemOf } from './tls-pem.js'

const decoder = new TextDecoder()

interface DefaultList {
  /** The certificates as `getCACertificates('default')` answers them: each re-written as OpenSSL writes it, once, in the order given. */
  readonly certificates: readonly string[]
  /** The same list as one string, which is what a connection sends. */
  readonly joined: string
}

let configured: DefaultList | undefined

/**
 * `tls.setDefaultCACertificates(certs)`: checks the argument as Node does before it reads any certificate (an array
 * of strings and views; a bad element is named by its index), then reads every one, and keeps the list only when all
 * of them read. An empty array is a list: nothing is trusted. A non-empty one that holds no certificate throws.
 */
export function setDefaultCACertificates (certs: unknown): void {
  if (!Array.isArray(certs)) throw invalidArgType('certs', 'an instance of Array', certs)
  const texts: string[] = []
  for (let index = 0; index < certs.length; index++) {
    const cert: unknown = certs[index]
    if (ArrayBuffer.isView(cert)) texts.push(decoder.decode(cert))
    else if (typeof cert === 'string') texts.push(cert)
    else throw invalidArgType(`certs[${index}]`, 'of type string or an instance of ArrayBufferView', cert)
  }
  const unique = new Map<string, string>()
  let read = 0
  for (const text of texts) {
    for (const der of certificatesIn(text)) {
      read++
      const pem = pemOf(der)
      if (!unique.has(pem)) unique.set(pem, pem)
    }
  }
  if (texts.length > 0 && read === 0) throw noCertificatesError()
  const certificates = Object.freeze([...unique.keys()])
  configured = { certificates, joined: certificates.join('') }
}

/** The list an app set, frozen; undefined while it has set none. */
export function configuredCACertificates (): readonly string[] | undefined {
  return configured?.certificates
}

/**
 * What a connection that names no `ca` sends, or undefined to send none and be verified by the browser's own store:
 * the list as one string (the browser limits the number of entries of a `ca`, not the certificates in one), and for an
 * empty list `[]`, which trusts nothing.
 */
export function defaultCaOption (): string | readonly string[] | undefined {
  if (configured === undefined) return undefined
  return configured.certificates.length === 0 ? [] : configured.joined
}
