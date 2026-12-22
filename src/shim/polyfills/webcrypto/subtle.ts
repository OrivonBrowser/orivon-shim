// Node's `SubtleCrypto` (lib/internal/crypto/webcrypto.js of Node 24.11.1, MIT): its argument checks and errors,
// in its order, over the algorithms this folder computes and the platform's for the rest.

import { codedError } from '../../node-errors.js'
import { wrapAesKw } from './ciphers.js'
import { deriveRaw } from './derive.js'
import { implementationFor } from './dispatch.js'
import { ecdsaSha3 } from './ecdsa-sha3.js'
import { cannotExport, dataError, invalidAccessError, notSupportedError } from './errors.js'
import { importNormalized, nonEmpty, wrapShim } from './import.js'
import { isSha3 } from './kdf-sha3.js'
import { hasUsage as has, keyFacts, materialOf, shimEntry } from './keys.js'
import { normalizeAlgorithm, type TableOperation } from './normalize.js'
import { asNode, failed, ivRefused } from './platform-errors.js'
import { platform, platformExport, platformGenerate, platformKey, platformUnwrapBytes, platformWrapBytes } from './platform.js'
import { publicKeyOf } from './public-key.js'
import { saltLengthWithin } from './rsa-sha3.js'
import { findAlgorithm, type KeyPairRecords, type KeyRecord, type NormalizedAlgorithm, type ShimKeyFormat } from './registry.js'
import { supports } from './supports.js'
import { getKeyLength } from './key-length.js'
import { algorithmIdentifier, bufferSource, copyOf, cryptoKey, jsonWebKey, keyFormat, keyUsages, maxLength, requiredArguments, wrapped } from './webidl.js'

const at = (prefix: string, ordinal: string): { prefix: string, context: string } => ({ prefix, context: `${ordinal} argument` })
const prefixOf = (method: string): string => `Failed to execute '${method}' on 'SubtleCrypto'`

const exact = (data: Uint8Array): ArrayBuffer => data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data.buffer as ArrayBuffer : new Uint8Array(data).buffer

function isPair (value: KeyRecord | KeyPairRecords): value is KeyPairRecords {
  return 'publicKey' in value
}

/** `sign`, `verify`, `encrypt` and `decrypt` by the key's own implementation, or the platform's. */
async function signVerify (given: unknown, key: CryptoKey, data: Uint8Array, signature?: Uint8Array): Promise<ArrayBuffer | boolean> {
  const usage = signature === undefined ? 'sign' : 'verify'
  const algorithm = normalizeAlgorithm(given, usage)
  if (!has(key, usage) || algorithm.name !== keyFacts(key).algorithm.name) throw invalidAccessError(`Unable to use this key to ${usage}`)
  const entry = shimEntry(key)
  if (entry?.implementation !== undefined) {
    const { implementation, record } = entry
    if (signature === undefined) {
      if (implementation.sign === undefined) throw notSupportedError('Unrecognized algorithm name')
      return exact(await implementation.sign(algorithm, record, data))
    }
    if (implementation.verify === undefined) throw notSupportedError('Unrecognized algorithm name')
    return await implementation.verify(algorithm, record, signature, data)
  }
  if (algorithm.name === 'ECDSA' && isSha3(algorithm)) return ecdsaSha3(algorithm, key, data, signature)
  const real = await platformKey(key, entry)
  // Chromium answers false for a salt the modulus has no room for, where Node rejects.
  if (algorithm.name === 'RSA-PSS') {
    const { modulusLength, hash } = keyFacts(real).algorithm as unknown as RsaHashedKeyAlgorithm
    saltLengthWithin(algorithm.saltLength as number, modulusLength, DIGEST_BYTES[hash.name] as number)
  }
  const asked = { operation: usage, algorithm } as const
  if (signature === undefined) return await asNode(asked, async () => await platform().sign(algorithm, real, data as Uint8Array<ArrayBuffer>))
  return await asNode(asked, async () => await platform().verify(algorithm, real, signature as Uint8Array<ArrayBuffer>, data as Uint8Array<ArrayBuffer>))
}

const DIGEST_BYTES: Readonly<Record<string, number>> = { 'SHA-1': 20, 'SHA-256': 32, 'SHA-384': 48, 'SHA-512': 64 }

