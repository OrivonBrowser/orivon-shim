// Which implementation a new key is made by: the table's, one this folder adds under a platform algorithm's
// name, or none, which is the platform's.

import { AES_192 } from './ciphers.js'
import { hmacSha3 } from './mac.js'
import { findAlgorithm, type AlgorithmImplementation, type NormalizedAlgorithm, type ShimKeyFormat } from './registry.js'
import { fromBase64Url } from './secret.js'
import { isSha3 } from './kdf-sha3.js'
import { rsaSha3 } from './rsa-sha3.js'

/** The bytes a secret key is being imported from, or `undefined` when they cannot be told. */
function secretLength (format: ShimKeyFormat, data: Uint8Array | JsonWebKey): number | undefined {
  if (format !== 'jwk') return (data as Uint8Array).length
  const k = (data as JsonWebKey).k
  return typeof k === 'string' ? fromBase64Url(k).length : undefined
}

export function implementationFor (algorithm: NormalizedAlgorithm, secret?: { readonly format: ShimKeyFormat, readonly data: Uint8Array | JsonWebKey }): AlgorithmImplementation | undefined {
  const registered = findAlgorithm(algorithm.name)
  if (registered !== undefined) return registered.implementation
  if (algorithm.name === 'HMAC') return isSha3(algorithm) ? hmacSha3 : undefined
  if (algorithm.name.startsWith('RSA')) return isSha3(algorithm) ? rsaSha3 : undefined
  const wide = AES_192[algorithm.name]
  if (wide === undefined) return undefined
  const bits = secret === undefined ? algorithm.length : (secretLength(secret.format, secret.data) ?? 0) * 8
  return bits === 192 ? wide : undefined
}
