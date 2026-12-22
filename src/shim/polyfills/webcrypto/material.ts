// What `importKey` was given or `generateKey` made, as the bytes a `KeyObject` or the platform can read again.

import { bigIntToBytes } from '../crypto-asn1.js'
import { curveByJwk, decodePoint } from '../crypto-curves.js'
import { dataError, notSupportedError } from './errors.js'
import { keyFacts, rememberFacts, rememberMaterial, type Material } from './keys.js'
import type { ShimKeyFormat } from './registry.js'
import { fromBase64Url, toBase64Url } from './secret.js'

/** A raw public key as a JWK, which is how `createPublicKey` reads it. */
export function publicJwk (algorithm: KeyAlgorithm, raw: Uint8Array): JsonWebKey {
  if (algorithm.name === 'Ed25519' || algorithm.name === 'X25519') return { kty: 'OKP', crv: algorithm.name, x: toBase64Url(raw) }
  const crv = (algorithm as EcKeyAlgorithm).namedCurve
  const curve = curveByJwk(crv)
  const point = curve === undefined ? undefined : decodePoint(curve, raw)
  if (curve === undefined || point === undefined) throw notSupportedError('This raw public key cannot be turned into a KeyObject here')
  return { kty: 'EC', crv, x: toBase64Url(bigIntToBytes(point.x, curve.size)), y: toBase64Url(bigIntToBytes(point.y, curve.size)) }
}

/** The material of an import: a secret key's is its bytes whatever it came as. */
export function materialFrom (key: CryptoKey, format: ShimKeyFormat, data: Uint8Array | JsonWebKey): Material {
  const { type, algorithm } = keyFacts(key)
  if (type === 'secret') {
    if (format !== 'jwk') return { format: 'raw-secret', data: new Uint8Array(data as Uint8Array) }
    const k = (data as JsonWebKey).k
    if (typeof k !== 'string') throw dataError('Invalid keyData')
    return { format: 'raw-secret', data: fromBase64Url(k) }
  }
  if (format === 'jwk') return { format, data: { ...(data as JsonWebKey) } }
  if (format === 'spki' || format === 'pkcs8') return { format, data: new Uint8Array(data as Uint8Array) }
  return { format: 'jwk', data: publicJwk(algorithm as unknown as KeyAlgorithm, data as Uint8Array) }
}

export function remember (key: CryptoKey, format: ShimKeyFormat, data: Uint8Array | JsonWebKey): CryptoKey {
  rememberFacts(key)
  try {
    rememberMaterial(key, materialFrom(key, format, data))
  } catch {
    // A key this cannot write down is still a key: only `KeyObject.from` and `getPublicKey` refuse it.
  }
  return key
}
