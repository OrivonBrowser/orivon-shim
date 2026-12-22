// `crypto.createHash`, `createHmac`, `Hash`, `Hmac` and `getHashes`, from Node 24.11.1's lib/internal/crypto/hash.js and
// its lazy_transform.js (MIT), with a running digest of `@noble/hashes` where Node has an OpenSSL handle. A hash is a
// `Transform` stream that builds its stream state only when a stream member is first touched, so `update().digest()`
// pays nothing for being one. Digests are computed in JavaScript.

import { Buffer } from 'buffer'
import { Transform, type TransformOptions } from 'stream'
import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { isAnyArrayBuffer } from './brand-checks.js'
import { bytesOf, encodeKnown, isEncodingName, unknownEncoding } from './crypto-bytes.js'
import { RunningDigest } from './crypto-digest.js'
import { validateString, validateUint32 } from './crypto-kdf-args.js'
import { digestNamed, type Digest } from './crypto-kdf-digests.js'
import { isCryptoKey, isKeyObject, secretKeyBytes } from './crypto-key-object.js'
import { deprecate } from './util-deprecate.js'

interface State { readonly digest: RunningDigest, readonly found: Digest, finalized: boolean }
const STATE = Symbol('kState')

interface Instance {
  _options?: unknown
  _writableState: { decodeStrings: boolean }
  push: (chunk: unknown) => boolean
  [STATE]: State
}

type Constructor = new (...args: unknown[]) => unknown
type Method = (this: Instance, ...args: never[]) => unknown

// --- the lazy stream ----------------------------------------------------------------------------------------------

function LazyTransform (this: Instance, options: unknown): void {
  this._options = options
}
Object.setPrototypeOf(LazyTransform.prototype, Transform.prototype)
Object.setPrototypeOf(LazyTransform, Transform)

for (const name of ['_readableState', '_writableState'] as const) {
  // orivon:locked-global -- the prototype of a class this module defines, never a page global
  Object.defineProperty(LazyTransform.prototype, name, {
    get (this: Instance & Record<string, unknown>) {
      ;(Transform as unknown as (this: unknown, options: unknown) => void).call(this, this._options)
      this._writableState.decodeStrings = false
      return this[name]
    },
    set (this: object, value: unknown) {
      // orivon:locked-global -- a stream this module builds, never a page global
      Object.defineProperty(this, name, { value, enumerable: true, configurable: true, writable: true })
    },
    configurable: true,
    enumerable: true
  })
}

/** Gives `made` the stream prototype under `name`, with `methods` on it, and its state to the instance it is called on. */
function streamClass (made: object, name: string, methods: Record<string, Method>): void {
  const { prototype } = made as { prototype: Record<string, unknown> }
  Object.setPrototypeOf(prototype, LazyTransform.prototype)
  Object.setPrototypeOf(made, LazyTransform)
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  Object.assign(prototype, methods)
}

function start (instance: Instance, state: State, options: unknown): void {
  // orivon:locked-global -- a stream this module builds, never a page global
  Object.defineProperty(instance, STATE, { value: state, configurable: true })
  ;(LazyTransform as unknown as (this: Instance, options: unknown) => void).call(instance, options)
}

// --- data ---------------------------------------------------------------------------------------------------------

function finalizedError (): Error {
  return codedError(Error, 'ERR_CRYPTO_HASH_FINALIZED', 'Digest already called')
}

/** What Node's handle reads of a string: its bytes in a named encoding, and in UTF-8 for any other value of `encoding`. */
function dataBytes (data: string | ArrayBufferView, encoding: unknown): Uint8Array {
  return bytesOf(data, 'data', isEncodingName(encoding) ? encoding : undefined)
}

