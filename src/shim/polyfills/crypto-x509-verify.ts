// `X509Certificate#verify`: whether a public key made the signature a certificate carries (`X509_verify`). The signature
// algorithm names the key family and the digest; the signature covers the TBSCertificate bytes exactly as they were
// written.

import { refuseShim } from '../errors.js'
import { DerError, objectIdOf } from './crypto-asn1.js'
import { verifyPss } from './crypto-certificate.js'
import { verifyEcdsa } from './crypto-ecdsa.js'
import { verifyEd25519 } from './crypto-eddsa.js'
import { type AsymmetricKey } from './crypto-key-encoding.js'
import { ML_DSA, type MlDsaKind, SLH_DSA, type SlhDsaKind, verifyEd448, verifyPq } from './crypto-pq-algorithms.js'
import type { PqKey } from './crypto-pq-encoding.js'
import { verifyRsa } from './crypto-rsa-signature.js'
import { type DigestName, digestNamed } from './crypto-sign-digest.js'
import { CertificateFault, elementsIn } from './crypto-x509-der.js'
import { type Certificate } from './crypto-x509-parse.js'

type Algorithm = { family: 'rsa' | 'ecdsa', digest: DigestName } | { family: 'ed25519' | 'ed448' } | { family: 'rsa-pss' } | { family: 'pq', kind: MlDsaKind | SlhDsaKind }

const ALGORITHMS: Record<string, Algorithm> = {
  '1.2.840.113549.1.1.4': { family: 'rsa', digest: 'md5' },
  '1.2.840.113549.1.1.5': { family: 'rsa', digest: 'sha1' },
  '1.2.840.113549.1.1.14': { family: 'rsa', digest: 'sha224' },
  '1.2.840.113549.1.1.11': { family: 'rsa', digest: 'sha256' },
  '1.2.840.113549.1.1.12': { family: 'rsa', digest: 'sha384' },
  '1.2.840.113549.1.1.13': { family: 'rsa', digest: 'sha512' },
  '1.3.14.3.2.3': { family: 'rsa', digest: 'md5' },
  '1.3.14.3.2.29': { family: 'rsa', digest: 'sha1' },
  '1.3.36.3.3.1.2': { family: 'rsa', digest: 'ripemd160' },
  '1.2.840.10045.4.1': { family: 'ecdsa', digest: 'sha1' },
  '1.2.840.10045.4.3.1': { family: 'ecdsa', digest: 'sha224' },
  '1.2.840.10045.4.3.2': { family: 'ecdsa', digest: 'sha256' },
  '1.2.840.10045.4.3.3': { family: 'ecdsa', digest: 'sha384' },
  '1.2.840.10045.4.3.4': { family: 'ecdsa', digest: 'sha512' },
  '1.3.101.112': { family: 'ed25519' },
  '1.3.101.113': { family: 'ed448' },
  ...Object.fromEntries([...Object.entries(ML_DSA), ...Object.entries(SLH_DSA)].map(([kind, { oid }]) => [`2.16.840.1.101.3.4.${oid}`, { family: 'pq' as const, kind: kind as MlDsaKind | SlhDsaKind }])),
  '1.2.840.113549.1.1.10': { family: 'rsa-pss' }
}

/** Signature algorithms OpenSSL has whose digest or key family this build does not compute, with the key type each needs. */
const UNBUILT: Record<string, 'rsa' | 'ecdsa' | 'dsa' | 'sm2'> = {
  '1.2.840.113549.1.1.15': 'rsa', '1.2.840.113549.1.1.16': 'rsa', '1.2.840.10040.4.3': 'dsa', '2.16.840.1.101.3.4.3.1': 'dsa', '2.16.840.1.101.3.4.3.2': 'dsa',
  '2.16.840.1.101.3.4.3.9': 'ecdsa', '2.16.840.1.101.3.4.3.10': 'ecdsa', '2.16.840.1.101.3.4.3.11': 'ecdsa', '2.16.840.1.101.3.4.3.12': 'ecdsa',
  '2.16.840.1.101.3.4.3.13': 'rsa', '2.16.840.1.101.3.4.3.14': 'rsa', '2.16.840.1.101.3.4.3.15': 'rsa', '2.16.840.1.101.3.4.3.16': 'rsa', '1.2.156.10197.1.501': 'sm2'
}

const refuse = (what: string): Error => refuseShim('crypto.X509Certificate#verify', 'unimplemented', `crypto.X509Certificate#verify: ${what}, which this build does not compute.`)

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

export function verifyCertificate (certificate: Certificate, key: AsymmetricKey): boolean {
  if (!sameBytes(certificate.tbsAlgorithm.der, certificate.outerAlgorithm.der)) return false
  const [id, ...rest] = elementsIn(certificate.outerAlgorithm.content)
  const oid = objectIdOf({ tag: id!.tag, content: id!.content })
  if (oid in UNBUILT) throw refuse(`the signature algorithm ${oid}`)
  const algorithm = ALGORITHMS[oid]
  if (algorithm === undefined || certificate.signature[0] !== 0) return false
  const signature = certificate.signature.subarray(1)
  const message = certificate.tbs.der
  try {
    if (algorithm.family === 'ed25519') return key.kind === 'ed25519' && verifyEd25519(key.publicKey, message, signature)
    if (algorithm.family === 'ed448') return key.kind === 'ed448' && verifyEd448(key.publicKey, message, signature)
    if (algorithm.family === 'pq') return key.kind === algorithm.kind && verifyPq(algorithm.kind, (key as PqKey).publicKey, message, signature)
    if (algorithm.family === 'ecdsa') return key.kind === 'ec' && verifyEcdsa(key, digestNamed(algorithm.digest).hash(message), signature, 'der')
    if (key.kind !== 'rsa' && key.kind !== 'rsa-pss') return false
    if (algorithm.family === 'rsa') return verifyRsa(key, digestNamed(algorithm.digest), message, signature, { padding: 1, saltLength: undefined })
    return verifyPss(key, rest[0], message, signature, 'crypto.X509Certificate#verify')
  } catch (error) {
    const { code } = error as { code?: unknown }
    if (error instanceof CertificateFault || error instanceof DerError || (typeof code === 'string' && code.startsWith('ERR_OSSL'))) return false
    throw error
  }
}
