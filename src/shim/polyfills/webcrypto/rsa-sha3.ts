// RSASSA-PKCS1-v1_5, RSA-PSS and RSA-OAEP with a SHA-3 hash (RFC 8017), which the platform's RSA has none of.
// A key's material is its JWK. The private operation is crypto-rsa-signature.ts's, blinded and checked against a
// fault, and no public operation runs on a key OpenSSL runs none with. BigInt's arithmetic is not constant-time.

import { Buffer } from 'buffer'
import { codedError } from '../../node-errors.js'
import { power } from '../crypto-curves.js'
import type { RsaKey } from '../crypto-key-encoding.js'
import { createPrivateKey, createPublicKey, type KeyObject } from '../crypto-key-object.js'
import { privateOperation, publicKeyFault } from '../crypto-rsa-signature.js'
import { firstElement } from './der.js'
import { cannotExport, cannotImport, dataError, operationError } from './errors.js'
import { SHA3 } from './mac.js'
import { platform } from './platform.js'
import type { AlgorithmImplementation, KeyRecord, NormalizedAlgorithm, ShimKeyFormat, ShimKeyType } from './registry.js'
import { fromBase64Url, randomBytes } from './secret.js'
import { checkUsages } from './usages.js'

type Hash = (data: Uint8Array) => Uint8Array
type Exportable = KeyObject & { export: (options: object) => unknown, asymmetricKeyType: string, asymmetricKeyDetails: { modulusLength: number, publicExponent: bigint } }

const hashOf = (algorithm: KeyAlgorithm | NormalizedAlgorithm): { name: string, run: Hash } => {
  const { name } = (algorithm as unknown as { hash: { name: keyof typeof SHA3 } }).hash
  return { name, run: SHA3[name] }
}

// The DER of `DigestInfo` before the digest, whose OIDs are 2.16.840.1.101.3.4.2.8 to .10.
const DIGEST_INFO: Readonly<Record<string, readonly number[]>> = {
  'SHA3-256': [0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x08, 0x05, 0x00, 0x04, 0x20],
  'SHA3-384': [0x30, 0x41, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x09, 0x05, 0x00, 0x04, 0x30],
  'SHA3-512': [0x30, 0x51, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x0a, 0x05, 0x00, 0x04, 0x40]
}

function allowed (name: string, type: ShimKeyType): readonly KeyUsage[] {
  if (name === 'RSA-OAEP') return type === 'private' ? ['decrypt', 'unwrapKey'] : ['encrypt', 'wrapKey']
  return type === 'private' ? ['sign'] : ['verify']
}

const toBig = (bytes: Uint8Array): bigint => bytes.length === 0 ? 0n : BigInt(`0x${Buffer.from(bytes).toString('hex')}`)
const toBytes = (value: bigint, length: number): Uint8Array => new Uint8Array(Buffer.from(value.toString(16).padStart(length * 2, '0'), 'hex'))
const field = (jwk: JsonWebKey, name: 'n' | 'e' | 'd' | 'p' | 'q' | 'dp' | 'dq' | 'qi'): bigint => toBig(fromBase64Url(jwk[name] as string))

interface Rsa { readonly length: number, readonly bits: number, readonly apply: (input: Uint8Array) => Uint8Array | undefined }

/**
 * The key's operation on a block as long as the modulus, or `undefined` for a block that is not below it and for a
 * public key OpenSSL runs no operation with.
 */
function rsaOf (record: KeyRecord): Rsa {
  const jwk = record.material as JsonWebKey
  const key: RsaKey = { kind: 'rsa', n: field(jwk, 'n'), e: field(jwk, 'e') }
  if (record.type === 'private') key.secret = { d: field(jwk, 'd'), p: field(jwk, 'p'), q: field(jwk, 'q'), dp: field(jwk, 'dp'), dq: field(jwk, 'dq'), qi: field(jwk, 'qi') }
  const refused = key.secret === undefined && publicKeyFault(key) !== undefined
  const bits = key.n.toString(2).length
  const length = Math.ceil(bits / 8)
  return {
    bits,
    length,
    apply: (input) => {
      if (refused || input.length !== length) return undefined
      const x = toBig(input)
      if (x >= key.n) return undefined
      return toBytes(key.secret === undefined ? power(x, key.e, key.n) : privateOperation(key, x), length)
    }
  }
}

