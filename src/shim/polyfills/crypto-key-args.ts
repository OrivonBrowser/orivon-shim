// The members of `crypto` that take a key, taking a `KeyObject` as Node does. `crypto-browserify`'s functions read a key
// as a string or a Buffer (a PEM, or the secret's bytes) or as `{ key, passphrase, padding, ... }`; each function here
// turns a `KeyObject` in the key position into what the package reads (crypto-key-object.ts's `pemOf` and
// `secretKeyBytes`) and calls the package's own, so their results and limits are the package's.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { cipherAlias, OWN_CIPHERS, ownCipher } from './crypto-ciphers.js'
import type { RsaKey } from './crypto-key-encoding.js'
import { asymmetricKeyOf, createPublicKey, isBinary, isKeyObject, pemOf, secretKeyBytes, wrongType } from './crypto-key-object.js'
import { publicKeyFault } from './crypto-rsa-signature.js'
import { type JobFailure, OPENSSL, openssl } from './crypto-sign-failure.js'

type Half = 'public' | 'private'

const DATA_TYPES = 'of type string or an instance of ArrayBuffer, Buffer, TypedArray, or DataView'

/** `key` with a `KeyObject` in it replaced by its PEM: the argument itself, or the `key` of an options object. */
export function asymmetricKeyArgument (key: unknown, need: Half): unknown {
  if (isKeyObject(key)) return pemOf(key, need)
  if (typeof key === 'object' && key !== null && !ArrayBuffer.isView(key) && isKeyObject((key as { key?: unknown }).key)) {
    return { ...key, key: pemOf((key as { key: Parameters<typeof pemOf>[0] }).key, need) }
  }
  return key
}

/**
 * The failure OpenSSL ends a public RSA operation with when the key the argument holds is one it runs no such operation
 * with (crypto-rsa-signature.ts's `publicKeyFault`), else `undefined`. The key is read as this build reads it: an argument
 * it cannot read, or that holds no RSA key (an EC key, a type this build lacks), gives `undefined`, and the package that
 * runs the operation then fails on it as it always has. `kinds` says which RSA keys the operation takes.
 */
export function publicKeyFailure (key: unknown, kinds: ReadonlyArray<RsaKey['kind']>, stack: string[]): JobFailure | undefined {
  let material: RsaKey
  try {
    const held = typeof key === 'object' && key !== null && !ArrayBuffer.isView(key) && isKeyObject((key as { key?: unknown }).key) ? (key as { key: unknown }).key : key
    const read = asymmetricKeyOf(isKeyObject(held) ? held : createPublicKey(held)).key
    if (read.kind !== 'rsa' && read.kind !== 'rsa-pss') return undefined
    material = read
  } catch {
    return undefined
  }
  const fault = kinds.includes(material.kind) ? publicKeyFault(material) : undefined
  return fault === undefined ? undefined : openssl(fault, stack)
}

/** OpenSSL's failure for a `KeyObject` of a type RSA's operations take none of. */
function keyTypeFailure (key: unknown): JobFailure | undefined {
  const held = typeof key === 'object' && key !== null && !ArrayBuffer.isView(key) && isKeyObject((key as { key?: unknown }).key) ? (key as { key: unknown }).key : key
  if (!isKeyObject(held) || held.type === 'secret') return undefined
  const { kind } = asymmetricKeyOf(held).key
  return kind === 'rsa' || kind === 'rsa-pss' ? undefined : openssl(OPENSSL.unsupportedKeyType)
}

/** Node's check of a data argument (`getArrayBufferOrView`): a string or a binary, else `ERR_INVALID_ARG_TYPE` naming `name`. */
export function requireData (value: unknown, name: string): void {
  if (typeof value !== 'string' && !isBinary(value)) throw wrongType(name, DATA_TYPES, value)
}

/** `key` with a `KeyObject` in it replaced by the bytes of a secret key. */
export function secretKeyArgument (key: unknown): unknown {
  return isKeyObject(key) ? Buffer.from(secretKeyBytes(key)) : key
}

/** The ciphers crypto-ciphers.ts runs, else `crypto-browserify`'s, with a `KeyObject` as the bytes it reads. */
function cipherMaker (decrypting: boolean): (algorithm: unknown, key: unknown, iv?: unknown, options?: unknown) => unknown {
  return (algorithm, key, iv, options) => {
    const own = typeof algorithm === 'string' ? OWN_CIPHERS.get(algorithm.toLowerCase()) : undefined
    if (own !== undefined) return ownCipher(own, algorithm as string, key, iv, options, decrypting)
    const make = decrypting ? cryptoBrowserify.createDecipheriv : cryptoBrowserify.createCipheriv
    return Reflect.apply(make, undefined, [typeof algorithm === 'string' ? cipherAlias(algorithm) : algorithm, secretKeyArgument(key), iv, options])
  }
}

export const createCipheriv = cipherMaker(false) as unknown as typeof cryptoBrowserify.createCipheriv
export const createDecipheriv = cipherMaker(true) as unknown as typeof cryptoBrowserify.createDecipheriv

/** What `publicDecrypt` leaves in OpenSSL's error queue under the reason, which `publicEncrypt` does not. */
const DECRYPT_STACK = ['error:030000EA:digital envelope routines::provider signature failure', 'error:1C880004:Provider routines::RSA lib']

/**
 * `crypto.publicEncrypt` and the others, each reading the half of an asymmetric `KeyObject` it uses. The two that run a
 * public operation refuse a key OpenSSL runs none with before the package computes anything, as Node does, after the
 * buffer is checked.
 */
function withKey (name: 'publicEncrypt' | 'publicDecrypt' | 'privateEncrypt' | 'privateDecrypt', need: Half): (key: unknown, buffer: unknown) => Buffer {
  const publicOperation = name === 'publicEncrypt' || name === 'publicDecrypt'
  return (key, buffer) => {
    const argument = asymmetricKeyArgument(key, need)
    const failure = keyTypeFailure(key) ?? (publicOperation ? publicKeyFailure(key, ['rsa'], name === 'publicEncrypt' ? [] : DECRYPT_STACK) : undefined)
    if (failure !== undefined) {
      requireData(buffer, 'buffer')
      throw failure.toSync()
    }
    return Reflect.apply(cryptoBrowserify[name], undefined, [argument, buffer]) as Buffer
  }
}

export const publicEncrypt = withKey('publicEncrypt', 'public') as typeof cryptoBrowserify.publicEncrypt
export const publicDecrypt = withKey('publicDecrypt', 'public') as typeof cryptoBrowserify.publicDecrypt
export const privateEncrypt = withKey('privateEncrypt', 'private') as typeof cryptoBrowserify.privateEncrypt
export const privateDecrypt = withKey('privateDecrypt', 'private') as typeof cryptoBrowserify.privateDecrypt
