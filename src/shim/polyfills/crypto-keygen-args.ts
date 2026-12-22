// What `crypto.generateKey` and `generateKeyPair` check before they generate anything, in Node's order and in Node's words:
// the type, the options of each key type, and the encodings asked for the public and the private key. Node does all of this
// in JavaScript before its job starts, so a bad call throws from the call even for the callback form; the answers of the
// job itself (a modulus too small, a public exponent OpenSSL refuses) are `jobProblem`, which the caller delivers the way
// the form it was called by does. A choice Node accepts and this build has no code for is refused by name.
//
// The wording of an argument error is a local copy of Node's own (internal/errors.js): arg-errors.ts has the type and
// range errors but not the inspected value of ERR_INVALID_ARG_VALUE.

import { Buffer } from 'buffer'
import { inspectedString } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { type Curve, CURVES } from './crypto-curves.js'
import type { PssParams } from './crypto-key-encoding.js'
import { type Curve448, type PqKind, isMlKem, isPqKind, isSlhDsa } from './crypto-pq-algorithms.js'
import { cipherSpec, UnknownCipherError } from './crypto-key-encryption.js'

type Options = Record<string, unknown>
type Failure = Error & { code: string }

// ---------------------------------------------------------------------------------------------------- Node's errors

/** Node's `inspect` for the values an invalid option can hold: primitives exactly, containers one level at a time. */
function inspected (value: unknown, depth = 0): string {
  if (typeof value === 'string') return inspectedString(value)
  if (typeof value === 'bigint') return `${value}n`
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  if (typeof value === 'symbol') return value.toString()
  if (typeof value === 'function') return value.name === '' ? '[Function (anonymous)]' : `[Function: ${value.name}]`
  if (typeof value !== 'object' || value === null) return String(value)
  if (depth > 2) return Array.isArray(value) ? '[Array]' : '[Object]'
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[ ${value.map((item) => inspected(item, depth + 1)).join(', ')} ]`
  const keys = Object.keys(value)
  const name = (value as { constructor?: { name?: string } }).constructor?.name
  const prefix = name === undefined ? '[Object: null prototype] ' : name === 'Object' ? '' : `${name} `
  return keys.length === 0 ? `${prefix}{}` : `${prefix}{ ${keys.map((key) => `${key}: ${inspected((value as Options)[key], depth + 1)}`).join(', ')} }`
}

/** `Received ...` of an ERR_INVALID_ARG_TYPE message. */
function received (value: unknown): string {
  if (value === undefined || value === null) return `Received ${String(value)}`
  if (typeof value === 'function') return `Received function ${value.name}`
  if (typeof value === 'object') {
    const name = (value as { constructor?: { name?: string } }).constructor?.name
    return name === undefined || name === '' ? 'Received [Object: null prototype] {}' : `Received an instance of ${name}`
  }
  const text = typeof value === 'string' && value.length > 28 ? `${value.slice(0, 25)}...` : value
  return `Received type ${typeof value} (${typeof text === 'string' ? inspected(text) : inspected(value)})`
}

const noun = (name: string): 'property' | 'argument' => name.includes('.') ? 'property' : 'argument'

/** ERR_INVALID_ARG_TYPE: `expected` is what follows "must be", such as `of type string`. */
function wrongType (name: string, expected: string, value: unknown): Failure {
  return codedError(TypeError, 'ERR_INVALID_ARG_TYPE', `The "${name}" ${noun(name)} must be ${expected}. ${received(value)}`)
}

/** ERR_INVALID_ARG_VALUE: the value as Node prints it, cut at 128 characters. */
function invalidValue (name: string, value: unknown, reason = 'is invalid'): Failure {
  let shown = inspected(value)
  if (shown.length > 128) shown = `${shown.slice(0, 128)}...`
  return codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The ${noun(name)} '${name}' ${reason}. Received ${shown}`)
}

function outOfRange (name: string, requirement: string, value: number): Failure {
  const text = Math.abs(value) > 2 ** 32 ? String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '_') : String(value)
  return codedError(RangeError, 'ERR_OUT_OF_RANGE', `The value of "${name}" is out of range. It must be ${requirement}. Received ${text}`)
}

