// Node's `normalizeAlgorithm` (lib/internal/crypto/util.js of Node 24.11.1, MIT): which algorithm a name means
// for an operation, and its parameters read through the dictionary Node reads them through.

import { notSupportedError } from './errors.js'
import { findAlgorithm, type NormalizedAlgorithm, type SubtleOperation } from './registry.js'
import { copyOf, dictionaries, type DictionaryName } from './webidl.js'

/** Operations as the table of Node has them: the two key-encapsulation pairs are one each, and `deriveKey`
 * reads its target's length under `get key length`. */
export type TableOperation = Exclude<SubtleOperation, 'encapsulateBits' | 'decapsulateBits' | 'getPublicKey'> | 'encapsulate' | 'decapsulate' | 'wrapKey' | 'unwrapKey' | 'get key length'

type Operations = Partial<Record<TableOperation, DictionaryName | null>>

const keys = (generateKey: DictionaryName | null, importKey: DictionaryName | null = null): Operations => ({ generateKey, exportKey: null, importKey })
const cipher = (params: DictionaryName): Operations => ({ ...keys('AesKeyGenParams'), encrypt: params, decrypt: params, 'get key length': 'AesDerivedKeyParams' })
const rsa = (op: Operations): Operations => ({ ...keys('RsaHashedKeyGenParams', 'RsaHashedImportParams'), ...op })
const signs = (params: DictionaryName | null): Operations => ({ sign: params, verify: params })
const curve = (op: Operations): Operations => ({ ...keys('EcKeyGenParams', 'EcKeyImportParams'), ...op })
const kmac: Operations = { ...keys('KmacKeyGenParams', 'KmacImportParams'), ...signs('KmacParams'), 'get key length': 'KmacImportParams' }
const argon: Operations = { importKey: null, deriveBits: 'Argon2Params', 'get key length': null }
const mlDsa: Operations = { ...keys(null), ...signs('ContextParams') }
const mlKem: Operations = { ...keys(null), encapsulate: null, decapsulate: null }
const xdh: Operations = { ...keys(null), deriveBits: 'EcdhKeyDeriveParams' }
const digest = (params: DictionaryName | null = null): Operations => ({ digest: params })

const ALGORITHMS: Readonly<Record<string, Operations>> = {
  'AES-CBC': cipher('AesCbcParams'),
  'AES-CTR': cipher('AesCtrParams'),
  'AES-GCM': cipher('AeadParams'),
  'AES-KW': { ...keys('AesKeyGenParams'), 'get key length': 'AesDerivedKeyParams', wrapKey: null, unwrapKey: null },
  'AES-OCB': cipher('AeadParams'),
  Argon2d: argon,
  Argon2i: argon,
  Argon2id: argon,
  'ChaCha20-Poly1305': { ...keys(null), encrypt: 'AeadParams', decrypt: 'AeadParams', 'get key length': null },
  cSHAKE128: digest('CShakeParams'),
  cSHAKE256: digest('CShakeParams'),
  ECDH: curve({ deriveBits: 'EcdhKeyDeriveParams' }),
  ECDSA: curve(signs('EcdsaParams')),
  Ed25519: { ...keys(null), ...signs(null) },
  Ed448: { ...keys(null), ...signs('ContextParams') },
  HKDF: { importKey: null, deriveBits: 'HkdfParams', 'get key length': null },
  HMAC: { ...keys('HmacKeyGenParams', 'HmacImportParams'), ...signs(null), 'get key length': 'HmacImportParams' },
  KMAC128: kmac,
  KMAC256: kmac,
  'ML-DSA-44': mlDsa,
  'ML-DSA-65': mlDsa,
  'ML-DSA-87': mlDsa,
  'ML-KEM-512': mlKem,
  'ML-KEM-768': mlKem,
  'ML-KEM-1024': mlKem,
  PBKDF2: { importKey: null, deriveBits: 'Pbkdf2Params', 'get key length': null },
  'RSA-OAEP': rsa({ encrypt: 'RsaOaepParams', decrypt: 'RsaOaepParams' }),
  'RSA-PSS': rsa(signs('RsaPssParams')),
  'RSASSA-PKCS1-v1_5': rsa(signs(null)),
  'SHA-1': digest(),
  'SHA-256': digest(),
  'SHA-384': digest(),
  'SHA-512': digest(),
  'SHA3-256': digest(),
  'SHA3-384': digest(),
  'SHA3-512': digest(),
  X25519: xdh,
  X448: xdh
}

/** The dictionary members that are a `BufferSource`, copied, and those that name a hash, normalized in turn. */
const BYTES = ['iv', 'additionalData', 'publicExponent', 'salt', 'info', 'label', 'context', 'functionName', 'customization', 'associatedData', 'nonce', 'secretValue', 'counter']

/** The algorithm `given` names for `operation`, or Node's `NotSupportedError`. */
export function normalizeAlgorithm (given: unknown, operation: TableOperation): NormalizedAlgorithm {
  if (typeof given === 'string') return normalizeAlgorithm({ name: given }, operation)
  const where = { prefix: 'Failed to normalize algorithm', context: 'passed algorithm' }
  const wanted = (dictionaries.Algorithm(given, where) as { name: string }).name.toUpperCase()
  const name = Object.keys(ALGORITHMS).find((known) => known.toUpperCase() === wanted && operation in (ALGORITHMS[known] as Operations))
  if (name === undefined) throw notSupportedError('Unrecognized algorithm name')
  const dictionary = (ALGORITHMS[name] as Operations)[operation]
  if (dictionary === null || dictionary === undefined) return { name }
  const out = dictionaries[dictionary](given, where)
  out.name = name
  for (const member of Object.keys(out)) {
    if (member === 'hash') out.hash = normalizeAlgorithm(out.hash, 'digest')
    else if (BYTES.includes(member)) out[member] = copyOf(out[member] as ArrayBuffer | ArrayBufferView)
  }
  return out as NormalizedAlgorithm
}

/** The algorithms the platform computes as Node does. */
const PLATFORM = new Set(['RSASSA-PKCS1-v1_5', 'RSA-PSS', 'RSA-OAEP', 'ECDSA', 'ECDH', 'Ed25519', 'X25519', 'AES-CBC', 'AES-CTR', 'AES-GCM', 'AES-KW', 'HMAC', 'HKDF', 'PBKDF2', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512'])

/** Whether this folder or the platform can compute `name` at all. */
export const isAvailable = (name: string): boolean => PLATFORM.has(name) || findAlgorithm(name) !== undefined
