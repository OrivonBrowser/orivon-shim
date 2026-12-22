// HKDF and PBKDF2 with a SHA-3 hash, which the platform's have none of. The key stays the platform's; its bytes,
// kept when it was made, are what these derive from.

import { hkdf } from '@noble/hashes/hkdf.js'
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js'
import { operationError } from './errors.js'
import { SHA3 } from './mac.js'
import type { NormalizedAlgorithm } from './registry.js'

export const isSha3 = (algorithm: NormalizedAlgorithm): boolean => (algorithm.hash as { name: string } | undefined)?.name.startsWith('SHA3-') === true

export async function deriveSha3 (algorithm: NormalizedAlgorithm, key: Uint8Array, length: number | null): Promise<Uint8Array> {
  const hash = SHA3[(algorithm.hash as { name: keyof typeof SHA3 }).name]
  if (length === null) throw operationError('length cannot be null')
  if (length % 8 !== 0) throw operationError('length must be a multiple of 8')
  if (length === 0) return new Uint8Array(0)
  try {
    if (algorithm.name === 'HKDF') return hkdf(hash, key, algorithm.salt as Uint8Array, algorithm.info as Uint8Array, length / 8)
    return await pbkdf2Async(hash, key, algorithm.salt as Uint8Array, { c: algorithm.iterations as number, dkLen: length / 8 })
  } catch (cause) {
    throw operationError('The operation failed for an operation-specific reason', cause)
  }
}