const incompatible = (text: string): Failure => codedError(Error, 'ERR_CRYPTO_INCOMPATIBLE_KEY_OPTIONS', text)

/** An error OpenSSL raises, as Node words it: no code, only the message. */
const openssl = (message: string): Error => new Error(message)

const refuse = (api: string, what: string): Error =>
  refuseShim(api, 'unimplemented', `${api}: ${what}, which this build does not have. See README.md of src/shim/polyfills/ for the keys it generates.`)

// ---------------------------------------------------------------------------------------------------- Node's validators

export function validateFunction (value: unknown, name: string): asserts value is (...args: unknown[]) => unknown {
  if (typeof value !== 'function') throw wrongType(name, 'of type function', value)
}

export function validateString (value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string') throw wrongType(name, 'of type string', value)
}

export function validateObject (value: unknown, name: string): asserts value is Options {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw wrongType(name, 'of type object', value)
}

function validateInteger (value: unknown, name: string, min: number, max: number): asserts value is number {
  if (typeof value !== 'number') throw wrongType(name, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRange(name, 'an integer', value)
  if (value < min || value > max) throw outOfRange(name, `>= ${min} && <= ${max}`, value)
}

function validateUint32 (value: unknown, name: string): asserts value is number { validateInteger(value, name, 0, 4_294_967_295) }
function validateInt32 (value: unknown, name: string, min = -2_147_483_648): asserts value is number { validateInteger(value, name, min, 2_147_483_647) }

// ---------------------------------------------------------------------------------------------------- secret keys

/** What `generateKey` makes: the number of random bytes of the key. */
export function planSecretKey (type: unknown, options: unknown): number {
  validateString(type, 'type')
  validateObject(options, 'options')
  const { length } = options
  if (type === 'hmac') {
    validateInteger(length, 'options.length', 8, 2 ** 31 - 1)
    return length >> 3
  }
  if (type === 'aes') {
    if (length !== 128 && length !== 192 && length !== 256) throw invalidValue('options.length', length, 'must be one of: 128, 192, 256')
    return length >> 3
  }
  throw invalidValue('type', type, 'must be a supported key type')
}

// ---------------------------------------------------------------------------------------------------- encodings

export type KeyFormat = 'pem' | 'der' | 'jwk'
export type EncodingType = 'pkcs1' | 'pkcs8' | 'spki' | 'sec1'

/** One of `publicKeyEncoding` and `privateKeyEncoding`, checked: what `KeyObject#export` is asked for. */
export interface EncodingPlan { format: KeyFormat, type: EncodingType | undefined, cipher: string | undefined, passphrase: Uint8Array | undefined }

const isBinary = (value: unknown): value is ArrayBuffer | ArrayBufferView => ArrayBuffer.isView(value) || value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)

function parseFormat (format: unknown, name: string): KeyFormat {
  if (format === 'pem' || format === 'der' || format === 'jwk') return format
  throw invalidValue(name, format)
}

function parseType (type: unknown, required: boolean, keyType: string, isPublic: boolean | undefined, name: string): EncodingType | undefined {
  if (type === undefined && !required) return undefined
  if (type === 'pkcs1') {
    if (keyType !== 'rsa') throw incompatible('The selected key encoding pkcs1 can only be used for RSA keys.')
    return 'pkcs1'
  }
  if (type === 'spki' && isPublic !== false) return 'spki'
  if (type === 'pkcs8' && isPublic !== true) return 'pkcs8'
  if (type === 'sec1' && isPublic !== true) {
    if (keyType !== 'ec') throw incompatible('The selected key encoding sec1 can only be used for EC keys.')
    return 'sec1'
  }
  throw invalidValue(name, type)
}

