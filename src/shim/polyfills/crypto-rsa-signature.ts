// RSA signatures for `crypto.sign` and `crypto.verify`: the PKCS#1 v1.5 and PSS encodings (RFC 8017), written here over
// OpenSSL's exponentiation (../crypto-engine/), and the keys of crypto-key-encoding.ts. The checks and their order follow OpenSSL's provider, which
// is what Node runs: which padding a key allows, which digest a restricted RSA-PSS key allows, how a salt length that
// is negative names one (the digest's size, the largest the key holds, whatever the signature has), and which of
// these fails the call and which only gives a signature that does not verify. The encodings work on a digest and on public values.

import { refuseShim } from '../errors.js'
import { bigIntToBytes, bytesToBigInt, concatBytes } from './crypto-asn1.js'
import { rsaRaw } from '../crypto-engine/keys-pkey.js'
import { handleOf } from './crypto-key-handle.js'
import { type Digest, defaultDigest, resolveDigest } from './crypto-sign-digest.js'
import { type Description, OPENSSL, openssl } from './crypto-sign-failure.js'
import type { RsaKey } from './crypto-key-encoding.js'
import { KeysFailure } from '../crypto-engine/keys-engine.js'

const PKCS1 = 1
const NO_PADDING = 3
const X931 = 5
const PSS = 6

/** OpenSSL's names for a salt length below zero. */
const SALT_DIGEST = -1
const SALT_AUTO = -2
const SALT_MAX = -3
const SALT_AUTO_DIGEST_MAX = -4

export interface RsaOptions { padding: number | undefined, saltLength: number | undefined }

type Mode = { pss: false, digest: Digest } | { pss: true, digest: Digest, mgf1: Digest, saltLength: number }

const bitLength = (value: bigint): number => value.toString(2).length

/** The key's size in bytes, which a signature has. */
const sizeOf = (key: RsaKey): number => Math.ceil(bitLength(key.n) / 8)

function sameBytes (left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, at) => byte === right[at])
}

// ---------------------------------------------------------------------------------------------------- what the options mean

/** The padding and salt the options ask, checked as OpenSSL checks them, and the digest, the key's own where the call names none. */
function modeOf (key: RsaKey, digest: Digest | undefined, options: RsaOptions, operation: 'sign' | 'verify', api: string): Mode {
  const restricted = key.pss
  const keyDigest = restricted === undefined ? undefined : resolveDigest(restricted.hash, api)
  if (keyDigest !== undefined && digest !== undefined && digest.name !== keyDigest.name) throw openssl(OPENSSL.digestNotAllowed)
  const chosen = digest ?? keyDigest ?? defaultDigest()
  // OpenSSL signs with no BLAKE2 on an RSA key.
  if (chosen.name.startsWith('blake2')) throw openssl(OPENSSL.digestNotAllowed)
  const { padding, saltLength } = options
  // A negative padding asks OpenSSL for the padding the key has, which sets nothing.
  const padded = padding === undefined || padding < 0 ? (key.kind === 'rsa-pss' ? PSS : PKCS1) : padding
  if (padded === NO_PADDING) throw openssl(OPENSSL.invalidPadding)
  if (padded !== PKCS1 && padded !== X931 && padded !== PSS) throw openssl(OPENSSL.illegalPadding)
  if (key.kind === 'rsa-pss' && padded !== PSS) throw openssl(OPENSSL.illegalPadding)
  if (padded === X931) {
    throw refuseShim(`crypto.${operation}`, 'unimplemented', `crypto.${operation}: RSA_X931_PADDING is a padding this build does not have; it signs with PKCS#1 v1.5 and PSS.`)
  }
  if (padded === PKCS1) return { pss: false, digest: chosen }
  const mgf1 = restricted === undefined ? chosen : resolveDigest(restricted.mgf1Hash, api)!
  const minimum = restricted?.saltLength ?? 0
  const salt = saltLength ?? (restricted === undefined ? SALT_AUTO_DIGEST_MAX : restricted.saltLength)
  if (saltLength !== undefined) {
    if (saltLength < SALT_AUTO_DIGEST_MAX) throw openssl(OPENSSL.invalidSaltLength)
    if (restricted !== undefined) {
      if ((saltLength === SALT_AUTO || saltLength === SALT_AUTO_DIGEST_MAX) && operation === 'sign') throw openssl(OPENSSL.invalidSaltLength)
      if (saltLength >= 0 && saltLength < minimum) throw openssl(OPENSSL.saltTooSmall)
    }
  }
  if (restricted !== undefined && operation === 'sign' && salt === SALT_DIGEST && minimum > chosen.size) throw openssl(OPENSSL.saltTooSmall)
  return { pss: true, digest: chosen, mgf1, saltLength: salt }
}

