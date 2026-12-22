// What `importKey` was given or `generateKey` made, as the bytes a `KeyObject` or the platform can read again.

import { dataError, notSupportedError } from './errors.js'
import { rememberMaterial, type Material } from './keys.js'
import type { ShimKeyFormat } from './registry.js'
import { fromBase64Url, toBase64Url } from './secret.js'

const CURVE_BYTES: Readonly<Record<string, number>> = { 'P-256': 32, 'P-384': 48, 'P-521': 66 }

/** A raw public key as a JWK, which is how `createPublicKey` reads it. */
export function publicJwk (algorithm: KeyAlgorithm, raw: Uint8Array): JsonWebKey {
  if (algorithm.name === 'Ed25519' || algorithm.name === 'X25519') return { kty: 'OKP', crv: algorithm.name, x: toBase64Url(raw) }
  const curve = (algorithm as EcKeyAlgorithm).namedCurve
  const size = CURVE_BYTES[curve]
  if (size === undefined || raw[0] !== 4 || raw.length !== 1 + 2 * size) throw notSupportedError('Only an uncompressed raw public key can be turned into a KeyObject here')
  return { kty: 'EC', crv: curve, x: toBase64Url(raw.subarray(1, 1 + size)), y: toBase64Url(raw.subarray(1 + size)) }
}

/** The material of an import: a secret key's is its bytes whatever it came as. */
export function materialFrom (key: CryptoKey, format: ShimKeyFormat, data: Uint8Array | JsonWebKey): Material {
  if (key.type === 'secret') {
    if (format !== 'jwk') return { format: 'raw-secret', data: new Uint8Array(data as Uint8Array) }
    const k = (data as JsonWebKey).k
    if (typeof k !== 'string') throw dataError('Invalid keyData')
    return { format: 'raw-secret', data: fromBase64Url(k) }
  }
  if (format === 'jwk') return { format, data: { ...(data as JsonWebKey) } }
  if (format === 'spki' || format === 'pkcs8') return { format, data: new Uint8Array(data as Uint8Array) }
  return { format: 'jwk', data: publicJwk(key.algorithm, data as Uint8Array) }
}

export function remember (key: CryptoKey, format: ShimKeyFormat, data: Uint8Array | JsonWebKey): CryptoKey {
  try {
    rememberMaterial(key, materialFrom(key, format, data))
  } catch {
    // A key this cannot write down is still a key: only `KeyObject.from` and `getPublicKey` refuse it.
  }
  return key
}
