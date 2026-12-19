// The members of `crypto` that take a key, taking a `KeyObject` as Node does. `crypto-browserify`'s functions read a key
// as a string or a Buffer (a PEM, or the secret's bytes) or as `{ key, passphrase, padding, ... }`; each function here
// turns a `KeyObject` in the key position into what the package reads (crypto-key-object.ts's `pemOf` and
// `secretKeyBytes`) and calls the package's own, so their results and limits are the package's.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { isKeyObject, pemOf, secretKeyBytes } from './crypto-key-object.js'

type Half = 'public' | 'private'

/** `key` with a `KeyObject` in it replaced by its PEM: the argument itself, or the `key` of an options object. */
export function asymmetricKeyArgument (key: unknown, need: Half): unknown {
  if (isKeyObject(key)) return pemOf(key, need)
  if (typeof key === 'object' && key !== null && !ArrayBuffer.isView(key) && isKeyObject((key as { key?: unknown }).key)) {
    return { ...key, key: pemOf((key as { key: Parameters<typeof pemOf>[0] }).key, need) }
  }
  return key
}

/** `key` with a `KeyObject` in it replaced by the bytes of a secret key. */
export function secretKeyArgument (key: unknown): unknown {
  return isKeyObject(key) ? Buffer.from(secretKeyBytes(key)) : key
}

type Call<F> = F extends (...args: infer A) => infer R ? (...args: A) => R : never

export const createHmac: Call<typeof cryptoBrowserify.createHmac> = (algorithm, key, options) =>
  cryptoBrowserify.createHmac(algorithm, secretKeyArgument(key) as typeof key, options)

export const createCipheriv = ((algorithm: string, key: unknown, ...rest: unknown[]) =>
  Reflect.apply(cryptoBrowserify.createCipheriv, undefined, [algorithm, secretKeyArgument(key), ...rest])) as typeof cryptoBrowserify.createCipheriv

export const createDecipheriv = ((algorithm: string, key: unknown, ...rest: unknown[]) =>
  Reflect.apply(cryptoBrowserify.createDecipheriv, undefined, [algorithm, secretKeyArgument(key), ...rest])) as typeof cryptoBrowserify.createDecipheriv

/** `crypto.publicEncrypt` and the others, each reading the half of an asymmetric `KeyObject` it uses. */
function withKey (name: 'publicEncrypt' | 'publicDecrypt' | 'privateEncrypt' | 'privateDecrypt', need: Half): (key: unknown, buffer: unknown) => Buffer {
  return (key, buffer) => Reflect.apply(cryptoBrowserify[name], undefined, [asymmetricKeyArgument(key, need), buffer]) as Buffer
}

export const publicEncrypt = withKey('publicEncrypt', 'public') as typeof cryptoBrowserify.publicEncrypt
export const publicDecrypt = withKey('publicDecrypt', 'public') as typeof cryptoBrowserify.publicDecrypt
export const privateEncrypt = withKey('privateEncrypt', 'private') as typeof cryptoBrowserify.privateEncrypt
export const privateDecrypt = withKey('privateDecrypt', 'private') as typeof cryptoBrowserify.privateDecrypt
