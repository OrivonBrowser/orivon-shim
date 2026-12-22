// `KeyObject.from(cryptoKey)` and `keyObject.toCryptoKey()`, which Node answers at once. A key's material is
// kept beside it (keys.ts), and `toCryptoKey` of a platform algorithm gives a key that the platform imports at
// its first use.

import { Buffer } from 'buffer'
import { createPrivateKey, createPublicKey, createSecretKey, registerCryptoKeyBridge, secretKeyBytes, type KeyObject } from '../crypto-key-object.js'
import { implementationFor } from './dispatch.js'
import { dataError, notSupportedError, syntaxError } from './errors.js'
import { nonEmpty, wrapShim } from './import.js'
import { keyFacts, materialOf, shimEntry, shimKey, type Material } from './keys.js'
import { normalizeAlgorithm } from './normalize.js'
import { privateKeyObject } from './public-key.js'
import type { KeyRecord, NormalizedAlgorithm, ShimKeyType } from './registry.js'
import { checkUsages } from './usages.js'
import { algorithmIdentifier, keyUsages } from './webidl.js'

type Exportable = KeyObject & { export: (options: object) => unknown }

function publicKeyObject (material: Material): KeyObject {
  if (material.format === 'jwk') return createPublicKey({ key: material.data, format: 'jwk' })
  return createPublicKey({ key: Buffer.from(material.data as Uint8Array), format: 'der', type: 'spki' })
}

function keyObjectFrom (key: CryptoKey): KeyObject {
  const entry = shimEntry(key)
  if (entry?.implementation !== undefined) {
    const { implementation, record } = entry
    if (record.type === 'secret') return createSecretKey(Buffer.from(record.material as Uint8Array))
    const format = record.type === 'public' ? 'spki' : 'pkcs8'
    const der = implementation.exportKey?.(format, record)
    if (der === undefined || der instanceof Promise) throw notSupportedError(`${record.algorithm.name} has no KeyObject here`)
    const material: Material = { format, data: der as Uint8Array }
    return record.type === 'public' ? publicKeyObject(material) : privateKeyObject(material)
  }
  const material = entry?.pending?.material ?? materialOf(key)
  if (material === undefined) throw notSupportedError('KeyObject.from needs a key made by crypto.webcrypto.subtle, not by the page\'s own crypto.subtle')
  const { type } = keyFacts(key)
  if (type === 'secret') return createSecretKey(Buffer.from(material.data as Uint8Array))
  return type === 'public' ? publicKeyObject(material) : privateKeyObject(material)
}