// ---------------------------------------------------------------------------------------------------- the key's operations

/**
 * `value`, below the modulus, to the private exponent: OpenSSL's operation (../crypto-engine/), blinded, in time that does
 * not depend on the key, and checked by the public exponent so a fault of the Chinese remainder never leaves it.
 */
export function privateOperation (key: RsaKey, value: bigint): bigint {
  return bytesToBigInt(rsaRaw(handleOf(key, true)!, true, bigIntToBytes(value, sizeOf(key))))
}

/** `value` to the public exponent, over public numbers. */
const publicOperation = (key: RsaKey, value: bigint): bigint => bytesToBigInt(rsaRaw(handleOf(key, false)!, false, bigIntToBytes(value, sizeOf(key))))

// What OpenSSL's public operation refuses before it computes: a modulus above 16384 bits, an exponent not below the
// modulus, and above 3072 bits of modulus an exponent of more than 64 bits. The private operation has no such limits.
// Every public operation of this build asks `publicKeyFault` first, so a key above those limits never reaches an exponentiation.
const MAX_MODULUS_BITS = 16384
const SMALL_MODULUS_BITS = 3072
const MAX_EXPONENT_BITS = 64

/** The error OpenSSL gives for a key it runs no public operation with, checked in its order (the modulus first), or `undefined` for a key it runs one with. */
export function publicKeyFault (key: RsaKey): Description | undefined {
  const bits = bitLength(key.n)
  if (bits > MAX_MODULUS_BITS) return OPENSSL.modulusTooLarge
  if (key.e >= key.n) return OPENSSL.badEValue
  return bits > SMALL_MODULUS_BITS && bitLength(key.e) > MAX_EXPONENT_BITS ? OPENSSL.badEValue : undefined
}

// ---------------------------------------------------------------------------------------------------- PKCS#1 v1.5

/** `00 01 FF.. 00 DigestInfo`, `size` bytes, or `undefined` where the digest does not fit in it with the 11 bytes of padding. */
function encodeV15 (digest: Digest, hash: Uint8Array, size: number): Uint8Array | undefined {
  const info = digest.info(hash)
  if (info.length + 11 > size) return undefined
  return concatBytes(Uint8Array.of(0, 1), new Uint8Array(size - info.length - 3).fill(0xff), Uint8Array.of(0), info)
}

// ---------------------------------------------------------------------------------------------------- PSS

function mgf1 (seed: Uint8Array, length: number, digest: Digest): Uint8Array {
  const blocks: Uint8Array[] = []
  for (let counter = 0; blocks.length * digest.size < length; counter++) {
    blocks.push(digest.hash(concatBytes(seed, Uint8Array.of(counter >>> 24, (counter >>> 16) & 0xff, (counter >>> 8) & 0xff, counter & 0xff))))
  }
  return concatBytes(...blocks).subarray(0, length)
}

function xor (left: Uint8Array, right: Uint8Array): Uint8Array {
  return left.map((byte, at) => byte ^ right[at]!)
}

/** EMSA-PSS-ENCODE over the key's modulus: `masked DB || H || bc`, with the bits above the modulus' length cleared. */
function encodePss (key: RsaKey, mode: Extract<Mode, { pss: true }>, hash: Uint8Array): Uint8Array {
  const high = (bitLength(key.n) - 1) & 7
  const size = sizeOf(key)
  const length = high === 0 ? size - 1 : size
  const hLen = mode.digest.size
  let salt = mode.saltLength === SALT_DIGEST ? hLen : mode.saltLength
  if (length < hLen + 2) throw openssl(OPENSSL.dataTooLarge)
  const most = length - hLen - 2
  if (salt === SALT_AUTO || salt === SALT_MAX) salt = most
  else if (salt === SALT_AUTO_DIGEST_MAX) salt = Math.min(hLen, most)
  else if (salt > most) throw openssl(OPENSSL.dataTooLarge)
  const random = new Uint8Array(salt)
  if (salt > 0) globalThis.crypto.getRandomValues(random)
  const h = mode.digest.hash(concatBytes(new Uint8Array(8), hash, random))
  const data = concatBytes(new Uint8Array(length - salt - hLen - 2), Uint8Array.of(1), random)
  const masked = xor(data, mgf1(h, length - hLen - 1, mode.mgf1))
  if (high !== 0) masked[0] = masked[0]! & (0xff >> (8 - high))
  return concatBytes(high === 0 ? Uint8Array.of(0) : new Uint8Array(0), masked, h, Uint8Array.of(0xbc))
}

