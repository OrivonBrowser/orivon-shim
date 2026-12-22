// The bits a key of an algorithm takes, for `deriveKey` and `supports` (Node's `getKeyLength`).

import { notSupportedError, operationError } from './errors.js'
import { implementationFor } from './dispatch.js'
import type { NormalizedAlgorithm } from './registry.js'

const BLOCKS: Readonly<Record<string, number>> = { 'SHA-1': 512, 'SHA-256': 512, 'SHA-384': 1024, 'SHA-512': 1024 }

export function getKeyLength (algorithm: NormalizedAlgorithm): number | null {
  const { name } = algorithm
  const length = algorithm.length as number | undefined
  if (name === 'HKDF' || name === 'PBKDF2') return null
  if (name.startsWith('AES-')) {
    if (length !== 128 && length !== 192 && length !== 256) throw operationError('Invalid key length')
    return length
  }
  if (name === 'HMAC') {
    if (length === 0) throw operationError('Invalid key length')
    if (length !== undefined) return length
    const block = BLOCKS[(algorithm.hash as { name: string }).name]
    if (block === undefined) throw notSupportedError('Explicit algorithm length member is required')
    return block
  }
  const implementation = implementationFor(algorithm)
  if (implementation?.keyLength === undefined) throw notSupportedError('Unrecognized algorithm name')
  return implementation.keyLength(algorithm)
}