function update (this: Instance, data: unknown, encoding?: unknown): Instance {
  const state = this[STATE]
  if (state.finalized) throw finalizedError()
  if (typeof data === 'string') {
    if (data.length % 2 !== 0 && typeof encoding === 'string' && encoding.toLowerCase() === 'hex') {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid for data of length ${String(data.length)}. Received '${encoding}'`)
    }
  } else if (!ArrayBuffer.isView(data)) {
    throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  }
  state.digest.update(dataBytes(data as string | ArrayBufferView, encoding))
  return this
}

/** The digest in the encoding Node reads out of `given`: bytes for none and for a name it does not know. */
function finish (digest: RunningDigest, given: unknown): Buffer | string {
  const name = given ? `${given as string}` : 'buffer'
  return encodeKnown(digest.digest(), isEncodingName(name) ? name : 'buffer')
}

function transform (this: Instance, chunk: string | ArrayBufferView, encoding: string, callback: () => void): void {
  this[STATE].digest.update(dataBytes(chunk, encoding))
  callback()
}

function flush (this: Instance, callback: () => void): void {
  this.push(Buffer.from(this[STATE].digest.digest()))
  callback()
}

// --- Hash ---------------------------------------------------------------------------------------------------------

/** The length `options` asks an extendable-output digest for. */
function outputLengthOf (options: unknown): number | undefined {
  if (typeof options !== 'object' || options === null) return undefined
  const length = (options as { outputLength?: unknown }).outputLength
  if (length !== undefined) validateUint32(length, 'options.outputLength')
  return length
}

/** `algorithm` is the name, or the `Hash` a `copy` is made of. */
function HashClass (this: Instance, algorithm: unknown, options?: unknown): unknown {
  if (!new.target) return new (HashClass as unknown as Constructor)(algorithm, options)
  const source = typeof algorithm === 'object' && algorithm !== null ? (algorithm as Partial<Instance>)[STATE] : undefined
  if (source === undefined) validateString(algorithm, 'algorithm')
  const length = outputLengthOf(options)
  if (source !== undefined) {
    start(this, { digest: source.digest.copy(source.found, length), found: source.found, finalized: false }, options)
    return undefined
  }
  const found = digestNamed(algorithm as string)
  if (found === undefined) throw new Error('Digest method not supported')
  start(this, { digest: RunningDigest.hash(found, length), found, finalized: false }, options)
  return undefined
}

streamClass(HashClass, 'Hash', {
  copy (this: Instance, options?: unknown): unknown {
    if (this[STATE].finalized) throw finalizedError()
    return new (HashClass as unknown as Constructor)(this, options)
  },
  _transform: transform,
  _flush: flush,
  update,
  digest (this: Instance, outputEncoding?: unknown): Buffer | string {
    const state = this[STATE]
    if (state.finalized) throw finalizedError()
    const result = finish(state.digest, outputEncoding)
    state.finalized = true
    return result
  }
})

// --- Hmac ---------------------------------------------------------------------------------------------------------

const KEY_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, DataView, KeyObject, or CryptoKey'

/** Node's `prepareSecretKey`, with the `encoding` option a string key is read in. */
function keyBytes (key: unknown, options: unknown): Uint8Array {
  const encoding = (options as { encoding?: unknown } | undefined | null)?.encoding ?? undefined
  if (encoding !== undefined) validateString(encoding, 'options.encoding')
  if (isKeyObject(key)) {
    if (key.type !== 'secret') throw codedError(TypeError, 'ERR_CRYPTO_INVALID_KEY_OBJECT_TYPE', `Invalid key object type ${key.type}, expected secret.`)
    return secretKeyBytes(key)
  }
  if (isCryptoKey(key)) {
    throw refuseShim('crypto.createHmac', 'unimplemented', 'crypto.createHmac cannot read a CryptoKey, whose key material the platform gives only asynchronously through crypto.subtle.exportKey.')
  }
  if (typeof key === 'string') {
    if (encoding !== undefined && encoding !== '' && encoding !== 'buffer' && !isEncodingName(encoding)) throw unknownEncoding(encoding)
    return bytesOf(key, 'key', encoding)
  }
  if (!isAnyArrayBuffer(key) && !ArrayBuffer.isView(key)) throw invalidArgType('key', KEY_TYPES, key)
  return bytesOf(key, 'key')
}

function HmacClass (this: Instance, hmac: unknown, key: unknown, options?: unknown): unknown {
  if (!(this instanceof (HmacClass as unknown as Constructor))) return new (HmacClass as unknown as Constructor)(hmac, key, options)
  validateString(hmac, 'hmac')
  const bytes = keyBytes(key, options)
  const found = digestNamed(hmac)
  if (found === undefined) throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${hmac}`)
  start(this, { digest: RunningDigest.hmac(found, bytes), found, finalized: false }, options)
  return undefined
}

streamClass(HmacClass, 'Hmac', {
  update,
  digest (this: Instance, outputEncoding?: unknown): Buffer | string {
    const state = this[STATE]
    if (state.finalized) {
      const empty = Buffer.from('')
      return outputEncoding && outputEncoding !== 'buffer' ? empty.toString(outputEncoding as BufferEncoding) : empty
    }
    const result = finish(state.digest, outputEncoding)
    state.finalized = true
    return result
  },
  _flush: flush,
  _transform: transform
})

// --- the module's members ------------------------------------------------------------------------------------------

type CreateHash = typeof import('node:crypto').createHash
type CreateHmac = typeof import('node:crypto').createHmac

export const createHash = function createHash (algorithm: unknown, options?: unknown): unknown {
  return new (HashClass as unknown as Constructor)(algorithm, options)
} as unknown as CreateHash

export const createHmac = function createHmac (hmac: unknown, key: unknown, options?: unknown): unknown {
  return new (HmacClass as unknown as Constructor)(hmac, key, options)
} as unknown as CreateHmac

export const Hash = deprecate(HashClass as unknown as (...args: never[]) => unknown, 'crypto.Hash constructor is deprecated.', 'DEP0179') as unknown as typeof import('node:crypto').Hash
export const Hmac = deprecate(HmacClass as unknown as (...args: never[]) => unknown, 'crypto.Hmac constructor is deprecated.', 'DEP0181') as unknown as typeof import('node:crypto').Hmac

// Node's names, which a bundle may rename: its deprecated wrappers are called `deprecated`, and `getHashes` has none.
for (const wrapper of [Hash, Hmac]) Object.defineProperty(wrapper, 'name', { value: 'deprecated', configurable: true })
Object.defineProperty(createHash, 'name', { value: 'createHash', configurable: true })
Object.defineProperty(createHmac, 'name', { value: 'createHmac', configurable: true })

/** Node 24.11.1's list, in its order. */
const HASHES = [
  'RSA-MD5', 'RSA-RIPEMD160', 'RSA-SHA1', 'RSA-SHA1-2', 'RSA-SHA224', 'RSA-SHA256', 'RSA-SHA3-224', 'RSA-SHA3-256', 'RSA-SHA3-384',
  'RSA-SHA3-512', 'RSA-SHA384', 'RSA-SHA512', 'RSA-SHA512/224', 'RSA-SHA512/256', 'RSA-SM3', 'blake2b512', 'blake2s256',
  'id-rsassa-pkcs1-v1_5-with-sha3-224', 'id-rsassa-pkcs1-v1_5-with-sha3-256', 'id-rsassa-pkcs1-v1_5-with-sha3-384',
  'id-rsassa-pkcs1-v1_5-with-sha3-512', 'md5', 'md5-sha1', 'md5WithRSAEncryption', 'ripemd', 'ripemd160', 'ripemd160WithRSA', 'rmd160',
  'sha1', 'sha1WithRSAEncryption', 'sha224', 'sha224WithRSAEncryption', 'sha256', 'sha256WithRSAEncryption', 'sha3-224', 'sha3-256',
  'sha3-384', 'sha3-512', 'sha384', 'sha384WithRSAEncryption', 'sha512', 'sha512-224', 'sha512-224WithRSAEncryption', 'sha512-256',
  'sha512-256WithRSAEncryption', 'sha512WithRSAEncryption', 'shake128', 'shake256', 'sm3', 'sm3WithRSAEncryption', 'ssl3-md5', 'ssl3-sha1'
]

export function getHashes (): string[] {
  return HASHES.slice()
}
Object.defineProperty(getHashes, 'name', { value: '', configurable: true })
