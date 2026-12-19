// `crypto` module target (module-map.ts): crypto-browserify, plus the
// members Node takes from the platform's Web Crypto (webcrypto, subtle,
// getRandomValues, randomUUID), which crypto-browserify predates, and a
// pbkdf2 that reaches SubtleCrypto without `process.browser`, and a Sign and a
// Verify that refuse `dsaEncoding: 'ieee-p1363'` by name (crypto-signature.ts), and the key derivation functions hkdf,
// scrypt and argon2 (crypto-kdf.ts).
// README.md's Design notes on T26 say what grade of primitive this is and is not.

import cryptoBrowserify from 'crypto-browserify'
import { argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync } from './crypto-kdf.js'
import { createSign, createVerify, Sign, Verify } from './crypto-signature.js'
import { nodeModule } from './module-proxy.js'
import { pbkdf2 } from './pbkdf2-native.js'
import { randomInt } from './random-int.js'

export const {
  createHash, createHmac, getHashes, pbkdf2Sync, randomBytes, randomFill, randomFillSync, createCipheriv,
  createDecipheriv, getCiphers, createDiffieHellman, createDiffieHellmanGroup, getDiffieHellman, createECDH,
  publicEncrypt, privateEncrypt, publicDecrypt, privateDecrypt, constants, Hash, Hmac,
  Cipheriv, Decipheriv, DiffieHellman, DiffieHellmanGroup
} = cryptoBrowserify

export { createSign, createVerify, Sign, Verify, pbkdf2, randomInt }
export { argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync }

export const webcrypto = globalThis.crypto
export const subtle = globalThis.crypto.subtle
export function getRandomValues<T extends ArrayBufferView<ArrayBuffer>> (array: T): T { return globalThis.crypto.getRandomValues(array) }
export function randomUUID (): string { return globalThis.crypto.randomUUID() }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/crypto.js'

export default nodeModule('crypto', {
  ...cryptoBrowserify, createSign, createVerify, Sign, Verify, pbkdf2, webcrypto, subtle, getRandomValues, randomUUID, randomInt,
  argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync
})
