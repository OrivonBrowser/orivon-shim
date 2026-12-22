// `crypto.createSign` / `createVerify` (and `Sign` / `Verify`): Node's `lib/internal/crypto/sig.js` (MIT), a `Writable`
// that feeds a running digest and, at `sign` or `verify`, hands the digest to the arithmetic of the one-shot `crypto.sign`
// and `crypto.verify` (crypto-sign-oneshot.ts). Keys, padding, `saltLength`, `dsaEncoding` and the digests are therefore
// those of the one-shot calls, and the data is never held whole.

import { Buffer } from 'buffer'
import { Writable, type WritableOptions } from 'stream'
import { invalidArgType } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { bytesOf, encodeBytes, isEncodingName } from './crypto-bytes.js'
import { RunningDigest } from './crypto-digest.js'
import { validateString } from './crypto-kdf-args.js'
import { digestNamed as hashNamed } from './crypto-kdf-digests.js'
import { keyKindOf } from './crypto-key-object.js'
import { isMlDsa, isSlhDsa } from './crypto-pq-algorithms.js'
import { resolveDigest, type Digest } from './crypto-sign-digest.js'
import { preparedSignature, preparedVerification } from './crypto-sign-oneshot.js'

interface Instance {
  [STATE]: { digest: Digest, running: RunningDigest | undefined }
}
const STATE = Symbol('kState')

/** What Node's handle says once a signature has been asked of it, and to anything asked of it after. */
const notInitialised = (): Error => codedError(Error, 'ERR_CRYPTO_INVALID_STATE', 'Not initialised')

function init (instance: Instance, algorithm: unknown, options: unknown, api: string): void {
  validateString(algorithm, 'algorithm')
  const digest = digestOf(algorithm as string, api)
  const running = RunningDigest.hash(hashNamed(digest.name)!, undefined)
  // orivon:locked-global -- the hidden state of a `Sign` or `Verify` of the shim's `crypto`, never a page global
  Object.defineProperty(instance, STATE, { value: { digest, running }, configurable: true, writable: true })
  ;(Writable as unknown as (this: unknown, options: unknown) => void).call(instance, options)
}

/** `resolveDigest`, with the message Node's `Sign` and `Verify` have for a name that is no digest, which does not repeat it. */
function digestOf (algorithm: string, api: string): Digest {
  try {
    return resolveDigest(algorithm, api)!
  } catch (error) {
    if ((error as { code?: string }).code !== 'ERR_CRYPTO_INVALID_DIGEST') throw error
    throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', 'Invalid digest')
  }
}

function running (instance: Instance): RunningDigest {
  const held = instance[STATE].running
  if (held === undefined) throw notInitialised()
  return held
}

function update (this: Instance, data: unknown, encoding?: unknown): Instance {
  if (typeof data === 'string') {
    if (data.length % 2 !== 0 && typeof encoding === 'string' && encoding.toLowerCase() === 'hex') {
      throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The argument 'encoding' is invalid for data of length ${String(data.length)}. Received '${encoding}'`)
    }
  } else if (!ArrayBuffer.isView(data)) {
    throw invalidArgType('data', 'of type string or an instance of Buffer, TypedArray, or DataView', data)
  }
  running(this).update(bytesOf(data, 'data', isEncodingName(encoding) ? encoding : undefined))
  return this
}

function write (this: Instance & { update: typeof update }, chunk: unknown, encoding: unknown, callback: (error?: Error | null) => void): void {
  this.update(chunk, encoding)
  callback()
}

/**
 * The digest of what was fed, taken once. Node's handle is spent by a signature that OpenSSL then fails (a salt too long,
 * a padding the key has not), and not by a key or an option it refuses first.
 */
function spend (instance: Instance): Uint8Array {
  const hash = running(instance).digest()
  instance[STATE].running = undefined
  return hash
}

/** The failure Node ends with for a key that signs with no digest given: Ed25519, Ed448, ML-DSA and SLH-DSA. */
function refuseEdwards (key: unknown): void {
  const kind = keyKindOf(key)
  if (kind === 'ed25519' || kind === 'ed448' || (kind !== undefined && (isMlDsa(kind) || isSlhDsa(kind)))) throw codedError(Error, 'ERR_CRYPTO_UNSUPPORTED_OPERATION', 'Unsupported crypto operation')
}

function sign (this: Instance, key: unknown, encoding?: unknown): Buffer | string {
  const signWith = preparedSignature(key, 'crypto.Sign#sign', () => { refuseEdwards(key) })
  running(this)
  const bytes = signWith(this[STATE].digest, () => spend(this))
  return encodeBytes(bytes, encoding)
}

function verify (this: Instance, key: unknown, signature: unknown, encoding?: unknown): boolean {
  const verifyWith = preparedVerification(key, signature, encoding, 'crypto.Verify#verify', () => { refuseEdwards(key) })
  running(this)
  return verifyWith(this[STATE].digest, () => spend(this))
}

type Constructor = new (algorithm: unknown, options?: unknown) => unknown

/** A class callable without `new`, as Node's `Sign` and `Verify` are. */
function signatureClass (name: 'Sign' | 'Verify', method: typeof sign | typeof verify): Constructor {
  const api = `crypto.create${name}`
  // Two parameters, which `length` reports, as Node's does.
  const made = function (this: Instance, algorithm: unknown, options: unknown): unknown {
    if (!(this instanceof made)) return new (made as unknown as Constructor)(algorithm, options)
    init(this, algorithm, options, api)
    return undefined
  }
  Object.setPrototypeOf(made.prototype, Writable.prototype)
  Object.setPrototypeOf(made, Writable)
  Object.defineProperty(made, 'name', { value: name, configurable: true })
  Object.assign(made.prototype, { _write: write, update, [name === 'Sign' ? 'sign' : 'verify']: method })
  return made as unknown as Constructor
}

const SignClass = signatureClass('Sign', sign)
const VerifyClass = signatureClass('Verify', verify)

export const Sign = SignClass as unknown as typeof import('node:crypto').Sign
export const Verify = VerifyClass as unknown as typeof import('node:crypto').Verify

export const createSign = function createSign (algorithm: unknown, options?: WritableOptions): unknown {
  return new SignClass(algorithm, options)
} as unknown as typeof import('node:crypto').createSign

export const createVerify = function createVerify (algorithm: unknown, options?: WritableOptions): unknown {
  return new VerifyClass(algorithm, options)
} as unknown as typeof import('node:crypto').createVerify

Object.defineProperty(createSign, 'name', { value: 'createSign', configurable: true })
Object.defineProperty(createVerify, 'name', { value: 'createVerify', configurable: true })
