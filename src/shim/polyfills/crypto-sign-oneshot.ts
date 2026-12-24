// `crypto.sign(algorithm, data, key[, callback])` and `crypto.verify(algorithm, data, key, signature[, callback])`: the
// one-shot signatures, as Node's `lib/internal/crypto/sig.js` takes their arguments and its thread-pool jobs run them.
// This file validates the arguments in Node's order and with Node's errors, reads the key (a `KeyObject`, a PEM or a
// DER, or a JWK, alone or in an object with the signature options), and hands the rest to the primitive of the key's
// type: RSA and RSA-PSS (crypto-rsa-signature.ts), ECDSA (crypto-ecdsa.ts), Ed25519 (crypto-eddsa.ts), and Ed448, ML-DSA
// and SLH-DSA (crypto-pq-algorithms.ts). A failure
// OpenSSL reports comes out as Node's error, thrown at the call or handed to the callback (crypto-sign-failure.ts).

import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { type DsaEncoding, signEcdsa, verifyEcdsa } from './crypto-ecdsa.js'
import { signEd25519, verifyEd25519 } from './crypto-eddsa.js'
import { bytesOf as textOrBytes } from './crypto-bytes.js'
import type { AsymmetricKey, OkpKey, RsaKey as RsaSigningKey } from './crypto-key-encoding.js'
import { isMlDsa, isMlKem, isSlhDsa, signEd448, signPq, verifyEd448, verifyPq } from './crypto-pq-algorithms.js'
import type { PqKey } from './crypto-pq-encoding.js'
import {
  KeyObject, asymmetricKeyOf, bytesOf, createPrivateKey, createPublicKey, invalidValue, isBinary, isCryptoKey, isKeyObject, wrongKeyObjectType, wrongType
} from './crypto-key-object.js'
import { type RsaOptions, signRsa, verifyRsa } from './crypto-rsa-signature.js'
import { type Digest, defaultDigest, resolveDigest } from './crypto-sign-digest.js'
import { type Description, OPENSSL, openssl, operationFailed, runJob } from './crypto-sign-failure.js'

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'
const DATA_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'
const VIEW_TYPES = 'an instance of Buffer, TypedArray, or DataView'
/** OpenSSL's number for X9.31 padding. */
const X931 = 5

// ---------------------------------------------------------------------------------------------------- arguments

/** Node's `getArrayBufferOrView` for a string, a buffer or a view: the bytes, copied so that a callback's job does not see them change. */
function bytesArgument (value: unknown, name: string): Uint8Array {
  if (typeof value === 'string') return new Uint8Array(Buffer.from(value))
  if (!isBinary(value)) throw wrongType(name, DATA_TYPES, value)
  return bytesOf(value).slice()
}

/** A signature option that is an integer, as `padding` and `saltLength` are: read from the key argument whatever it is, as Node reads it. */
function intOption (name: string, source: unknown): number | undefined {
  const value = (source as Record<string, unknown>)[name]
  if (value === undefined) return undefined
  if (typeof value === 'number' && value === (value >> 0)) return value
  throw invalidValue(`options.${name}`, value)
}

function dsaEncodingOption (source: unknown): DsaEncoding {
  if (typeof source !== 'object') return 'der'
  const { dsaEncoding = 'der' } = source as { dsaEncoding?: unknown }
  if (dsaEncoding === 'der' || dsaEncoding === 'ieee-p1363') return dsaEncoding
  throw invalidValue('options.dsaEncoding', dsaEncoding)
}

/** The `context` of the key argument: bytes, or nothing. */
function contextOption (source: unknown): Uint8Array | undefined {
  const context = (source as { context?: unknown } | null | undefined)?.context
  if (context === undefined) return undefined
  if (!ArrayBuffer.isView(context)) throw wrongType('options.context', VIEW_TYPES, context)
  return bytesOf(context).slice()
}

interface Options extends RsaOptions { dsaEncoding: DsaEncoding, context: Uint8Array | undefined }

/** The four options in the order Node reads them, so the first that is wrong is the one reported. */
function readOptions (source: unknown): Options {
  const padding = intOption('padding', source)
  const saltLength = intOption('saltLength', source)
  const dsaEncoding = dsaEncodingOption(source)
  return { padding, saltLength, dsaEncoding, context: contextOption(source) }
}

const keyRequired = (): Error => codedError(Error, 'ERR_CRYPTO_SIGN_KEY_REQUIRED', 'No key provided to sign')

// ---------------------------------------------------------------------------------------------------- the key

/** The material of a `KeyObject` used as the key of a call: private for `sign`, public or private for `verify`. */
export function materialOf (key: KeyObject, need: 'private' | 'public'): AsymmetricKey {
  if (key.type === 'secret') throw wrongKeyObjectType('secret', need === 'private' ? 'private' : 'private or public')
  if (need === 'private' && key.type !== 'private') throw wrongKeyObjectType(key.type, 'private')
  return asymmetricKeyOf(key).key
}

