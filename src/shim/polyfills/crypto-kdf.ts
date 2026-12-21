// `crypto.hkdf`, `scrypt` and `argon2` with their `Sync` forms: Node's argument checks and errors over the key derivation
// functions of `@noble/hashes`, which compute the same keys in JavaScript. `hkdf` hands the four digests SubtleCrypto
// has to SubtleCrypto, and every other call computes here, so it blocks the page while it runs; the callback forms of
// `scrypt` and `argon2` give the page back to its event loop between short slices of work.
//
// Node validates what it is given before it does anything, and throws that from the call even for a callback form;
// only a derivation that fails once started reaches the callback. This follows that: the checks are crypto-kdf-args.ts,
// the digests crypto-kdf-digests.ts. Where Node's own check ends in a crash of its process (a length of 2^32 or more
// for `hkdf`) or a failed internal assertion (a `secret` that is not bytes), the call fails with the error a caller
// can act on instead.

import { argon2d, argon2dAsync, argon2i, argon2iAsync, argon2id, argon2idAsync } from '@noble/hashes/argon2.js'
import { hkdf as deriveHkdf } from '@noble/hashes/hkdf.js'
import { scrypt as deriveScrypt, scryptAsync as deriveScryptAsync } from '@noble/hashes/scrypt.js'
import { Buffer } from 'buffer'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { queueFromEventLoop } from '../uncaught.js'
import {
  bytesOf, byteSourceOf, incompatibleOptions, inputKeyOf, outOfRange, validateFunction, validateInt32, validateInteger,
  validateObject, validateOneOf, validateString, validateUint32
} from './crypto-kdf-args.js'
import { digestNamed, type Digest } from './crypto-kdf-digests.js'

const MAX_UINT32 = 4_294_967_295

/** What Node says when its derivation starts and then fails (no memory, a digest the provider will not run). */
function derivingFailed (cause?: unknown): Error {
  return cause === undefined ? new Error('Deriving bits failed') : new Error('Deriving bits failed', { cause })
}

/** Runs `work` and gives the callback what it makes, or its failure, from the event loop as Node's thread pool does. */
function deliver<T> (work: () => Promise<T>, callback: (error: Error | null, result?: T) => void): void {
  work().then(
    (result) => { queueFromEventLoop(() => { callback(null, result) }) },
    (error: unknown) => { queueFromEventLoop(() => { callback(error instanceof Error ? error : derivingFailed(error)) }) }
  )
}

/** The bytes of a noble result as the `Buffer` Node hands back. */
function bufferOf (bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength)
}

// --- hkdf ---------------------------------------------------------------------------------------------------------

interface HkdfArguments { readonly digest: string, readonly key: Uint8Array<ArrayBuffer>, readonly salt: Uint8Array<ArrayBuffer>, readonly info: Uint8Array<ArrayBuffer>, readonly length: number }
interface HkdfCall extends Omit<HkdfArguments, 'digest'> { readonly digest: Digest }

/** Node's `validateParameters`. */
function hkdfArguments (digest: unknown, key: unknown, salt: unknown, info: unknown, length: unknown): HkdfArguments {
  validateString(digest, 'digest')
  const keyBytes = inputKeyOf(key)
  const saltBytes = byteSourceOf(salt, 'salt')
  const infoBytes = byteSourceOf(info, 'info')
  validateInteger(length, 'length', 0, Number.MAX_SAFE_INTEGER)
  if (infoBytes.byteLength > 1024) throw outOfRange('info', 'must not contain more than 1024 bytes', infoBytes.byteLength)
  return { digest, key: keyBytes, salt: saltBytes, info: infoBytes, length }
}