/** Node's limits on a GCM IV, which Chromium does not have: 12 to 128 bytes. */
function checkGcmIv (algorithm: NormalizedAlgorithm): void {
  if (algorithm.name !== 'AES-GCM') return
  const { length } = algorithm.iv as Uint8Array
  if (length < 12) throw ivRefused()
  if (length > 128) throw failed(new Error('invalid iv length'))
}

async function cipherOrWrap (decrypt: boolean, algorithm: NormalizedAlgorithm, key: CryptoKey, data: Uint8Array, usage: 'encrypt' | 'decrypt' | 'wrapKey' | 'unwrapKey'): Promise<Uint8Array> {
  if (keyFacts(key).algorithm.name !== algorithm.name || !has(key, usage)) throw invalidAccessError('The requested operation is not valid for the provided key')
  maxLength(data, 'data')
  checkGcmIv(algorithm)
  const entry = shimEntry(key)
  const wrapping = usage === 'wrapKey' || usage === 'unwrapKey'
  if (entry?.implementation !== undefined) {
    const { implementation, record } = entry
    if (algorithm.name === 'AES-KW' && wrapping) return wrapAesKw(decrypt, record.material as Uint8Array, data)
    const run = decrypt ? implementation.decrypt : implementation.encrypt
    if (run === undefined) throw notSupportedError('Unrecognized algorithm name')
    return await run(algorithm, record, data)
  }
  const real = await platformKey(key, entry)
  if (wrapping) return await (decrypt ? platformUnwrapBytes : platformWrapBytes)(data, real, algorithm)
  const bytes = data as Uint8Array<ArrayBuffer>
  const asked = { operation: decrypt ? 'decrypt' : 'encrypt', algorithm, data } as const
  return new Uint8Array(await asNode(asked, async () => await (decrypt ? platform().decrypt(algorithm, real, bytes) : platform().encrypt(algorithm, real, bytes))))
}

async function exportAs (format: ShimKeyFormat, key: CryptoKey): Promise<ArrayBuffer | JsonWebKey> {
  const { algorithm, extractable, type } = keyFacts(key)
  const { name } = algorithm
  try {
    normalizeAlgorithm(algorithm, 'exportKey')
  } catch {
    throw notSupportedError(`${name} key export is not supported`)
  }
  if (!extractable) throw new DOMException('key is not extractable', 'InvalidAccessException')
  const entry = shimEntry(key)
  if (entry?.implementation === undefined) return await platformExport(format, await platformKey(key, entry))
  if (entry.implementation.exportKey === undefined) throw notSupportedError(`${name} key export is not supported`)
  const out = await entry.implementation.exportKey(format, entry.record)
  if (out === undefined) throw cannotExport(name, type, format)
  return out instanceof Uint8Array ? exact(out) : out as JsonWebKey
}

function encapsulation (given: unknown, key: CryptoKey, usage: string, side: 'encapsulate' | 'decapsulate'): void {
  const algorithm = normalizeAlgorithm(given, side)
  if (algorithm.name !== keyFacts(key).algorithm.name) throw invalidAccessError('key algorithm mismatch')
  if (!has(key, usage)) throw invalidAccessError(`${side === 'encapsulate' ? 'encapsulation' : 'decapsulation'}Key does not have ${usage} usage`)
}

async function encapsulated (key: CryptoKey): Promise<{ sharedKey: Uint8Array, ciphertext: Uint8Array }> {
  const entry = shimEntry(key)
  if (entry?.implementation?.encapsulateBits === undefined) throw notSupportedError('Unrecognized algorithm name')
  return await entry.implementation.encapsulateBits({ name: entry.record.algorithm.name }, entry.record)
}

async function decapsulated (key: CryptoKey, ciphertext: Uint8Array): Promise<Uint8Array> {
  const entry = shimEntry(key)
  if (entry?.implementation?.decapsulateBits === undefined) throw notSupportedError('Unrecognized algorithm name')
  return await entry.implementation.decapsulateBits({ name: entry.record.algorithm.name }, entry.record, ciphertext)
}

const TOKEN = Symbol('subtle')