/**
 * The key a call's key argument holds, taken as Node's `prepareAsymmetricKey` takes it: a `KeyObject`, a PEM in a
 * string or a buffer, or an object with the key in `key` (a `KeyObject`, a PEM or DER in a string or a buffer, or a
 * JWK with `format: 'jwk'`) and the options for reading it. What is read from bytes goes through `createPrivateKey` or
 * `createPublicKey`, which fail as Node does.
 */
export function readKey (key: unknown, need: 'private' | 'public', api: string): AsymmetricKey {
  const make = need === 'private' ? createPrivateKey : createPublicKey
  const material = (made: KeyObject): AsymmetricKey => materialOf(made, need)
  if (isKeyObject(key)) return material(key)
  if (isCryptoKey(key)) return material(KeyObject.from(key))
  if (typeof key === 'string' || isBinary(key)) return material(make(key))
  if (typeof key !== 'object' || key === null) throw wrongType('key', KEY_TYPES, key)
  const { key: data, format } = key as { key?: unknown, format?: unknown }
  if (isKeyObject(data)) return material(data)
  if (isCryptoKey(data)) return material(KeyObject.from(data))
  if (format !== 'jwk' && typeof data !== 'string' && !isBinary(data)) throw wrongType('key.key', KEY_TYPES, data)
  return material(make(key))
}

// ---------------------------------------------------------------------------------------------------- the jobs

/** What the page has no arithmetic for, refused at the call, with a callback or without: X9.31 padding, which only a plain RSA key takes. */
function refuseUnbuilt (key: AsymmetricKey, options: Options, api: string): void {
  if (key.kind === 'rsa' && options.padding === X931) {
    throw refuseShim(api, 'unimplemented', `${api}: RSA_X931_PADDING is a padding this build does not have; it signs with PKCS#1 v1.5 and PSS.`)
  }
}

/** The signatures that hash for themselves and take a context string: a digest named for one is invalid. */
const takesContext = (kind: string): boolean => kind === 'ed448' || isMlDsa(kind) || isSlhDsa(kind)

/** What OpenSSL fails a signature with a SHAKE digest with, which no key type takes. */
function xofFailure (algorithm: unknown, key: AsymmetricKey): Description | undefined {
  if (typeof algorithm !== 'string' || !/^(rsa-)?shake(128|256)$/i.test(algorithm)) return undefined
  if (key.kind === 'x25519' || key.kind === 'x448' || isMlKem(key.kind)) return OPENSSL.unsupportedKeyType
  return key.kind === 'rsa' || key.kind === 'rsa-pss' ? OPENSSL.digestNotAllowed : OPENSSL.invalidDigest
}

const fail = (description: Description): never => { throw openssl(description) }

/** What a job does with a key of each type, once the key is read: the failures here are OpenSSL's, not the arguments'. */
function checkInit (key: AsymmetricKey, digest: Digest | undefined, context: Uint8Array | undefined): void {
  if (key.kind === 'x25519' || key.kind === 'x448' || isMlKem(key.kind)) {
    if (context !== undefined && context.length > 0) throw operationFailed('Context parameter is unsupported')
    throw openssl(OPENSSL.unsupportedKeyType)
  }
  if (takesContext(key.kind)) {
    if (digest !== undefined) throw openssl(OPENSSL.invalidDigest)
    if (context !== undefined && context.length > 255) throw codedError(RangeError, 'ERR_OUT_OF_RANGE', 'context string must be at most 255 bytes')
    return
  }
  if (key.kind === 'ed25519' && digest !== undefined) throw openssl(OPENSSL.invalidDigest)
  if (context !== undefined && context.length > 0) throw operationFailed('Context parameter is unsupported')
}

function signJob (key: AsymmetricKey, digest: Digest | undefined, data: Uint8Array, options: Options): Uint8Array {
  checkInit(key, digest, options.context)
  if (key.kind === 'rsa' || key.kind === 'rsa-pss') return signRsa(key, digest, data, options)
  if (key.kind === 'ec') return signEcdsa(key, (digest ?? defaultDigest()).hash(data), options.dsaEncoding)
  if (key.kind === 'ed448') return signEd448(key.seed!, data, options.context)
  if (isMlDsa(key.kind) || isSlhDsa(key.kind)) return signPq(key.kind, (key as PqKey).expanded!, data, options.context)
  const { seed, publicKey } = key as OkpKey
  return signEd25519(seed!, publicKey, data)
}

