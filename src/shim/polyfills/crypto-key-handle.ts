// The key engine's handle of an `AsymmetricKey`, read once and kept as long as the key is. An RSA-PSS key is handed over
// as a plain RSA key: what its restrictions allow is checked here before the operation, which is RSA's own.

import { type KeyHandle, deriveSecret, loadKey, publicDer } from '../crypto-engine/keys-pkey.js'
import { bitString, integer, objectId, octetString, sequence } from './crypto-asn1.js'
import { type AsymmetricKey, encodePkcs8, encodeSpki, publicPart } from './crypto-key-encoding.js'

const PRIVATE = new WeakMap<AsymmetricKey, KeyHandle | undefined>()
const PUBLIC = new WeakMap<AsymmetricKey, KeyHandle | undefined>()

/** The handle of the key's private or public part, or `undefined` for a key OpenSSL does not read (a point off its curve). */
export function handleOf (key: AsymmetricKey, secret: boolean): KeyHandle | undefined {
  const held = secret ? PRIVATE : PUBLIC
  if (!held.has(key)) {
    const plain = (key.kind === 'rsa-pss' ? { ...key, kind: 'rsa', pss: undefined } : key) as AsymmetricKey
    const der = secret ? encodePkcs8(plain) : encodeSpki(publicPart(plain))
    held.set(key, loadKey(der, secret))
    if (secret) der.fill(0)
  }
  return held.get(key)
}

/** The secret `own`'s private key and `peer`'s public key agree on, or `undefined` where there is none. */
export function agreedSecret (own: AsymmetricKey, peer: AsymmetricKey): Uint8Array | undefined {
  const mine = handleOf(own, true)
  const theirs = handleOf(peer, false)
  return mine === undefined || theirs === undefined ? undefined : deriveSecret(mine, theirs)
}

// An elliptic-curve key from its bytes alone, on any curve named by its object identifier: how `ECDH` holds one.

const EC_PUBLIC_KEY = '1.2.840.10045.2.1'

const algorithm = (curveOid: string): Uint8Array => sequence(objectId(EC_PUBLIC_KEY), objectId(curveOid))

/** The private key of the scalar `d`, without its public point, which OpenSSL computes. */
export function ecPrivate (curveOid: string, d: Uint8Array): KeyHandle {
  const sec1 = sequence(integer(1n), octetString(d))
  const der = sequence(integer(0n), algorithm(curveOid), octetString(sec1))
  const handle = loadKey(der, true)
  der.fill(0)
  return handle!
}

/** The public key of an encoded point, or `undefined` for a point that is none of the curve. */
export const ecPublic = (curveOid: string, point: Uint8Array): KeyHandle | undefined =>
  loadKey(sequence(algorithm(curveOid), bitString(point)), false)

/** The last `length` bytes of a key's SubjectPublicKeyInfo, where its public key is. */
export const publicBytes = (key: KeyHandle, length: number): Uint8Array => publicDer(key).slice(-length)