export class SubtleCrypto {
  constructor (token?: symbol) {
    if (token !== TOKEN) throw codedError(TypeError, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
  }

  static supports (operation: unknown, algorithm: unknown, extra: unknown = null): boolean {
    if (this !== SubtleCrypto) throw codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type SubtleCrypto constructor')
    requiredArguments(arguments.length, 2, prefixOf('supports'))
    return supports(operation, algorithm, extra)
  }

  get [Symbol.toStringTag] (): string { return 'SubtleCrypto' }

  async digest (algorithm: unknown, data: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('digest')
    requiredArguments(arguments.length, 2, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const source = bufferSource(data, at(prefix, '2nd'))
    const normalized = normalizeAlgorithm(given, 'digest')
    const bytes = copyOf(source)
    const registered = findAlgorithm(normalized.name)?.implementation
    if (registered === undefined) return await platform().digest(normalized, bytes)
    if (registered.digest === undefined) throw notSupportedError('Unrecognized algorithm name')
    return exact(await registered.digest(normalized, bytes))
  }

  async generateKey (algorithm: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey | CryptoKeyPair> {
    guard(this)
    const prefix = prefixOf('generateKey')
    requiredArguments(arguments.length, 3, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const wanted = keyUsages(usages, at(prefix, '3rd'))
    const normalized = normalizeAlgorithm(given, 'generateKey')
    const implementation = implementationFor(normalized)
    let result: CryptoKey | CryptoKeyPair
    if (implementation === undefined) {
      result = await platformGenerate(normalized, Boolean(extractable), wanted)
    } else {
      if (implementation.generateKey === undefined) throw notSupportedError('Unrecognized algorithm name')
      const made = await implementation.generateKey(normalized, Boolean(extractable), [...new Set(wanted)])
      result = isPair(made)
        ? { publicKey: wrapShim(made.publicKey, implementation), privateKey: wrapShim(made.privateKey, implementation) }
        : wrapShim(made, implementation)
    }
    const owned = keyFacts('privateKey' in result ? result.privateKey : result)
    nonEmpty(owned.type, owned.usages, 'creating a key')
    return result
  }

  async importKey (format: unknown, keyData: unknown, algorithm: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> {
    guard(this)
    const prefix = prefixOf('importKey')
    requiredArguments(arguments.length, 4, prefix)
    const as = keyFormat(format, at(prefix, '1st')) as ShimKeyFormat
    const data = as === 'jwk' ? jsonWebKey(keyData, at(prefix, '2nd')) : bufferSource(keyData, at(prefix, '2nd'))
    const given = algorithmIdentifier(algorithm, at(prefix, '3rd'))
    const wanted = keyUsages(usages, at(prefix, '5th'))
    const normalized = normalizeAlgorithm(given, 'importKey')
    return await importNormalized(as, as === 'jwk' ? data as JsonWebKey : copyOf(data as ArrayBuffer), normalized, Boolean(extractable), wanted)
  }

  async exportKey (format: unknown, key: unknown): Promise<ArrayBuffer | JsonWebKey> {
    guard(this)
    const prefix = prefixOf('exportKey')
    requiredArguments(arguments.length, 2, prefix)
    const as = keyFormat(format, at(prefix, '1st')) as ShimKeyFormat
    return await exportAs(as, cryptoKey(key, at(prefix, '2nd')))
  }

  async sign (algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('sign')
    requiredArguments(arguments.length, 3, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const held = cryptoKey(key, at(prefix, '2nd'))
    return await signVerify(given, held, copyOf(bufferSource(data, at(prefix, '3rd')))) as ArrayBuffer
  }

  async verify (algorithm: unknown, key: unknown, signature: unknown, data: unknown): Promise<boolean> {
    guard(this)
    const prefix = prefixOf('verify')
    requiredArguments(arguments.length, 4, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const held = cryptoKey(key, at(prefix, '2nd'))
    const mark = copyOf(bufferSource(signature, at(prefix, '3rd')))
    return await signVerify(given, held, copyOf(bufferSource(data, at(prefix, '4th'))), mark) as boolean
  }

  async encrypt (algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('encrypt')
    requiredArguments(arguments.length, 3, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const held = cryptoKey(key, at(prefix, '2nd'))
    const source = copyOf(bufferSource(data, at(prefix, '3rd')))
    return exact(await cipherOrWrap(false, normalizeAlgorithm(given, 'encrypt'), held, source, 'encrypt'))
  }

  async decrypt (algorithm: unknown, key: unknown, data: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('decrypt')
    requiredArguments(arguments.length, 3, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const held = cryptoKey(key, at(prefix, '2nd'))
    const source = copyOf(bufferSource(data, at(prefix, '3rd')))
    return exact(await cipherOrWrap(true, normalizeAlgorithm(given, 'decrypt'), held, source, 'decrypt'))
  }

  async wrapKey (format: unknown, key: unknown, wrappingKey: unknown, algorithm: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('wrapKey')
    requiredArguments(arguments.length, 4, prefix)
    const as = keyFormat(format, at(prefix, '1st')) as ShimKeyFormat
    const wrapped = cryptoKey(key, at(prefix, '2nd'))
    const wrapper = cryptoKey(wrappingKey, at(prefix, '3rd'))
    const given = algorithmIdentifier(algorithm, at(prefix, '4th'))
    const normalized = normalizedEither(given, 'wrapKey', 'encrypt')
    const exported = await exportAs(as, wrapped)
    let data: Uint8Array
    if (as === 'jwk') {
      const text = JSON.stringify(exported)
      // AES-KW takes multiples of 8 bytes only.
      const padded = normalized.name === 'AES-KW' && text.length % 8 !== 0 ? text + ' '.repeat(8 - (text.length % 8)) : text
      data = new TextEncoder().encode(padded)
    } else {
      data = new Uint8Array(exported as ArrayBuffer)
    }
    return exact(await cipherOrWrap(false, normalized, wrapper, data, 'wrapKey'))
  }

  async unwrapKey (format: unknown, wrappedKey: unknown, unwrappingKey: unknown, unwrapAlgorithm: unknown, keyAlgorithm: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> {
    guard(this)
    const prefix = prefixOf('unwrapKey')
    requiredArguments(arguments.length, 7, prefix)
    const as = keyFormat(format, at(prefix, '1st')) as ShimKeyFormat
    const source = copyOf(bufferSource(wrappedKey, at(prefix, '2nd')))
    const unwrapper = cryptoKey(unwrappingKey, at(prefix, '3rd'))
    const first = algorithmIdentifier(unwrapAlgorithm, at(prefix, '4th'))
    const second = algorithmIdentifier(keyAlgorithm, at(prefix, '5th'))
    const wanted = keyUsages(usages, at(prefix, '7th'))
    const unwrapping = normalizedEither(first, 'unwrapKey', 'decrypt')
    const target = normalizeAlgorithm(second, 'importKey')
    const opened = await cipherOrWrap(true, unwrapping, unwrapper, source, 'unwrapKey')
    let data: Uint8Array | JsonWebKey = opened
    if (as === 'jwk') {
      try {
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(opened)) as JsonWebKey
      } catch {
        throw dataError('Invalid wrapped JWK key')
      }
    }
    return await importNormalized(as, data, target, Boolean(extractable), wanted)
  }

  async deriveBits (algorithm: unknown, baseKey: unknown, length: unknown = null): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('deriveBits')
    requiredArguments(arguments.length, 2, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(baseKey, at(prefix, '2nd'))
    const bits = length === null ? null : wrapped(32, length, at(prefix, '3rd'))
    const normalized = normalizeAlgorithm(given, 'deriveBits')
    if (!has(key, 'deriveBits')) throw invalidAccessError('baseKey does not have deriveBits usage')
    if (keyFacts(key).algorithm.name !== normalized.name) throw invalidAccessError('Key algorithm mismatch')
    return exact(await deriveRaw(normalized, key, bits, 'deriveBits'))
  }

  async deriveKey (algorithm: unknown, baseKey: unknown, derivedKeyAlgorithm: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> {
    guard(this)
    const prefix = prefixOf('deriveKey')
    requiredArguments(arguments.length, 5, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(baseKey, at(prefix, '2nd'))
    const derived = algorithmIdentifier(derivedKeyAlgorithm, at(prefix, '3rd'))
    const wanted = keyUsages(usages, at(prefix, '5th'))
    const normalized = normalizeAlgorithm(given, 'deriveBits')
    const target = normalizeAlgorithm(derived, 'importKey')
    if (!has(key, 'deriveKey')) throw invalidAccessError('baseKey does not have deriveKey usage')
    if (keyFacts(key).algorithm.name !== normalized.name) throw invalidAccessError('Key algorithm mismatch')
    const bits = await deriveRaw(normalized, key, getKeyLength(normalizeAlgorithm(derivedKeyAlgorithm, 'get key length')), 'deriveKey')
    return await importNormalized('raw-secret', bits, target, Boolean(extractable), wanted)
  }

  async getPublicKey (key: unknown, usages: unknown): Promise<CryptoKey> {
    guard(this)
    const prefix = prefixOf('getPublicKey')
    requiredArguments(arguments.length, 2, prefix)
    const held = cryptoKey(key, at(prefix, '1st'))
    const wanted = keyUsages(usages, at(prefix, '2nd'))
    const { type } = keyFacts(held)
    if (type !== 'private') {
      if (type === 'secret') throw notSupportedError('key must be a private key')
      throw invalidAccessError('key must be a private key')
    }
    const entry = shimEntry(held)
    if (entry?.implementation !== undefined) {
      if (entry.implementation.getPublicKey === undefined) throw notSupportedError('Unrecognized algorithm name')
      return wrapShim(await entry.implementation.getPublicKey(entry.record, [...new Set(wanted)]), entry.implementation)
    }
    return await publicKeyOf(held, entry?.pending?.material ?? materialOf(held), wanted)
  }

  async encapsulateBits (algorithm: unknown, encapsulationKey: unknown): Promise<{ sharedKey: ArrayBuffer, ciphertext: ArrayBuffer }> {
    guard(this)
    const prefix = prefixOf('encapsulateBits')
    requiredArguments(arguments.length, 2, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(encapsulationKey, at(prefix, '2nd'))
    encapsulation(given, key, 'encapsulateBits', 'encapsulate')
    const made = await encapsulated(key)
    return { sharedKey: exact(made.sharedKey), ciphertext: exact(made.ciphertext) }
  }

  async encapsulateKey (algorithm: unknown, encapsulationKey: unknown, sharedKeyAlgorithm: unknown, extractable: unknown, usages: unknown): Promise<{ sharedKey: CryptoKey, ciphertext: ArrayBuffer }> {
    guard(this)
    const prefix = prefixOf('encapsulateKey')
    requiredArguments(arguments.length, 5, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(encapsulationKey, at(prefix, '2nd'))
    const shared = algorithmIdentifier(sharedKeyAlgorithm, at(prefix, '3rd'))
    const wanted = keyUsages(usages, at(prefix, '5th'))
    const target = normalizeAlgorithm(shared, 'importKey')
    encapsulation(given, key, 'encapsulateKey', 'encapsulate')
    const made = await encapsulated(key)
    const sharedKey = await importNormalized('raw-secret', made.sharedKey, target, Boolean(extractable), wanted)
    return { ciphertext: exact(made.ciphertext), sharedKey }
  }

  async decapsulateBits (algorithm: unknown, decapsulationKey: unknown, ciphertext: unknown): Promise<ArrayBuffer> {
    guard(this)
    const prefix = prefixOf('decapsulateBits')
    requiredArguments(arguments.length, 3, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(decapsulationKey, at(prefix, '2nd'))
    const source = copyOf(bufferSource(ciphertext, at(prefix, '3rd')))
    encapsulation(given, key, 'decapsulateBits', 'decapsulate')
    return exact(await decapsulated(key, source))
  }

  async decapsulateKey (algorithm: unknown, decapsulationKey: unknown, ciphertext: unknown, sharedKeyAlgorithm: unknown, extractable: unknown, usages: unknown): Promise<CryptoKey> {
    guard(this)
    const prefix = prefixOf('decapsulateKey')
    requiredArguments(arguments.length, 6, prefix)
    const given = algorithmIdentifier(algorithm, at(prefix, '1st'))
    const key = cryptoKey(decapsulationKey, at(prefix, '2nd'))
    const source = copyOf(bufferSource(ciphertext, at(prefix, '3rd')))
    const shared = algorithmIdentifier(sharedKeyAlgorithm, at(prefix, '4th'))
    const wanted = keyUsages(usages, at(prefix, '6th'))
    const target = normalizeAlgorithm(shared, 'importKey')
    encapsulation(given, key, 'decapsulateKey', 'decapsulate')
    return await importNormalized('raw-secret', await decapsulated(key, source), target, Boolean(extractable), wanted)
  }
}

function normalizedEither (given: unknown, first: TableOperation, second: TableOperation): NormalizedAlgorithm {
  try {
    return normalizeAlgorithm(given, first)
  } catch {
    return normalizeAlgorithm(given, second)
  }
}

Object.defineProperty(SubtleCrypto, 'name', { value: 'SubtleCrypto' })

export const subtle = new SubtleCrypto(TOKEN)

function guard (self: unknown): void {
  if (self !== subtle) throw codedError(TypeError, 'ERR_INVALID_THIS', 'Value of "this" must be of type SubtleCrypto')
}