/** The bytes of a passphrase: a string in `encoding` (utf8 by default), or a copy of a buffer. */
function passphraseBytes (value: string | ArrayBuffer | ArrayBufferView, encoding: unknown): Uint8Array {
  if (typeof value !== 'string') return (value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, (value as ArrayBufferView).byteOffset, (value as ArrayBufferView).byteLength)).slice()
  const name = typeof encoding === 'string' && encoding !== '' ? (encoding === 'buffer' ? 'utf8' : encoding) : 'utf8'
  if (!Buffer.isEncoding(name)) throw codedError(TypeError, 'ERR_UNKNOWN_ENCODING', `Unknown encoding: ${name}`)
  return new Uint8Array(Buffer.from(value, name))
}

/** Node's `parseKeyEncoding` for an output encoding: `isPublic` is `true` for the public key's, `false` for the private key's. */
function parseEncoding (encoding: unknown, keyType: string, isPublic: boolean | undefined, which: 'publicKeyEncoding' | 'privateKeyEncoding'): EncodingPlan {
  validateObject(encoding, 'options')
  const format = parseFormat(encoding.format, `options.${which}.format`)
  const type = parseType(encoding.type, format !== 'jwk', keyType, isPublic, `options.${which}.type`)
  let cipher: string | undefined
  let passphrase: Uint8Array | undefined
  if (isPublic !== true) {
    const { passphrase: given, encoding: passphraseEncoding } = encoding
    if (encoding.cipher != null) {
      if (typeof encoding.cipher !== 'string') throw invalidValue(`options.${which}.cipher`, encoding.cipher)
      if (format === 'der' && (type === 'pkcs1' || type === 'sec1')) throw incompatible(`The selected key encoding ${type} does not support encryption.`)
      cipher = encoding.cipher
      if (typeof given !== 'string' && !isBinary(given)) throw invalidValue(`options.${which}.passphrase`, given)
    } else if (given !== undefined) {
      throw invalidValue(`options.${which}.cipher`, encoding.cipher)
    }
    if (given !== undefined) passphrase = passphraseBytes(given as string | ArrayBuffer | ArrayBufferView, passphraseEncoding)
  }
  return { format, type, cipher, passphrase }
}

// ---------------------------------------------------------------------------------------------------- digests of RSA-PSS

/** The digests an RSA-PSS key can carry, by the name a key reports, with their output size. */
const PSS_DIGESTS: Readonly<Record<string, { size: number, names: readonly string[] }>> = {
  sha1: { size: 20, names: ['sha-1', 'sha1', 'ssl3-sha1', 'rsa-sha1', 'rsa-sha1-2', 'sha1withrsaencryption', '1.3.14.3.2.26'] },
  sha224: { size: 28, names: ['sha-224', 'sha2-224', 'sha224', 'rsa-sha224', 'sha224withrsaencryption', '2.16.840.1.101.3.4.2.4'] },
  sha256: { size: 32, names: ['sha-256', 'sha2-256', 'sha256', 'rsa-sha256', 'sha256withrsaencryption', '2.16.840.1.101.3.4.2.1'] },
  sha384: { size: 48, names: ['sha-384', 'sha2-384', 'sha384', 'rsa-sha384', 'sha384withrsaencryption', '2.16.840.1.101.3.4.2.2'] },
  sha512: { size: 64, names: ['sha-512', 'sha2-512', 'sha512', 'rsa-sha512', 'sha512withrsaencryption', '2.16.840.1.101.3.4.2.3'] },
  'sha512-224': { size: 28, names: ['sha-512/224', 'sha2-512/224', 'sha512-224', 'rsa-sha512/224', 'sha512-224withrsaencryption', '2.16.840.1.101.3.4.2.5'] },
  'sha512-256': { size: 32, names: ['sha-512/256', 'sha2-512/256', 'sha512-256', 'rsa-sha512/256', 'sha512-256withrsaencryption', '2.16.840.1.101.3.4.2.6'] }
}

