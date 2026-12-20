// `crypto` module target (module-map.ts): crypto-browserify, plus the
// members Node takes from the platform's Web Crypto (webcrypto, subtle,
// getRandomValues, randomUUID), which crypto-browserify predates, and a
// pbkdf2 that reaches SubtleCrypto without `process.browser`, and a Sign and a
// Verify that refuse `dsaEncoding: 'ieee-p1363'` by name (crypto-signature.ts).
// README.md's Design notes on T26 say what grade of primitive this is and is not.

import cryptoBrowserify from 'crypto-browserify'
import { pinNames } from '../pin-names.js'
import { createSign, createVerify, Sign, Verify } from './crypto-signature.js'
import { nodeModule } from './module-proxy.js'
import { pbkdf2 } from './pbkdf2-native.js'
import { randomInt } from './random-int.js'

export const {
  createHash, createHmac, getHashes, pbkdf2Sync, randomBytes, randomFill, randomFillSync, createCipheriv,
  createDecipheriv, getCiphers, createDiffieHellman, createDiffieHellmanGroup, getDiffieHellman, createECDH,
  publicEncrypt, privateEncrypt, publicDecrypt, privateDecrypt, constants
} = cryptoBrowserify

/**
 * A function of its own that calls `target` and shares its prototype. crypto-browserify exports one function under
 * two names (`Hash` and `createHash`), and a function has one `name`, which Node gives each export separately.
 */
function ownCopy<F extends object> (target: F): F {
  const call = target as unknown as (...args: unknown[]) => unknown
  const copy = function (this: unknown, ...args: unknown[]): unknown { return Reflect.apply(call, this, args) }
  copy.prototype = (target as { prototype?: unknown }).prototype
  return copy as unknown as F
}

export const Hash = ownCopy(cryptoBrowserify.Hash)
export const Hmac = ownCopy(cryptoBrowserify.Hmac)
export const Cipheriv = ownCopy(cryptoBrowserify.Cipheriv)
export const Decipheriv = ownCopy(cryptoBrowserify.Decipheriv)
export const DiffieHellman = ownCopy(cryptoBrowserify.DiffieHellman)
export const DiffieHellmanGroup = ownCopy(cryptoBrowserify.DiffieHellmanGroup)

export { createSign, createVerify, Sign, Verify, pbkdf2, randomInt }

export const webcrypto = globalThis.crypto
export const subtle = globalThis.crypto.subtle
export function getRandomValues<T extends ArrayBufferView<ArrayBuffer>> (array: T): T { return globalThis.crypto.getRandomValues(array) }
export function randomUUID (): string { return globalThis.crypto.randomUUID() }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/crypto.js'

// A bundle renames a binding (`createHash` becomes `createHash2`, minified `a`), so each function and class is pinned
// as Node names it; an alias (`rng`, `getDiffieHellman`) takes the name of what it aliases.
export default pinNames(nodeModule('crypto', {
  ...cryptoBrowserify, createSign, createVerify, Sign, Verify, pbkdf2, webcrypto, subtle, getRandomValues, randomUUID, randomInt,
  Hash, Hmac, Cipheriv, Decipheriv, DiffieHellman, DiffieHellmanGroup
}), {
  Cipheriv: 'Cipheriv',
  Decipheriv: 'Decipheriv',
  DiffieHellman: 'DiffieHellman',
  DiffieHellmanGroup: 'DiffieHellmanGroup',
  Hash: 'Hash',
  Hmac: 'Hmac',
  Sign: 'Sign',
  Verify: 'Verify',
  createCipheriv: 'createCipheriv',
  createDecipheriv: 'createDecipheriv',
  createDiffieHellman: 'createDiffieHellman',
  createDiffieHellmanGroup: 'createDiffieHellmanGroup',
  createECDH: 'createECDH',
  createHash: 'createHash',
  createHmac: 'createHmac',
  createSign: 'createSign',
  createVerify: 'createVerify',
  getCiphers: 'getCiphers',
  getDiffieHellman: 'createDiffieHellmanGroup',
  getRandomValues: 'getRandomValues',
  pbkdf2: 'pbkdf2',
  pbkdf2Sync: 'pbkdf2Sync',
  privateDecrypt: 'privateDecrypt',
  privateEncrypt: 'privateEncrypt',
  prng: 'randomBytes',
  pseudoRandomBytes: 'randomBytes',
  publicDecrypt: 'publicDecrypt',
  publicEncrypt: 'publicEncrypt',
  randomBytes: 'randomBytes',
  randomFill: 'randomFill',
  randomFillSync: 'randomFillSync',
  randomInt: 'randomInt',
  randomUUID: 'randomUUID',
  rng: 'randomBytes'
})