function verifyJob (key: AsymmetricKey, digest: Digest | undefined, data: Uint8Array, signature: Uint8Array, options: Options): boolean {
  checkInit(key, digest, options.context)
  if (key.kind === 'rsa' || key.kind === 'rsa-pss') return verifyRsa(key, digest, data, signature, options)
  if (key.kind === 'ec') return verifyEcdsa(key, (digest ?? defaultDigest()).hash(data), signature, options.dsaEncoding)
  const { publicKey } = key as OkpKey
  if (key.kind === 'ed448') return verifyEd448(publicKey, data, signature, options.context)
  if (isMlDsa(key.kind) || isSlhDsa(key.kind)) return verifyPq(key.kind, publicKey, data, signature, options.context)
  return verifyEd25519(publicKey, data, signature)
}

// ---------------------------------------------------------------------------------------------------- the streams

/** Takes the digest of what a `Sign` or a `Verify` was fed, which spends the object. */
type Spend = () => Uint8Array

/**
 * `Sign#sign` up to the digest: the key and the options are read, and refused, before the object is spent. The result
 * signs the digest of `digest` that `spend` gives.
 */
export function preparedSignature (key: unknown, api: string, refuseKey: () => void): (digest: Digest, spend: Spend) => Buffer {
  if (!key) throw keyRequired()
  const options = readOptions(key)
  const material = readKey(key, 'private', api)
  refuseKey()
  refuseUnbuilt(material, options, api)
  return (digest, spend) => {
    return runJob(() => {
      checkInit(material, digest, options.context)
      const hash = spend()
      return material.kind === 'ec' ? signEcdsa(material, hash, options.dsaEncoding) : signRsa(material as RsaSigningKey, digest, hash, options, true)
    }, (signature) => Buffer.from(signature), undefined)!
  }
}

/** `Verify#verify` up to the digest, as `preparedSignature` is `Sign#sign`: Node reads the signature after the options. */
export function preparedVerification (
  key: unknown, signature: unknown, encoding: unknown, api: string, refuseKey: () => void
): (digest: Digest, spend: Spend) => boolean {
  // A key that is no string, buffer or object fails on its type before any option is read from it.
  if (typeof key !== 'string' && (typeof key !== 'object' || key === null)) readKey(key, 'public', api)
  const options = readOptions(key)
  const proof = textOrBytes(signature, 'signature', encoding).slice()
  const material = readKey(key, 'public', api)
  refuseKey()
  refuseUnbuilt(material, options, api)
  return (digest, spend) => {
    return runJob(() => {
      checkInit(material, digest, options.context)
      const hash = spend()
      if (material.kind === 'ec') return verifyEcdsa(material, hash, proof, options.dsaEncoding)
      return verifyRsa(material as RsaSigningKey, digest, hash, proof, options, true)
    }, (valid) => valid, undefined)!
  }
}

// ---------------------------------------------------------------------------------------------------- the members

function checkAlgorithm (algorithm: unknown, callback: unknown): void {
  if (algorithm !== null && algorithm !== undefined && typeof algorithm !== 'string') throw wrongType('algorithm', 'of type string', algorithm)
  if (callback !== undefined && typeof callback !== 'function') throw wrongType('callback', 'of type function', callback)
}

export function sign (algorithm: unknown, data: unknown, key: unknown, callback?: unknown): Buffer | undefined {
  checkAlgorithm(algorithm, callback)
  const bytes = bytesArgument(data, 'data')
  if (!key) throw keyRequired()
  const options = readOptions(key)
  const material = readKey(key, 'private', 'crypto.sign')
  const xof = xofFailure(algorithm, material)
  const digest = xof === undefined ? resolveDigest(algorithm as string | null | undefined, 'crypto.sign') : undefined
  refuseUnbuilt(material, options, 'crypto.sign')
  return runJob(() => xof !== undefined ? fail(xof) : signJob(material, digest, bytes, options), (signature) => Buffer.from(signature), callback)
}

export function verify (algorithm: unknown, data: unknown, key: unknown, signature: unknown, callback?: unknown): boolean | undefined {
  checkAlgorithm(algorithm, callback)
  const bytes = bytesArgument(data, 'data')
  if (typeof data !== 'string' && !ArrayBuffer.isView(data)) throw wrongType('data', VIEW_TYPES, data)
  const options = readOptions(key)
  if (!ArrayBuffer.isView(signature)) throw wrongType('signature', VIEW_TYPES, signature)
  const material = readKey(key, 'public', 'crypto.verify')
  const xof = xofFailure(algorithm, material)
  const digest = xof === undefined ? resolveDigest(algorithm as string | null | undefined, 'crypto.verify') : undefined
  refuseUnbuilt(material, options, 'crypto.verify')
  const proof = bytesOf(signature).slice()
  return runJob(() => xof !== undefined ? fail(xof) : verifyJob(material, digest, bytes, proof, options), (valid) => valid, callback)
}