const join = (...parts: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array => new Uint8Array(Buffer.concat(parts.map((part) => Uint8Array.from(part))))
const xor = (a: Uint8Array, b: Uint8Array): Uint8Array => a.map((byte, at) => byte ^ (b[at] as number))
const equal = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])

/** MGF1 over `hash`: `length` bytes from `seed`. */
function mask (hash: Hash, seed: Uint8Array, length: number): Uint8Array {
  const blocks: Uint8Array[] = []
  for (let counter = 0, made = 0; made < length; counter++) {
    const block = hash(join(seed, [counter >>> 24, (counter >>> 16) & 255, (counter >>> 8) & 255, counter & 255]))
    blocks.push(block)
    made += block.length
  }
  return join(...blocks).subarray(0, length)
}

function pkcs1 (name: string, digest: Uint8Array, length: number): Uint8Array {
  const tail = join(DIGEST_INFO[name] as number[], digest)
  if (length < tail.length + 11) throw operationError('The operation failed for an operation-specific reason')
  return join([0, 1], new Uint8Array(length - tail.length - 3).fill(255), [0], tail)
}

const pssHash = (hash: Hash, digest: Uint8Array, salt: Uint8Array): Uint8Array => hash(join(new Uint8Array(8), digest, salt))

function pssSign (hash: Hash, digest: Uint8Array, saltLength: number, key: Rsa): Uint8Array {
  const emLength = Math.ceil((key.bits - 1) / 8)
  const dbLength = emLength - digest.length - 1
  const salt = randomBytes(saltLength)
  const seed = pssHash(hash, digest, salt)
  const db = join(new Uint8Array(dbLength - saltLength - 1), [1], salt)
  const masked = xor(db, mask(hash, seed, dbLength))
  masked[0] = (masked[0] as number) & (0xff >>> (8 * emLength - key.bits + 1))
  return join(new Uint8Array(key.length - emLength), masked, seed, [0xbc])
}

function pssVerify (hash: Hash, digest: Uint8Array, saltLength: number, key: Rsa, block: Uint8Array): boolean {
  const emLength = Math.ceil((key.bits - 1) / 8)
  const dbLength = emLength - digest.length - 1
  const em = block.subarray(key.length - emLength)
  if (block.subarray(0, key.length - emLength).some((byte) => byte !== 0) || em[emLength - 1] !== 0xbc) return false
  const top = 0xff >>> (8 * emLength - key.bits + 1)
  if (((em[0] as number) & ~top) !== 0) return false
  const seed = em.subarray(dbLength, emLength - 1)
  const db = xor(em.subarray(0, dbLength), mask(hash, seed, dbLength))
  db[0] = (db[0] as number) & top
  const start = dbLength - saltLength
  if (db.subarray(0, start - 1).some((byte) => byte !== 0) || db[start - 1] !== 1) return false
  return equal(pssHash(hash, digest, db.subarray(start)), seed)
}

const failed = (cause?: Error): DOMException => operationError('The operation failed for an operation-specific reason', cause)

