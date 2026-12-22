// `SubtleCrypto.supports` (Node's, lib/internal/crypto/webcrypto.js, MIT): whether an operation would be taken.

import { getKeyLength } from './key-length.js'
import { isAvailable, normalizeAlgorithm, type TableOperation } from './normalize.js'
import { findAlgorithm, type NormalizedAlgorithm, type SubtleOperation } from './registry.js'
import { algorithmIdentifier, toDomString, wrapped } from './webidl.js'

const PREFIX = "Failed to execute 'supports' on 'SubtleCrypto'"
const OPERATIONS = ['decapsulateBits', 'decapsulateKey', 'decrypt', 'deriveBits', 'deriveKey', 'digest', 'encapsulateBits', 'encapsulateKey', 'encrypt', 'exportKey', 'generateKey', 'getPublicKey', 'importKey', 'sign', 'unwrapKey', 'verify', 'wrapKey']

function attempt (given: unknown, operation: TableOperation): NormalizedAlgorithm | undefined {
  try {
    return normalizeAlgorithm(given, operation)
  } catch {
    return undefined
  }
}

function check (operation: string, given: unknown, length: number | null): boolean {
  const table = operation.startsWith('encapsulate') ? 'encapsulate' : operation.startsWith('decapsulate') ? 'decapsulate' : operation as TableOperation
  const algorithm = attempt(given, table)
  if (algorithm === undefined) {
    if (table === 'wrapKey') return check('encrypt', given, length)
    if (table === 'unwrapKey') return check('decrypt', given, length)
    return false
  }
  const { name } = algorithm
  if (!isAvailable(name)) return false
  const own = findAlgorithm(name)?.implementation
  if (own !== undefined) {
    const member = table === 'encapsulate' ? 'encapsulateBits' : table === 'decapsulate' ? 'decapsulateBits' : table === 'wrapKey' ? 'encrypt' : table === 'unwrapKey' ? 'decrypt' : table as SubtleOperation
    if (member !== 'exportKey' && member !== 'importKey' && own[member as 'digest'] === undefined) return false
    if (own.supports?.(member, algorithm) === false) return false
  }
  if (table === 'deriveBits') {
    if (name === 'HKDF' || name === 'PBKDF2') return length !== null && length % 8 === 0
    if (name.startsWith('Argon2')) return length !== null && length % 8 === 0 && length >= 32
  }
  return !(table === 'generateKey' && name === 'HMAC' && algorithm.length === undefined && (algorithm.hash as { name: string }).name.startsWith('SHA3-'))
}

const SHARED = ['AES-OCB', 'AES-KW', 'AES-GCM', 'AES-CTR', 'AES-CBC', 'ChaCha20-Poly1305', 'HKDF', 'PBKDF2', 'Argon2i', 'Argon2d', 'Argon2id']

export function supports (operation: unknown, algorithm: unknown, extra: unknown): boolean {
  let wanted = toDomString(operation, { prefix: PREFIX, context: '1st argument' })
  const given = algorithmIdentifier(algorithm, { prefix: PREFIX, context: '2nd argument' })
  if (!OPERATIONS.includes(wanted)) return false
  const third = (): string | object => algorithmIdentifier(extra, { prefix: PREFIX, context: '3rd argument' })
  let length: number | null = null
  if (wanted === 'deriveKey') {
    const target = third()
    if (!check('importKey', target, null)) return false
    try {
      length = getKeyLength(normalizeAlgorithm(target, 'get key length'))
    } catch {
      return false
    }
    wanted = 'deriveBits'
  } else if (wanted === 'wrapKey') {
    if (!check('exportKey', third(), null)) return false
  } else if (wanted === 'unwrapKey') {
    if (!check('importKey', third(), null)) return false
  } else if (wanted === 'deriveBits') {
    length = extra === null ? null : wrapped(32, extra, { prefix: PREFIX, context: '3rd argument' })
  } else if (wanted === 'getPublicKey') {
    const named = attempt(given, 'exportKey')
    return named !== undefined && isAvailable(named.name) && /^(ML|SL|RS|EC|Ed|X2|X4)/.test(named.name)
  } else if (wanted === 'encapsulateKey' || wanted === 'decapsulateKey') {
    const target = attempt(third(), 'importKey')
    if (target === undefined) return false
    const sized = ['HMAC', 'KMAC128', 'KMAC256'].includes(target.name) && (target.length === undefined || target.length === 256)
    if (!SHARED.includes(target.name) && !sized) return false
  }
  return check(wanted, given, length)
}
