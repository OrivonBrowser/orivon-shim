// KMAC, and HMAC over SHA-3, which the platform's HMAC has no hash for (lib/internal/crypto/mac.js of Node, MIT).

import { hmac } from '@noble/hashes/hmac.js'
import { sha3_256, sha3_384, sha3_512 } from '@noble/hashes/sha3.js'
import { kmac128, kmac256 } from '@noble/hashes/sha3-addons.js'
import { timingSafeEqual } from '../crypto-timing-safe-equal.js'
import { cannotImport, dataError, notSupportedError, operationError } from './errors.js'
import { registerAlgorithm, type AlgorithmImplementation, type NormalizedAlgorithm } from './registry.js'
import { exportSecret, randomBytes, secretFrom, secretRecord, usagesFor } from './secret.js'

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b)

interface Mac {
  readonly name: string
  /** The bits of a new key with none asked for. */
  readonly length: (algorithm: NormalizedAlgorithm) => number
  readonly formats: readonly ('raw' | 'raw-secret')[]
  readonly jwkAlg: (algorithm: NormalizedAlgorithm) => string | undefined
  /** The members `CryptoKey.algorithm` has beside the name and the length. */
  readonly extra: (algorithm: NormalizedAlgorithm) => Record<string, unknown>
  readonly compute: (algorithm: NormalizedAlgorithm, key: Uint8Array, hashName: string, data: Uint8Array) => Uint8Array
  readonly kind: string
}

function mac (spec: Mac): AlgorithmImplementation {
  const hashOf = (algorithm: NormalizedAlgorithm): string => (algorithm.hash as { name: string } | undefined)?.name ?? ''
  const compute = (algorithm: NormalizedAlgorithm, key: Uint8Array, stored: NormalizedAlgorithm, data: Uint8Array): Uint8Array => {
    try {
      return spec.compute(algorithm, key, hashOf(stored), data)
    } catch (cause) {
      throw operationError('The operation failed for an operation-specific reason', cause)
    }
  }
  return {
    generateKey: (algorithm, extractable, usages) => {
      const checked = usagesFor(usages, ['sign', 'verify'], spec.kind)
      const length = (algorithm.length as number | undefined) ?? spec.length(algorithm)
      return secretRecord({ name: spec.name, length, ...spec.extra(algorithm) }, extractable, checked, randomBytes(length / 8))
    },
    importKey: (format, keyData, algorithm, extractable, usages) => {
      const checked = usagesFor(usages, ['sign', 'verify'], spec.name)
      const bytes = secretFrom({ name: spec.name, formats: spec.formats, use: 'sig', alg: () => spec.jwkAlg(algorithm) }, format, keyData, extractable, usages)
      if (bytes.length === 0) throw dataError('Zero-length key is not supported')
      const length = bytes.length * 8
      if (algorithm.length !== undefined && algorithm.length !== length) throw dataError('Invalid key length')
      if (format !== 'jwk' && !spec.formats.includes(format as 'raw')) throw cannotImport(spec.name, format)
      return secretRecord({ name: spec.name, length, ...spec.extra(algorithm) }, extractable, checked, new Uint8Array(bytes))
    },
    exportKey: (format, key) => exportSecret(key, format, spec.formats, spec.jwkAlg(key.algorithm)),
    sign: (algorithm, key, data) => compute(algorithm, key.material as Uint8Array, key.algorithm, data),
    // A MAC asked for as no bits verifies nothing, so that an empty signature is never taken for one.
    verify: (algorithm, key, signature, data) => algorithm.length !== 0 && same(compute(algorithm, key.material as Uint8Array, key.algorithm, data), signature),
    keyLength: (algorithm) => (algorithm.length as number | undefined) ?? spec.length(algorithm)
  }
}

for (const [name, kmac, bits] of [['KMAC128', kmac128, 128], ['KMAC256', kmac256, 256]] as const) {
  registerAlgorithm(name, mac({
    name,
    kind: name,
    length: () => bits,
    formats: ['raw-secret'],
    jwkAlg: () => `K${bits}`,
    extra: () => ({}),
    compute: (algorithm, key, _hash, data) => {
      const length = (algorithm.length as number) / 8
      const custom = (algorithm.customization as Uint8Array | undefined) ?? new Uint8Array(0)
      // OpenSSL takes 512 bytes of customization and no more.
      if (custom.length > 512) throw new Error('invalid custom length')
      return length === 0 ? new Uint8Array(0) : kmac(key, data, { dkLen: length, personalization: custom })
    }
  }))
}

export const SHA3 = { 'SHA3-256': sha3_256, 'SHA3-384': sha3_384, 'SHA3-512': sha3_512 }

/** HMAC with a SHA-3 hash; `HMAC` with any other hash is the platform's. */
export const hmacSha3 = mac({
  name: 'HMAC',
  kind: 'an HMAC',
  // Node names no block size for a SHA-3 hash, so a key's length has to be given.
  length: () => { throw notSupportedError('Explicit algorithm length member is required') },
  formats: ['raw', 'raw-secret'],
  // Node writes no `alg` for a SHA-3 HMAC.
  jwkAlg: () => undefined,
  extra: (algorithm) => ({ hash: algorithm.hash }),
  compute: (_algorithm, key, hash, data) => hmac(SHA3[hash as keyof typeof SHA3], key, data)
})