/** Node's refusal of a salt that does not fit beside the digest in the modulus. */
export function saltLengthWithin (length: number, modulusBits: number, digestLength: number): number {
  const max = Math.ceil((modulusBits - 1) / 8) - digestLength - 2
  if (length <= max) return length
  throw failed(codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "algorithm.saltLength" is out of range. It must be >= 0 && <= ${max}. Received ${length}`))
}

function oaep (decrypting: boolean, algorithm: NormalizedAlgorithm, record: KeyRecord, data: Uint8Array): Uint8Array {
  const { run } = hashOf(record.algorithm)
  const key = rsaOf(record)
  const label = run((algorithm.label as Uint8Array | undefined) ?? new Uint8Array(0))
  const size = label.length
  if (!decrypting) {
    const padding = key.length - data.length - 2 * size - 2
    if (padding < 0) throw failed()
    const seed = randomBytes(size)
    const db = join(label, new Uint8Array(padding), [1], data)
    const maskedDb = xor(db, mask(run, seed, db.length))
    const out = key.apply(join([0], xor(seed, mask(run, maskedDb, size)), maskedDb))
    if (out === undefined) throw failed()
    return out
  }
  const block = key.apply(data)
  if (block === undefined || key.length < 2 * size + 2) throw failed()
  const maskedDb = block.subarray(1 + size)
  const seed = xor(block.subarray(1, 1 + size), mask(run, maskedDb, size))
  return openOaep(block[0] as number, xor(maskedDb, mask(run, seed, maskedDb.length)), label)
}

/**
 * The message in a decrypted OAEP block: a first byte of zero, then `db`, which is `label hash || 00.. || 01 ||
 * message`. Every byte is read and the findings are gathered into one flag, so that neither the time taken nor the
 * error says which part of the padding was wrong.
 */
export function openOaep (first: number, db: Uint8Array, label: Uint8Array): Uint8Array {
  let bad = first
  for (let at = 0; at < label.length; at++) bad |= (db[at] as number) ^ (label[at] as number)
  let looking = 1
  let start = 0
  for (let at = label.length; at < db.length; at++) {
    const byte = db[at] as number
    const zero = (byte - 1) >>> 31
    const one = ((byte ^ 1) - 1) >>> 31
    start |= (at + 1) & -(looking & one)
    bad |= looking & (zero ^ 1) & (one ^ 1)
    looking &= one ^ 1
  }
  if ((bad | looking) !== 0) throw failed()
  return db.slice(start)
}

function keyObject (type: ShimKeyType, format: ShimKeyFormat, data: Uint8Array | JsonWebKey): Exportable {
  const make = type === 'public' ? createPublicKey : createPrivateKey
  const key = format === 'jwk' ? { key: data, format } : { key: Buffer.from(firstElement(data as Uint8Array)), format: 'der', type: format }
  return make(key) as Exportable
}

function record (type: ShimKeyType, key: Exportable, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  const { modulusLength, publicExponent } = key.asymmetricKeyDetails
  const exponent = publicExponent.toString(16)
  return {
    type,
    algorithm: { name: algorithm.name, modulusLength, publicExponent: toBytes(publicExponent, Math.ceil(exponent.length / 2)), hash: { name: hashOf(algorithm).name } },
    extractable,
    usages: [...usages],
    material: key.export({ format: 'jwk' }) as JsonWebKey
  }
}

function importJwk (jwk: JsonWebKey, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  if (jwk.kty !== 'RSA') throw dataError('Invalid JWK "kty" Parameter')
  const type = jwk.d === undefined ? 'public' : 'private'
  checkUsages(usages, allowed(algorithm.name, type), `Unsupported key usage for an ${algorithm.name} key`)
  const use = algorithm.name === 'RSA-OAEP' ? 'enc' : 'sig'
  if (usages.length > 0 && jwk.use !== undefined && jwk.use !== use) throw dataError('Invalid JWK "use" Parameter')
  if (jwk.key_ops !== undefined && usages.some((usage) => !(jwk.key_ops as string[]).includes(usage))) throw dataError('Key operations and usage mismatch')
  if (jwk.ext === false && extractable) throw dataError('JWK "ext" Parameter and extractable mismatch')
  let key: Exportable
  try {
    key = keyObject(type, 'jwk', jwk)
  } catch (cause) {
    throw dataError('Invalid keyData', cause)
  }
  return record(type, key, algorithm, extractable, usages)
}

function importKey (format: ShimKeyFormat, data: Uint8Array | JsonWebKey, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  if (format === 'jwk') return importJwk(data as JsonWebKey, algorithm, extractable, usages)
  if (format !== 'spki' && format !== 'pkcs8') throw cannotImport(algorithm.name, format)
  const type = format === 'spki' ? 'public' : 'private'
  checkUsages(usages, allowed(algorithm.name, type), `Unsupported key usage for an ${algorithm.name} key`)
  let key: Exportable
  try {
    key = keyObject(type, format, data)
  } catch (cause) {
    throw dataError('Invalid keyData', cause)
  }
  if (key.asymmetricKeyType !== 'rsa') throw dataError('Invalid key type')
  return record(type, key, algorithm, extractable, usages)
}

export const rsaSha3: AlgorithmImplementation = {
  async generateKey (algorithm, extractable, usages) {
    const oaepKey = algorithm.name === 'RSA-OAEP'
    checkUsages(usages, oaepKey ? ['encrypt', 'decrypt', 'wrapKey', 'unwrapKey'] : ['sign', 'verify'], 'Unsupported key usage for a RSA key')
    const both: KeyUsage[] = oaepKey ? ['encrypt', 'decrypt'] : ['sign', 'verify']
    // The primes are the platform's to find; a SHA-2 key of the same size and exponent has the same numbers.
    const made = await platform().generateKey({ ...algorithm, hash: 'SHA-256' } as unknown as RsaHashedKeyGenParams, true, both)
    const half = async (type: 'public' | 'private', key: CryptoKey): Promise<KeyRecord> => {
      const { n, e, d, p, q, dp, dq, qi } = await platform().exportKey('jwk', key)
      const jwk = type === 'public' ? { kty: 'RSA', n, e } : { kty: 'RSA', n, e, d, p, q, dp, dq, qi }
      const fits = usages.filter((usage) => allowed(algorithm.name, type).includes(usage))
      return record(type, keyObject(type, 'jwk', jwk as JsonWebKey), algorithm, type === 'public' || extractable, fits)
    }
    return { publicKey: await half('public', made.publicKey), privateKey: await half('private', made.privateKey) }
  },
  importKey,
  exportKey (format, held) {
    const jwk = held.material as JsonWebKey
    if (format === 'jwk') return { key_ops: [...held.usages], ext: held.extractable, ...jwk }
    if (format !== (held.type === 'public' ? 'spki' : 'pkcs8')) throw cannotExport(held.algorithm.name, held.type, format)
    return new Uint8Array(keyObject(held.type, 'jwk', jwk).export({ format: 'der', type: format }) as Uint8Array)
  },
  sign (algorithm, held, data) {
    const hash = hashOf(held.algorithm)
    const key = rsaOf(held)
    const digest = hash.run(data)
    const block = algorithm.name === 'RSA-PSS' ? pssSign(hash.run, digest, saltLengthWithin(algorithm.saltLength as number, key.bits, digest.length), key) : pkcs1(hash.name, digest, key.length)
    const out = key.apply(block)
    if (out === undefined) throw failed()
    return out
  },
  verify (algorithm, held, signature, data) {
    const hash = hashOf(held.algorithm)
    const key = rsaOf(held)
    const digest = hash.run(data)
    const saltLength = algorithm.name === 'RSA-PSS' ? saltLengthWithin(algorithm.saltLength as number, key.bits, digest.length) : undefined
    const block = key.apply(signature)
    if (block === undefined) return false
    // A modulus too small for the digest holds no such signature.
    if (saltLength === undefined && key.length < (DIGEST_INFO[hash.name] as number[]).length + digest.length + 11) return false
    if (saltLength !== undefined) return pssVerify(hash.run, digest, saltLength, key, block)
    return equal(block, pkcs1(hash.name, digest, key.length))
  },
  encrypt: (algorithm, held, data) => oaep(false, algorithm, held, data),
  decrypt: (algorithm, held, data) => oaep(true, algorithm, held, data),
  async getPublicKey (held, usages) {
    const jwk = held.material as JsonWebKey
    checkUsages(usages, allowed(held.algorithm.name, 'public'), 'Unsupported key usage for a RSA key')
    return record('public', keyObject('public', 'jwk', { kty: 'RSA', n: jwk.n as string, e: jwk.e as string }), held.algorithm, true, usages)
  }
}