/** What Node's `HKDFJob` asks of the digest as it is made: that it has a name, can make that many bytes, and (here) can be computed. */
function hkdfCall (api: string, given: HkdfArguments): HkdfCall {
  const found = digestNamed(given.digest)
  if (found === undefined) throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${given.digest.split('\0')[0] as string}`)
  if (given.length > 255 * found.size) throw codedError(RangeError, 'ERR_CRYPTO_INVALID_KEYLEN', 'Invalid key length')
  if (found.hash === undefined && found.nodeAnswer === 'works') {
    throw refuseShim(api, 'unimplemented', `${api} cannot compute the ${found.name} digest here: it takes md5, sha1, the sha2 and sha3 digests, ripemd160 and the blake2 digests.`)
  }
  return { ...given, digest: found }
}

/** The key as the `ArrayBuffer` Node returns. Nothing derives to zero bytes or with a digest the provider lacks: Node's job fails. */
function hkdfBytes (call: HkdfCall): ArrayBuffer {
  if (call.length === 0 || call.digest.hash === undefined) throw derivingFailed()
  return deriveHkdf(call.digest.hash, call.key, call.salt, call.info, call.length).slice().buffer
}

async function hkdfBits (call: HkdfCall): Promise<ArrayBuffer> {
  const subtle = (globalThis.crypto as Crypto | undefined)?.subtle as SubtleCrypto | undefined
  if (call.length > 0 && call.digest.subtle !== undefined && subtle !== undefined) {
    try {
      const key = await subtle.importKey('raw', call.key, 'HKDF', false, ['deriveBits'])
      return await subtle.deriveBits({ name: 'HKDF', hash: call.digest.subtle, salt: call.salt, info: call.info }, key, call.length * 8)
    } catch {
      // A platform that will not derive with these bytes (an empty key, say) leaves it to the JavaScript below.
    }
  }
  return hkdfBytes(call)
}

export function hkdfSync (digest: unknown, key: unknown, salt: unknown, info: unknown, length: unknown): ArrayBuffer {
  return hkdfBytes(hkdfCall('crypto.hkdfSync', hkdfArguments(digest, key, salt, info, length)))
}

export function hkdf (digest: unknown, key: unknown, salt: unknown, info: unknown, length: unknown, callback: unknown): void {
  const given = hkdfArguments(digest, key, salt, info, length)
  validateFunction(callback, 'callback')
  const call = hkdfCall('crypto.hkdf', given)
  deliver(async () => await hkdfBits(call), callback as (error: Error | null, result?: ArrayBuffer) => void)
}

// --- scrypt -------------------------------------------------------------------------------------------------------

const SCRYPT_DEFAULTS: Readonly<{ N: number, r: number, p: number, maxmem: number }> = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 32 << 20 })

interface ScryptCall { readonly password: Uint8Array<ArrayBuffer>, readonly salt: Uint8Array<ArrayBuffer>, readonly keylen: number, readonly N: number, readonly r: number, readonly p: number }

/** Node's `check` of `scrypt` and `scryptSync`: the arguments, then the options, each name beside its long form. */
function scryptCall (password: unknown, salt: unknown, keylen: unknown, options: unknown): { call: ScryptCall, maxmem: number } {
  const passwordBytes = bytesOf(password, 'password')
  const saltBytes = bytesOf(salt, 'salt')
  validateInt32(keylen, 'keylen', 0)
  let { N, r, p, maxmem } = SCRYPT_DEFAULTS
  if (options && options !== SCRYPT_DEFAULTS) {
    const given = options as Record<string, unknown>
    const hasN = given.N !== undefined
    if (hasN) {
      validateUint32(given.N, 'N')
      N = given.N
    }
    if (given.cost !== undefined) {
      if (hasN) throw incompatibleOptions('N', 'cost')
      validateUint32(given.cost, 'cost')
      N = given.cost
    }
    const hasR = given.r !== undefined
    if (hasR) {
      validateUint32(given.r, 'r')
      r = given.r
    }
    if (given.blockSize !== undefined) {
      if (hasR) throw incompatibleOptions('r', 'blockSize')
      validateUint32(given.blockSize, 'blockSize')
      r = given.blockSize
    }
    const hasP = given.p !== undefined
    if (hasP) {
      validateUint32(given.p, 'p')
      p = given.p
    }
    if (given.parallelization !== undefined) {
      if (hasP) throw incompatibleOptions('p', 'parallelization')
      validateUint32(given.parallelization, 'parallelization')
      p = given.parallelization
    }
    if (given.maxmem !== undefined) {
      validateInteger(given.maxmem, 'maxmem', 0)
      maxmem = given.maxmem
    }
    if (N === 0) N = SCRYPT_DEFAULTS.N
    if (r === 0) r = SCRYPT_DEFAULTS.r
    if (p === 0) p = SCRYPT_DEFAULTS.p
    if (maxmem === 0) maxmem = SCRYPT_DEFAULTS.maxmem
  }
  return { call: { password: passwordBytes, salt: saltBytes, keylen, N, r, p }, maxmem }
}

/**
 * OpenSSL's `EVP_PBE_scrypt` check of the cost parameters, which Node makes before it starts a job: `N` a power of two
 * of at least 2 (no reason given), and the memory the derivation needs within `maxmem` (a reason: "memory limit
 * exceeded"). The bounds are OpenSSL's, in its order, and the sums go through BigInt as its 64-bit ones do.
 */
function checkScryptCost ({ N, r, p }: ScryptCall, maxmem: number): void {
  const bare = (): never => { throw codedError(RangeError, 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS', 'Invalid scrypt params') }
  const memory = (): never => {
    throw codedError(RangeError, 'ERR_CRYPTO_INVALID_SCRYPT_PARAMS', 'Invalid scrypt params: error:030000AC:digital envelope routines::memory limit exceeded')
  }
  const cost = BigInt(N)
  const blocks = BigInt(r)
  const lanes = BigInt(p)
  if (cost < 2n || (cost & (cost - 1n)) !== 0n) bare()
  if (lanes > ((1n << 30n) - 1n) / blocks) memory()
  if (16n * blocks <= 63n && cost >= (1n << (16n * blocks))) memory()
  const blockBytes = lanes * 128n * blocks
  if (blockBytes > 0x7fff_ffffn) memory()
  const UINT64_MAX = (1n << 64n) - 1n
  if (cost + 2n > UINT64_MAX / 128n / blocks) memory()
  const workBytes = 32n * blocks * (cost + 2n) * 4n
  if (blockBytes > UINT64_MAX - workBytes || blockBytes + workBytes > BigInt(maxmem)) memory()
}

/** What `@noble/hashes` is asked: its own memory bound is left out, since the check above is Node's. */
function scryptOptions ({ N, r, p, keylen }: ScryptCall): { N: number, r: number, p: number, dkLen: number, maxmem: number } {
  return { N, r, p, dkLen: keylen, maxmem: Number.MAX_SAFE_INTEGER }
}

export function scryptSync (password: unknown, salt: unknown, keylen: unknown, options: unknown = SCRYPT_DEFAULTS): Buffer {
  const { call, maxmem } = scryptCall(password, salt, keylen, options)
  checkScryptCost(call, maxmem)
  if (call.keylen === 0) return Buffer.alloc(0)
  try {
    return bufferOf(deriveScrypt(call.password, call.salt, scryptOptions(call)))
  } catch (cause) {
    throw derivingFailed(cause)
  }
}

export function scrypt (password: unknown, salt: unknown, keylen: unknown, options?: unknown, callback?: unknown): void {
  // `scrypt(password, salt, keylen, callback)` leaves the options out.
  const [given, done] = callback === undefined ? [SCRYPT_DEFAULTS, options] : [options, callback]
  const { call, maxmem } = scryptCall(password, salt, keylen, given)
  validateFunction(done, 'callback')
  checkScryptCost(call, maxmem)
  deliver(async () => {
    if (call.keylen === 0) return Buffer.alloc(0)
    try {
      return bufferOf(await deriveScryptAsync(call.password, call.salt, scryptOptions(call)))
    } catch (cause) {
      throw derivingFailed(cause)
    }
  }, done as (error: Error | null, result?: Buffer) => void)
}

// --- argon2 -------------------------------------------------------------------------------------------------------

const ARGON2_TYPES = ['argon2d', 'argon2i', 'argon2id'] as const
type Argon2Type = typeof ARGON2_TYPES[number]

interface Argon2Call {
  readonly type: Argon2Type
  readonly message: Uint8Array<ArrayBuffer>
  readonly nonce: Uint8Array<ArrayBuffer>
  readonly parallelism: number
  readonly tagLength: number
  readonly memory: number
  readonly passes: number
  readonly secret: Uint8Array<ArrayBuffer>
  readonly associatedData: Uint8Array<ArrayBuffer>
}

/** Node's `check` of `argon2` and `argon2Sync`, in its order. */
function argon2Call (algorithm: unknown, parameters: unknown): Argon2Call {
  validateString(algorithm, 'algorithm')
  validateOneOf(algorithm, 'algorithm', ARGON2_TYPES)
  validateObject(parameters, 'parameters')
  const { parallelism, tagLength, memory, passes } = parameters
  const message = bytesOf(parameters.message, 'parameters.message')
  const nonce = bytesOf(parameters.nonce, 'parameters.nonce')
  validateInteger(nonce.byteLength, 'parameters.nonce.byteLength', 8, MAX_UINT32)
  validateInteger(parallelism, 'parameters.parallelism', 1, 2 ** 24 - 1)
  validateInteger(tagLength, 'parameters.tagLength', 4, MAX_UINT32)
  validateInteger(memory, 'parameters.memory', 8 * parallelism, MAX_UINT32)
  validateUint32(passes, 'parameters.passes', true)
  const secret = parameters.secret === undefined ? new Uint8Array(0) : bytesOf(parameters.secret, 'parameters.secret')
  const associatedData = parameters.associatedData === undefined ? new Uint8Array(0) : bytesOf(parameters.associatedData, 'parameters.associatedData')
  return { type: algorithm as Argon2Type, message, nonce, parallelism, tagLength, memory, passes, secret, associatedData }
}

/** What `@noble/hashes` is asked: the version Node's OpenSSL speaks, and no memory bound but the 4 GiB its own words allow. */
function argon2Options (call: Argon2Call): { t: number, m: number, p: number, dkLen: number, key: Uint8Array, personalization: Uint8Array, version: number, maxmem: number } {
  return {
    t: call.passes, m: call.memory, p: call.parallelism, dkLen: call.tagLength, key: call.secret, personalization: call.associatedData, version: 0x13, maxmem: MAX_UINT32
  }
}

const SYNC = { argon2d, argon2i, argon2id }
const ASYNC = { argon2d: argon2dAsync, argon2i: argon2iAsync, argon2id: argon2idAsync }

export function argon2Sync (algorithm: unknown, parameters: unknown): Buffer {
  const call = argon2Call(algorithm, parameters)
  try {
    return bufferOf(SYNC[call.type](call.message, call.nonce, argon2Options(call)))
  } catch (cause) {
    throw derivingFailed(cause)
  }
}

export function argon2 (algorithm: unknown, parameters: unknown, callback: unknown): void {
  const call = argon2Call(algorithm, parameters)
  validateFunction(callback, 'callback')
  deliver(async () => {
    try {
      return bufferOf(await ASYNC[call.type](call.message, call.nonce, argon2Options(call)))
    } catch (cause) {
      throw derivingFailed(cause)
    }
  }, callback as (error: Error | null, result?: Buffer) => void)
}
