// ECDSA with a SHA-3 digest over a key of the platform's, which signs with SHA-1 and SHA-2 only. The key's numbers
// are read back through `KeyObject.from`, and noble signs the digest.

import { Buffer } from 'buffer'
import { p256, p384, p521 } from '@noble/curves/nist.js'
import { KeyObject } from '../crypto-key-object.js'
import { keyFacts } from './keys.js'
import { SHA3 } from './mac.js'
import type { NormalizedAlgorithm } from './registry.js'
import { fromBase64Url } from './secret.js'

const CURVES = { 'P-256': p256, 'P-384': p384, 'P-521': p521 }

/** A signature as r and s side by side, or whether `signature` is one. */
export function ecdsaSha3 (algorithm: NormalizedAlgorithm, key: CryptoKey, data: Uint8Array, signature?: Uint8Array): ArrayBuffer | boolean {
  const curve = CURVES[keyFacts(key).algorithm.namedCurve as keyof typeof CURVES]
  const jwk = (KeyObject.from(key) as unknown as { export: (options: object) => JsonWebKey }).export({ format: 'jwk' })
  const digest = SHA3[(algorithm.hash as { name: keyof typeof SHA3 }).name](data)
  const options = { prehash: false, lowS: false, format: 'compact' } as const
  if (signature === undefined) {
    return new Uint8Array(curve.sign(digest, fromBase64Url(jwk.d as string), { ...options, extraEntropy: true })).buffer
  }
  const point = Buffer.concat([Uint8Array.of(4), fromBase64Url(jwk.x as string), fromBase64Url(jwk.y as string)])
  return signature.length === curve.lengths.signature && curve.verify(signature, digest, new Uint8Array(point), options)
}
