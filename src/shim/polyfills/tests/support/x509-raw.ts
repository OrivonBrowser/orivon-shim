// A certificate written element by element with no check on what goes in it, for the tests of what `X509Certificate`
// refuses: every field is the bytes given, or a plain default. Nothing is signed, because reading a certificate does not
// look at its signature. Built from support/x509-maker.ts's encoder, not the shim's codec.

import { generateKeyPairSync } from 'node:crypto'
import * as M from './x509-maker.js'

const key = generateKeyPairSync('ec', { namedCurve: 'P-256' })
export const EC_SPKI = Uint8Array.from(key.publicKey.export({ type: 'spki', format: 'der' }))
export const ALGORITHM = M.seq(M.oid('1.2.840.10045.4.3.2'))
export const nameOf = (value: string): Uint8Array => M.name([{ oid: '2.5.4.3', value }])

export interface RawParts {
  /** `null` leaves the version out (a version 1 certificate). */
  version?: Uint8Array | null
  serial?: Uint8Array
  algorithm?: Uint8Array
  issuer?: Uint8Array
  validity?: Uint8Array
  subject?: Uint8Array
  spki?: Uint8Array
  /** What follows the SubjectPublicKeyInfo inside the TBSCertificate. */
  tail?: Uint8Array[]
  outerAlgorithm?: Uint8Array
  signature?: Uint8Array
}

export function rawCertificate (parts: RawParts): Uint8Array {
  const algorithm = parts.algorithm ?? ALGORITHM
  const tbs = M.seq(
    ...(parts.version === null ? [] : [parts.version ?? M.ctx(0, M.int(2n))]),
    parts.serial ?? M.int(1n), algorithm, parts.issuer ?? nameOf('victim.com'),
    parts.validity ?? M.seq(M.time('260101000000Z'), M.time('360101000000Z')), parts.subject ?? nameOf('victim.com'), parts.spki ?? EC_SPKI, ...(parts.tail ?? [])
  )
  return M.seq(tbs, parts.outerAlgorithm ?? algorithm, parts.signature ?? M.bits(Uint8Array.of(1, 2, 3)))
}

/** The `[3]` field of extensions, each a SEQUENCE of its identifier, an optional BOOLEAN and its value. */
export const extensionsField = (...extensions: Uint8Array[]): Uint8Array[] => [M.ctx(3, M.seq(...extensions))]
export const extensionOf = (id: string, value: Uint8Array, critical = false): Uint8Array => M.seq(M.oid(id), ...(critical ? [M.bool(true)] : []), M.octets(value))