/** Digests OpenSSL has under these names that an RSA-PSS key does not carry as parameters (Node writes no key with them). */
const OTHER_DIGESTS = new Set([
  'md5', 'md5-sha1', 'md5withrsaencryption', 'rsa-md5', 'ssl3-md5', '1.2.840.113549.2.5',
  'ripemd', 'ripemd-160', 'ripemd160', 'ripemd160withrsa', 'rmd160', 'rsa-ripemd160',
  'sha3-224', 'sha3-256', 'sha3-384', 'sha3-512', 'rsa-sha3-224', 'rsa-sha3-256', 'rsa-sha3-384', 'rsa-sha3-512',
  'id-rsassa-pkcs1-v1_5-with-sha3-224', 'id-rsassa-pkcs1-v1_5-with-sha3-256', 'id-rsassa-pkcs1-v1_5-with-sha3-384', 'id-rsassa-pkcs1-v1_5-with-sha3-512',
  '2.16.840.1.101.3.4.2.7', '2.16.840.1.101.3.4.2.8', '2.16.840.1.101.3.4.2.9', '2.16.840.1.101.3.4.2.10',
  'shake128', 'shake-128', 'shake256', 'shake-256', 'blake2b512', 'blake2b-512', 'blake2s256', 'blake2s-256', 'sm3', 'rsa-sm3', 'sm3withrsaencryption'
])

