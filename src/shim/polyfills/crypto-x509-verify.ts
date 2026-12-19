// `X509Certificate#verify`: whether a public key made the signature a certificate carries (`X509_verify`). The signature
// algorithm names the key family and the digest; the signature covers the TBSCertificate bytes exactly as they were
// written.

import { refuseShim } from '../errors.js'
import { objectIdOf } from './crypto-asn1.js'
import { verifyEcdsa } from './crypto-ecdsa.js'
import { verifyEd25519 } from './crypto-eddsa.js'
import { type AsymmetricKey } from './crypto-key-encoding.js'
import { verifyRsa } from './crypto-rsa-signature.js'
import { type DigestName, digestNamed } from './crypto-sign-digest.js'
import { CertificateFault, type Element, childrenWith, elementsIn } from './crypto-x509-der.js'
import { type Certificate } from './crypto-x509-parse.js'

type Algorithm = { family: 'rsa' | 'ecdsa', digest: DigestName } | { family: 'ed25519' } | { family: 'rsa-pss' }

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
  '1.2.840.113549.1.1.10': { family: 'rsa-pss' }
}

/** Signature algorithms OpenSSL has whose digest or key family this build does not compute, with the key type each needs. */
const UNBUILT: Record<string, 'rsa' | 'ecdsa' | 'ed448' | 'dsa' | 'sm2'> = {
  '1.2.840.113549.1.1.15': 'rsa', '1.2.840.113549.1.1.16': 'rsa', '1.3.101.113': 'ed448', '1.2.840.10040.4.3': 'dsa', '2.16.840.1.101.3.4.3.1': 'dsa', '2.16.840.1.101.3.4.3.2': 'dsa',
  '2.16.840.1.101.3.4.3.9': 'ecdsa', '2.16.840.1.101.3.4.3.10': 'ecdsa', '2.16.840.1.101.3.4.3.11': 'ecdsa', '2.16.840.1.101.3.4.3.12': 'ecdsa',
  '2.16.840.1.101.3.4.3.13': 'rsa', '2.16.840.1.101.3.4.3.14': 'rsa', '2.16.840.1.101.3.4.3.15': 'rsa', '2.16.840.1.101.3.4.3.16': 'rsa', '1.2.156.10197.1.501': 'sm2'
}

/** The type of the keys that carry each public key algorithm identifier. */
const KEY_TYPES: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'rsa', '1.2.840.113549.1.1.10': 'rsa-pss', '1.2.840.10045.2.1': 'ecdsa', '1.3.101.112': 'ed25519', '1.3.101.113': 'ed448', '1.2.840.10040.4.1': 'dsa'
}

const HASHES: Record<string, DigestName> = {
  '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.4': 'sha224', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512'
}

const refuse = (what: string): Error => refuseShim('crypto.X509Certificate#verify', 'unimplemented', `crypto.X509Certificate#verify: ${what}, which this build does not compute.`)

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean => left.length === right.length && left.every((byte, at) => byte === right[at])

/** The digest, the mask digest and the salt length an RSASSA-PSS algorithm identifier's parameters name (SHA-1 and 20 where it names none). */
function pssParameters (parameters: Uint8Array | undefined): { digest: DigestName, saltLength: number } {
  let digest: DigestName = 'sha1'
  let mask: DigestName = 'sha1'
  let saltLength = 20
  const fields = parameters === undefined ? [] : elementsIn(parameters)
  const params = fields[0]
  for (const field of params === undefined ? [] : childrenWith(params, 0x30)) {
    const inner = elementsIn(field.content)[0]
    if (field.tag === 0xa0) digest = hashOf(inner)
    else if (field.tag === 0xa1) mask = hashOf(childrenWith(inner, 0x30)[1])
    else if (field.tag === 0xa2 && inner !== undefined) saltLength = inner.content.reduce((total, byte) => total * 256 + byte, 0)
  }
  if (mask !== digest) throw refuse('RSASSA-PSS with a mask digest other than its own digest')
  return { digest, saltLength }
}

function hashOf (algorithm: Element | undefined): DigestName {
  const id = childrenWith(algorithm, 0x30)[0]
  const oid = id === undefined ? '' : objectIdOf({ tag: id.tag, content: id.content })
  const name = HASHES[oid]
  if (name === undefined) throw refuse(`the digest ${oid}`)
  return name
}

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
    if (algorithm.family === 'ecdsa') return key.kind === 'ec' && verifyEcdsa(key, digestNamed(algorithm.digest).hash(message), signature, 'der')
    if (key.kind !== 'rsa' && key.kind !== 'rsa-pss') return false
    if (algorithm.family === 'rsa') return verifyRsa(key, digestNamed(algorithm.digest), message, signature, { padding: 1, saltLength: undefined })
    const { digest, saltLength } = pssParameters(rest[0]?.der)
    return verifyRsa(key, digestNamed(digest), message, signature, { padding: 6, saltLength })
  } catch (error) {
    const { code } = error as { code?: unknown }
    if (error instanceof CertificateFault || (typeof code === 'string' && code.startsWith('ERR_OSSL'))) return false
    throw error
  }
}

const oidOf = (algorithm: Element): string => {
  const id = elementsIn(algorithm.content)[0]
  return id === undefined ? '' : objectIdOf({ tag: id.tag, content: id.content })
}

/**
 * Whether the key of `issuer` is of the type the signature algorithm of `certificate` names (`check_sig_alg_match`): an
 * algorithm no table here lists names no type, and so suits any key.
 */
export function signatureSuitsKey (certificate: Certificate, issuer: Certificate): boolean {
  const oid = oidOf(certificate.tbsAlgorithm)
  const needed = ALGORITHMS[oid]?.family ?? UNBUILT[oid]
  if (needed === undefined) return true
  const [keyAlgorithm] = elementsIn(issuer.spki.content)
  const have = keyAlgorithm === undefined ? undefined : KEY_TYPES[oidOf(keyAlgorithm)]
  return needed === 'rsa-pss' ? have === 'rsa' || have === 'rsa-pss' : have === needed
}