const CIPHER: readonly KeyUsage[] = ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey']
const DERIVE: readonly KeyUsage[] = ['deriveKey', 'deriveBits']
const CURVES: Readonly<Record<string, string>> = { prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' }

/** The usages each half of a platform algorithm's key may have. */
function allowedUsages (name: string, type: ShimKeyType): readonly KeyUsage[] {
  if (name === 'AES-KW') return ['wrapKey', 'unwrapKey']
  if (name.startsWith('AES-')) return CIPHER
  if (name === 'HMAC') return ['sign', 'verify']
  if (name === 'HKDF' || name === 'PBKDF2') return DERIVE
  if (name === 'ECDH' || name === 'X25519') return type === 'private' ? DERIVE : []
  if (name === 'RSA-OAEP') return type === 'private' ? ['decrypt', 'unwrapKey'] : ['encrypt', 'wrapKey']
  return type === 'private' ? ['sign'] : ['verify']
}

/** How Node's message names a kind of key: `an AES`, `an ECDSA`, `a HKDF`. */
function kindOf (name: string): string {
  if (name.startsWith('AES-')) return 'an AES'
  return name === 'HKDF' || name === 'PBKDF2' ? `a ${name}` : `an ${name}`
}

/** `CryptoKey.algorithm` of the key the platform will make, checked against the `KeyObject` as Node checks. */
function described (key: KeyObject, wanted: NormalizedAlgorithm, material: Material): NormalizedAlgorithm {
  const { name } = wanted
  if (key.type === 'secret') {
    const bits = (material.data as Uint8Array).length * 8
    if (name.startsWith('AES-')) {
      if (bits !== 128 && bits !== 192 && bits !== 256) throw dataError('Invalid key length')
      return { name, length: bits }
    }
    if (name === 'HMAC') {
      if (bits === 0) throw dataError('Zero-length key is not supported')
      if (wanted.length !== undefined && wanted.length !== bits) throw dataError('Invalid key length')
      return { name, hash: wanted.hash, length: bits }
    }
    if (name === 'HKDF' || name === 'PBKDF2') return { name }
    throw dataError('Invalid key type')
  }
  const asymmetric = key as unknown as { asymmetricKeyType: string, asymmetricKeyDetails?: { modulusLength?: number, publicExponent?: bigint, namedCurve?: string } }
  const kind = asymmetric.asymmetricKeyType
  if (name.startsWith('RSA')) {
    if (kind !== 'rsa' && kind !== 'rsa-pss') throw dataError('Invalid key type')
    const details = asymmetric.asymmetricKeyDetails ?? {}
    let exponent = (details.publicExponent ?? 0n).toString(16)
    if (exponent.length % 2 !== 0) exponent = `0${exponent}`
    return { name, hash: wanted.hash, modulusLength: details.modulusLength, publicExponent: Uint8Array.from(Buffer.from(exponent, 'hex')) }
  }
  if (name === 'ECDSA' || name === 'ECDH') {
    if (kind !== 'ec') throw dataError('Invalid key type')
    if (CURVES[asymmetric.asymmetricKeyDetails?.namedCurve ?? ''] !== wanted.namedCurve) throw dataError('Named curve mismatch')
    return { name, namedCurve: wanted.namedCurve }
  }
  if (kind !== name.toLowerCase()) throw dataError('Invalid key type')
  return { name }
}

function cryptoKeyFrom (key: KeyObject, algorithm: unknown, extractable: unknown, usages: unknown): CryptoKey {
  const where = {}
  const normalized = normalizeAlgorithm(algorithmIdentifier(algorithm, where), 'importKey')
  const exportable = Boolean(extractable)
  const wanted = [...new Set(keyUsages(usages, where))]
  const type = key.type
  const material: Material = type === 'secret'
    ? { format: 'raw-secret', data: new Uint8Array(secretKeyBytes(key)) }
    : { format: type === 'public' ? 'spki' : 'pkcs8', data: new Uint8Array((key as Exportable).export({ format: 'der', type: type === 'public' ? 'spki' : 'pkcs8' }) as Uint8Array) }
  const implementation = implementationFor(normalized, material)
  if (implementation !== undefined) {
    const record = implementation.importKey?.(material.format, material.data, normalized, exportable, wanted)
    if (record === undefined || record instanceof Promise) throw notSupportedError(`Unable to import ${normalized.name} using ${material.format} format`)
    nonEmpty(record.type, record.usages, 'importing')
    return wrapShim(record as KeyRecord, implementation)
  }
  const full = described(key, normalized, material)
  const generic = full.name === 'HKDF' || full.name === 'PBKDF2'
  if (generic && exportable) throw syntaxError(`${full.name} keys are not extractable`)
  checkUsages(wanted, allowedUsages(full.name, type), `Unsupported key usage for ${full.name.startsWith('RSA') ? `an ${full.name}` : kindOf(full.name)} key`)
  nonEmpty(type, wanted, 'importing')
  const record: KeyRecord = { type, algorithm: full, extractable: exportable, usages: wanted, material: undefined }
  return shimKey({ record, implementation: undefined, pending: { material, algorithm: full } })
}

registerCryptoKeyBridge({ keyObjectFrom, cryptoKeyFrom })