/** The name a key reports for the digest `name` stands for (any spelling OpenSSL takes), or Node's error for one it does not know. */
function pssDigest (name: string, what: 'digest' | 'MGF1 digest'): string {
  const lower = name.toLowerCase()
  for (const [canonical, { names }] of Object.entries(PSS_DIGESTS)) if (names.includes(lower)) return canonical
  if (OTHER_DIGESTS.has(lower)) throw refuse('crypto.generateKeyPair', `an RSA-PSS key with the digest ${name}, which Node writes into no key (only SHA-1 and the SHA-2 digests)`)
  throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid ${what}: ${name}`)
}

// ---------------------------------------------------------------------------------------------------- EC curves

/** Every curve name OpenSSL takes: its own short names, and the NIST names of the same curves. */
const OPENSSL_CURVES = new Set(`Oakley-EC2N-3 Oakley-EC2N-4 SM2 brainpoolP160r1 brainpoolP160t1 brainpoolP192r1 brainpoolP192t1 brainpoolP224r1
brainpoolP224t1 brainpoolP256r1 brainpoolP256t1 brainpoolP320r1 brainpoolP320t1 brainpoolP384r1 brainpoolP384t1 brainpoolP512r1 brainpoolP512t1
c2pnb163v1 c2pnb163v2 c2pnb163v3 c2pnb176v1 c2pnb208w1 c2pnb272w1 c2pnb304w1 c2pnb368w1 c2tnb191v1 c2tnb191v2 c2tnb191v3 c2tnb239v1 c2tnb239v2
c2tnb239v3 c2tnb359v1 c2tnb431r1 prime192v1 prime192v2 prime192v3 prime239v1 prime239v2 prime239v3 prime256v1 secp112r1 secp112r2 secp128r1
secp128r2 secp160k1 secp160r1 secp160r2 secp192k1 secp224k1 secp224r1 secp256k1 secp384r1 secp521r1 sect113r1 sect113r2 sect131r1 sect131r2
sect163k1 sect163r1 sect163r2 sect193r1 sect193r2 sect233k1 sect233r1 sect239k1 sect283k1 sect283r1 sect409k1 sect409r1 sect571k1 sect571r1
wap-wsg-idm-ecid-wtls1 wap-wsg-idm-ecid-wtls10 wap-wsg-idm-ecid-wtls11 wap-wsg-idm-ecid-wtls12 wap-wsg-idm-ecid-wtls3 wap-wsg-idm-ecid-wtls4
wap-wsg-idm-ecid-wtls5 wap-wsg-idm-ecid-wtls6 wap-wsg-idm-ecid-wtls7 wap-wsg-idm-ecid-wtls8 wap-wsg-idm-ecid-wtls9
P-192 P-224 P-256 P-384 P-521 K-163 K-233 K-283 K-409 K-571 B-163 B-233 B-283 B-409 B-571`.split(/\s+/))

/** The curve a `namedCurve` stands for: one this build holds, or a refusal by name, or Node's error for a name no curve has. */
function curveNamed (name: string): Curve {
  const curve = CURVES.find((candidate) => candidate.name === name || (candidate.jwk === name && name.startsWith('P-')))
  if (curve !== undefined) return curve
  if (OPENSSL_CURVES.has(name)) throw refuse('crypto.generateKeyPair', `an EC key on the curve ${name} (this build has P-256, P-384, P-521 and secp256k1)`)
  throw codedError(TypeError, 'ERR_CRYPTO_INVALID_CURVE', 'Invalid EC curve name')
}

// ---------------------------------------------------------------------------------------------------- key pairs

export type PairSpec =
  | { kind: 'rsa' | 'rsa-pss', modulusLength: number, publicExponent: number, pss: PssParams | undefined }
  | { kind: 'ec', curve: Curve }
  | { kind: 'ed25519' | 'x25519' | Curve448 | PqKind }

/** What a `generateKeyPair` call asks for, checked. */
export interface PairPlan { spec: PairSpec, publicEncoding: EncodingPlan | undefined, privateEncoding: EncodingPlan | undefined }

/** Key types of OpenSSL 3.5 that Node generates and this build has no arithmetic for. */
const OTHER_PAIR_TYPES = /^(dsa|dh)$/

/** The deprecation Node prints for the old names of the RSA-PSS digest options. */
function deprecated (option: 'hash' | 'mgf1Hash'): void {
  const process = (globalThis as { process?: { emitWarning?: (warning: string, type: string, code: string) => void } }).process
  process?.emitWarning?.(`"options.${option}" is deprecated, use "options.${option === 'hash' ? 'hashAlgorithm' : 'mgf1HashAlgorithm'}" instead.`, 'DeprecationWarning', 'DEP0154')
}

/** The RSA-PSS parameters `options` asks for: none at all unless a digest, a mask digest or a salt length is given. */
function pssParameters (options: Options): PssParams | undefined {
  const { hash, mgf1Hash, hashAlgorithm, mgf1HashAlgorithm, saltLength } = options
  if (saltLength !== undefined) validateInt32(saltLength, 'options.saltLength', 0)
  if (hashAlgorithm !== undefined) validateString(hashAlgorithm, 'options.hashAlgorithm')
  if (mgf1HashAlgorithm !== undefined) validateString(mgf1HashAlgorithm, 'options.mgf1HashAlgorithm')
  if (hash !== undefined) {
    deprecated('hash')
    validateString(hash, 'options.hash')
    if (hashAlgorithm !== undefined && hashAlgorithm !== '' && hash !== hashAlgorithm) throw invalidValue('options.hash', hash)
  }
  if (mgf1Hash !== undefined) {
    deprecated('mgf1Hash')
    validateString(mgf1Hash, 'options.mgf1Hash')
    if (mgf1HashAlgorithm !== undefined && mgf1HashAlgorithm !== '' && mgf1Hash !== mgf1HashAlgorithm) throw invalidValue('options.mgf1Hash', mgf1Hash)
  }
  const digestName = (hashAlgorithm as string | undefined) || (hash as string | undefined)
  const maskName = (mgf1HashAlgorithm as string | undefined) || (mgf1Hash as string | undefined)
  const digest = digestName === undefined || digestName === '' ? undefined : pssDigest(digestName, 'digest')
  const mask = maskName === undefined || maskName === '' ? undefined : pssDigest(maskName, 'MGF1 digest')
  if (digest === undefined && mask === undefined && saltLength === undefined) return undefined
  const hashName = digest ?? 'sha1'
  return { hash: hashName, mgf1Hash: mask ?? hashName, saltLength: saltLength ?? PSS_DIGESTS[hashName]!.size }
}

/** Node's `createJob`, up to the point it hands the job its configuration. */
export function planKeyPair (type: unknown, options: unknown): PairPlan {
  validateString(type, 'type')
  if (options === null) throw new TypeError("Cannot destructure property 'publicKeyEncoding' of 'options' as it is null.")
  const { publicKeyEncoding, privateKeyEncoding } = (options ?? {}) as Options
  const publicEncoding = publicKeyEncoding == null ? undefined : typeof publicKeyEncoding === 'object' ? parseEncoding(publicKeyEncoding, type, type === '' ? undefined : true, 'publicKeyEncoding') : (() => { throw invalidValue('options.publicKeyEncoding', publicKeyEncoding) })()
  const privateEncoding = privateKeyEncoding == null ? undefined : typeof privateKeyEncoding === 'object' ? parseEncoding(privateKeyEncoding, type, false, 'privateKeyEncoding') : (() => { throw invalidValue('options.privateKeyEncoding', privateKeyEncoding) })()
  if (options !== undefined) validateObject(options, 'options')
  const spec = pairSpec(type, options as Options | undefined)
  if (privateEncoding?.cipher !== undefined) {
    try { cipherSpec(privateEncoding.cipher) } catch (error) {
      if (error instanceof UnknownCipherError) throw codedError(Error, 'ERR_CRYPTO_UNKNOWN_CIPHER', 'Unknown cipher')
    }
  }
  return { spec, publicEncoding, privateEncoding }
}

function pairSpec (type: string, options: Options | undefined): PairSpec {
  switch (type) {
    case 'rsa':
    case 'rsa-pss': {
      validateObject(options, 'options')
      const { modulusLength } = options
      validateUint32(modulusLength, 'options.modulusLength')
      let { publicExponent } = options
      if (publicExponent == null) publicExponent = 0x10001
      else validateUint32(publicExponent, 'options.publicExponent')
      return { kind: type, modulusLength, publicExponent: publicExponent as number, pss: type === 'rsa' ? undefined : pssParameters(options) }
    }
    case 'ec': {
      validateObject(options, 'options')
      const { namedCurve } = options
      validateString(namedCurve, 'options.namedCurve')
      const { paramEncoding } = options
      if (paramEncoding != null && paramEncoding !== 'named' && paramEncoding !== 'explicit') throw invalidValue('options.paramEncoding', paramEncoding)
      const curve = curveNamed(namedCurve)
      if (paramEncoding === 'explicit') throw refuse('crypto.generateKeyPair', 'an EC key with explicit curve parameters')
      return { kind: 'ec', curve }
    }
    case 'ed25519':
    case 'x25519':
    case 'ed448':
    case 'x448':
      return { kind: type }
    default:
      if (isPqKind(type)) return { kind: type }
      if (OTHER_PAIR_TYPES.test(type)) throw refuse('crypto.generateKeyPair', `a key of type ${type}`)
      throw invalidValue('type', type, 'must be a supported key type')
  }
}

/** The key sizes this build generates: Node's floor, and a ceiling past which JavaScript would not finish in a reasonable time. */
export const MIN_MODULUS_BITS = 512
export const MAX_MODULUS_BITS = 16_384

/**
 * What Node's job reports once it starts, before it finds a prime: a modulus too small, a public exponent OpenSSL
 * refuses, and an encoding the key type has no form for. `undefined` when the job can go on.
 */
export function jobProblem (plan: PairPlan): Error | undefined {
  const { spec } = plan
  if (spec.kind === 'rsa' || spec.kind === 'rsa-pss') {
    if (spec.modulusLength < MIN_MODULUS_BITS) return openssl('error:1C8000AB:Provider routines::key size too small')
    if (spec.publicExponent === 0) return new Error('Key generation job failed')
    if (spec.publicExponent < 3 || spec.publicExponent % 2 === 0) return openssl('error:020000B2:rsa routines::pub exponent out of range')
    if (spec.modulusLength > MAX_MODULUS_BITS) return refuse('crypto.generateKeyPair', `an RSA key of ${spec.modulusLength} bits (this build takes up to ${MAX_MODULUS_BITS})`)
    if (spec.kind === 'rsa-pss' && (plan.publicEncoding?.format === 'jwk' || plan.privateEncoding?.format === 'jwk')) {
      return codedError(Error, 'ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE', 'Unsupported JWK Key Type.')
    }
  }
  const noJwk = isMlKem(spec.kind) || isSlhDsa(spec.kind)
  if (noJwk && (plan.publicEncoding?.format === 'jwk' || plan.privateEncoding?.format === 'jwk')) {
    return codedError(Error, 'ERR_CRYPTO_JWK_UNSUPPORTED_KEY_TYPE', 'Unsupported JWK Key Type.')
  }
  return undefined
}