/** Whether `em`, the signature's value as bytes, is the PSS encoding of `hash` under the salt length the mode asks. */
function checkPss (key: RsaKey, mode: Extract<Mode, { pss: true }>, hash: Uint8Array, signed: Uint8Array): boolean {
  const high = (bitLength(key.n) - 1) & 7
  if ((signed[0]! & (0xff << high)) !== 0) return false
  const em = high === 0 ? signed.subarray(1) : signed
  const hLen = mode.digest.size
  if (em.length < hLen + 2) return false
  let salt = mode.saltLength === SALT_DIGEST ? hLen : mode.saltLength
  const most = em.length - hLen - 2
  if (salt === SALT_MAX) salt = most
  else if (salt > most) return false
  if (em[em.length - 1] !== 0xbc) return false
  const maskedLength = em.length - hLen - 1
  const h = em.subarray(maskedLength, maskedLength + hLen)
  const data = xor(em.subarray(0, maskedLength), mgf1(h, maskedLength, mode.mgf1))
  if (high !== 0) data[0] = data[0]! & (0xff >> (8 - high))
  let at = 0
  while (at < maskedLength - 1 && data[at] === 0) at++
  if (data[at] !== 1) return false
  at++
  if (salt !== SALT_AUTO && salt !== SALT_AUTO_DIGEST_MAX && maskedLength - at !== salt) return false
  const expected = mode.digest.hash(concatBytes(new Uint8Array(8), hash, data.subarray(at)))
  return sameBytes(expected, h)
}

// ---------------------------------------------------------------------------------------------------- the operations

/** `crypto.sign` for an RSA or RSA-PSS key: the message is hashed with the call's digest, else the key's own, else sha256. */
export function signRsa (key: RsaKey, digest: Digest | undefined, message: Uint8Array, options: RsaOptions, hashed = false): Uint8Array {
  const mode = modeOf(key, digest, options, 'sign', 'crypto.sign')
  const hash = hashed ? message : mode.digest.hash(message)
  const size = sizeOf(key)
  let encoded: Uint8Array | undefined
  if (mode.pss) {
    encoded = encodePss(key, mode, hash)
  } else {
    encoded = encodeV15(mode.digest, hash, size)
    if (encoded === undefined) throw openssl(OPENSSL.digestTooBig)
  }
  return bigIntToBytes(privateOperation(key, bytesToBigInt(encoded)), size)
}

/** `crypto.verify` for an RSA or RSA-PSS key. A signature that does not fit, and a key OpenSSL will not run a public operation with, is `false`, never an error. */
export function verifyRsa (key: RsaKey, digest: Digest | undefined, message: Uint8Array, signature: Uint8Array, options: RsaOptions, hashed = false): boolean {
  const mode = modeOf(key, digest, options, 'verify', 'crypto.verify')
  if (publicKeyFault(key) !== undefined) return false
  const size = sizeOf(key)
  if (signature.length !== size) return false
  const value = bytesToBigInt(signature)
  if (value >= key.n) return false
  let signed: Uint8Array
  try {
    signed = bigIntToBytes(publicOperation(key, value), size)
  } catch (error) {
    // An even modulus, which the engine can raise nothing to.
    if (error instanceof KeysFailure) return false
    throw error
  }
  const hash = hashed ? message : mode.digest.hash(message)
  if (mode.pss) return checkPss(key, mode, hash, signed)
  const expected = encodeV15(mode.digest, hash, size)
  return expected !== undefined && sameBytes(signed, expected)
}
