// `crypto` module target (module-map.ts): crypto-browserify, plus webcrypto and
// subtle (webcrypto/), getRandomValues and randomUUID, which crypto-browserify predates, and a
// pbkdf2 that reaches SubtleCrypto without `process.browser`, and Sign and Verify
// over the one-shot signatures (crypto-signature.ts), and KeyObject with the three
// create*Key functions, which the signing, RSA (crypto-rsa-crypt.ts), cipher and HMAC functions accept, and the
// four generateKey* functions (crypto-keygen.ts), and the one-shot sign, verify and diffieHellman (crypto-sign-oneshot.ts,
// crypto-key-agreement.ts), the four prime functions (crypto-prime.ts), and the key derivation functions hkdf, scrypt and
// argon2 (crypto-kdf.ts), Certificate (crypto-certificate.ts) with the key encapsulation functions (crypto-kem.ts), and the certificate
// class (crypto-x509.ts).
// README.md's Design notes on T26 say what grade of primitive this is and is not.

import cryptoBrowserify from 'crypto-browserify'
import { getCipherInfo } from './crypto-cipher-info.js'
import { Cipheriv, createCipheriv, createDecipheriv, Decipheriv, getCiphers } from './crypto-ciphers.js'
import { Certificate } from './crypto-certificate.js'
import { constants } from './crypto-constants.js'
import { createDiffieHellman, createDiffieHellmanGroup, DiffieHellman, DiffieHellmanGroup } from './crypto-dh.js'
import { createECDH, ECDH, getCurves } from './crypto-ecdh.js'
import { hash } from './crypto-hash.js'
import { createHash, createHmac, getHashes, Hash, Hmac } from './crypto-hash-stream.js'
import { argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync } from './crypto-kdf.js'
import { diffieHellman } from './crypto-key-agreement.js'
import { privateDecrypt, privateEncrypt, publicDecrypt, publicEncrypt } from './crypto-rsa-crypt.js'
import { decapsulate, encapsulate } from './crypto-kem.js'
import { createPrivateKey, createPublicKey, createSecretKey, KeyObject } from './crypto-key-object.js'
import { generateKey, generateKeyPair, generateKeyPairSync, generateKeySync } from './crypto-keygen.js'
import { getFips, secureHeapUsed, setEngine, setFips } from './crypto-openssl.js'
import { checkPrime, checkPrimeSync, generatePrime, generatePrimeSync } from './crypto-prime.js'
import { timingSafeEqual } from './crypto-timing-safe-equal.js'
import { subtle, webcrypto } from './webcrypto/index.js'
import { X509Certificate } from './crypto-x509.js'
import { createSign, createVerify, Sign, Verify } from './crypto-signature.js'
import { sign, verify } from './crypto-sign-oneshot.js'
import { nodeModule } from './module-proxy.js'
import { pbkdf2, pbkdf2Sync } from './pbkdf2-native.js'
import { registerPart } from './process-slots.js'
import { randomFill, randomFillSync } from './crypto-random-fill.js'
import { randomInt } from './random-int.js'
import { pinNames } from '../pin-names.js'

export const { randomBytes } = cryptoBrowserify
// Node has one function under these two names.
export const getDiffieHellman = createDiffieHellmanGroup

export { createSign, createVerify, Sign, Verify, pbkdf2, pbkdf2Sync, randomInt }
// Digests (crypto-hash-stream.ts) and Node's constants (crypto-constants.ts).
export { createHash, createHmac, getHashes, Hash, Hmac, constants }
// Keys (crypto-key-object.ts), and the functions that take one as their key (crypto-ciphers.ts, crypto-rsa-crypt.ts).
export { KeyObject, createSecretKey, createPublicKey, createPrivateKey }
export { createCipheriv, createDecipheriv, publicEncrypt, privateEncrypt, publicDecrypt, privateDecrypt }
// Ciphers (crypto-ciphers.ts).
export { Cipheriv, Decipheriv }
// Key generation (crypto-keygen.ts).
export { generateKey, generateKeySync, generateKeyPair, generateKeyPairSync }
// The one-shot signatures (crypto-sign-oneshot.ts) and the key agreement of two KeyObjects (crypto-key-agreement.ts).
export { sign, verify, diffieHellman }

// Random filling (crypto-random-fill.ts).
export { randomFill, randomFillSync }

// The one-shot, comparison, ECDH and OpenSSL-state members, each in a file of its own (crypto-*.ts).
export { timingSafeEqual }
export { hash }
export { ECDH, createECDH, getCurves }
export { getCipherInfo, getCiphers }
export { getFips, setFips, setEngine, secureHeapUsed }
// Primes (crypto-prime.ts).
export { checkPrime, checkPrimeSync, generatePrime, generatePrimeSync }
// Diffie-Hellman over a modulus (crypto-dh.ts).
export { createDiffieHellman, createDiffieHellmanGroup, DiffieHellman, DiffieHellmanGroup }
// Key derivation (crypto-kdf.ts).
export { argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync }
// SPKAC (crypto-certificate.ts) and key encapsulation (crypto-kem.ts).
export { Certificate }
export { encapsulate, decapsulate }
// Certificates (crypto-x509.ts).
export { X509Certificate }

// `process.binding('constants').crypto` is the module's `constants`.
registerPart('constants.crypto', constants)

// The shim's own `Crypto` and `SubtleCrypto` (webcrypto/), with what Node takes and the page's do not.
export { webcrypto, subtle }
export function getRandomValues<T extends ArrayBufferView<ArrayBuffer>> (array: T): T { return globalThis.crypto.getRandomValues(array) }
export function randomUUID (): string { return globalThis.crypto.randomUUID() }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/crypto.js'

// The package's cipher makers without an initialisation vector, and its list of them, are not Node 24's.
const { createCipher: _createCipher, createDecipher: _createDecipher, Cipher: _Cipher, Decipher: _Decipher, listCiphers: _listCiphers, ...packaged } =
  cryptoBrowserify as typeof cryptoBrowserify & Record<'createCipher' | 'createDecipher' | 'Cipher' | 'Decipher' | 'listCiphers', unknown>

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('crypto', {
  ...packaged, createSign, createVerify, Sign, Verify, pbkdf2, webcrypto, subtle, getRandomValues, randomUUID, randomInt,
  sign, verify, diffieHellman,
  createHash, getHashes, Hash, Hmac, pbkdf2Sync, constants,
  KeyObject, createSecretKey, createPublicKey, createPrivateKey,
  createHmac, createCipheriv, createDecipheriv, Cipheriv, Decipheriv, publicEncrypt, privateEncrypt, publicDecrypt, privateDecrypt,
  generateKey, generateKeySync, generateKeyPair, generateKeyPairSync,
  timingSafeEqual,
  randomFill, randomFillSync,
  hash,
  ECDH, createECDH, getCurves,
  getCipherInfo, getCiphers,
  getFips, setFips, setEngine, secureHeapUsed,
  checkPrime, checkPrimeSync, generatePrime, generatePrimeSync,
  argon2, argon2Sync, hkdf, hkdfSync, scrypt, scryptSync,
  Certificate,
  encapsulate, decapsulate,
  X509Certificate,
  createDiffieHellman, createDiffieHellmanGroup, getDiffieHellman, DiffieHellman, DiffieHellmanGroup
}), {
  Certificate: 'Certificate',
  'Certificate#exportChallenge': 'exportChallenge',
  'Certificate#exportPublicKey': 'exportPublicKey',
  'Certificate#verifySpkac': 'verifySpkac',
  'Certificate.exportChallenge': 'exportChallenge',
  'Certificate.exportPublicKey': 'exportPublicKey',
  'Certificate.verifySpkac': 'verifySpkac',
  Cipheriv: 'Cipheriv',
  Decipheriv: 'Decipheriv',
  DiffieHellman: 'DiffieHellman',
  'DiffieHellman#computeSecret': 'dhComputeSecret',
  'DiffieHellman#generateKeys': 'dhGenerateKeys',
  'DiffieHellman#getGenerator': 'dhGetGenerator',
  'DiffieHellman#getPrime': 'dhGetPrime',
  'DiffieHellman#getPrivateKey': 'dhGetPrivateKey',
  'DiffieHellman#getPublicKey': 'dhGetPublicKey',
  'DiffieHellman#setPrivateKey': 'setPrivateKey',
  'DiffieHellman#setPublicKey': 'setPublicKey',
  DiffieHellmanGroup: 'DiffieHellmanGroup',
  'DiffieHellmanGroup#computeSecret': 'dhComputeSecret',
  'DiffieHellmanGroup#generateKeys': 'dhGenerateKeys',
  'DiffieHellmanGroup#getGenerator': 'dhGetGenerator',
  'DiffieHellmanGroup#getPrime': 'dhGetPrime',
  'DiffieHellmanGroup#getPrivateKey': 'dhGetPrivateKey',
  'DiffieHellmanGroup#getPublicKey': 'dhGetPublicKey',
  ECDH: 'ECDH',
  'ECDH#computeSecret': 'dhComputeSecret',
  'ECDH#generateKeys': 'generateKeys',
  'ECDH#getPrivateKey': 'dhGetPrivateKey',
  'ECDH#getPublicKey': 'getPublicKey',
  'ECDH#setPrivateKey': 'setPrivateKey',
  'ECDH#setPublicKey': 'setPublicKey',
  'ECDH.convertKey': 'convertKey',
  Hash: 'deprecated',
  'Hash#_flush': '_flush',
  'Hash#_transform': '_transform',
  'Hash#update': 'update',
  Hmac: 'deprecated',
  'Hmac#_flush': '_flush',
  'Hmac#_transform': '_transform',
  'Hmac#update': 'update',
  KeyObject: 'KeyObject',
  Sign: 'Sign',
  'Sign#_write': '_write',
  'Sign#sign': 'sign',
  'Sign#update': 'update',
  Verify: 'Verify',
  'Verify#_write': '_write',
  'Verify#update': 'update',
  'Verify#verify': 'verify',
  X509Certificate: 'X509Certificate',
  argon2: 'argon2',
  argon2Sync: 'argon2Sync',
  checkPrime: 'checkPrime',
  checkPrimeSync: 'checkPrimeSync',
  createCipheriv: 'createCipheriv',
  createDecipheriv: 'createDecipheriv',
  createDiffieHellman: 'createDiffieHellman',
  createDiffieHellmanGroup: 'createDiffieHellmanGroup',
  createECDH: 'createECDH',
  createHash: 'createHash',
  createHmac: 'createHmac',
  createPrivateKey: 'createPrivateKey',
  createPublicKey: 'createPublicKey',
  createSecretKey: 'createSecretKey',
  createSign: 'createSign',
  createVerify: 'createVerify',
  decapsulate: 'decapsulate',
  diffieHellman: 'diffieHellman',
  encapsulate: 'encapsulate',
  generateKey: 'generateKey',
  generateKeyPair: 'generateKeyPair',
  generateKeyPairSync: 'generateKeyPairSync',
  generateKeySync: 'generateKeySync',
  generatePrime: 'generatePrime',
  generatePrimeSync: 'generatePrimeSync',
  getCipherInfo: 'getCipherInfo',
  getCiphers: 'getCiphers',
  getCurves: 'getCurves',
  getDiffieHellman: 'createDiffieHellmanGroup',
  getFips: 'getFips',
  getRandomValues: 'getRandomValues',
  hash: 'hash',
  hkdf: 'hkdf',
  hkdfSync: 'hkdfSync',
  pbkdf2: 'pbkdf2',
  pbkdf2Sync: 'pbkdf2Sync',
  prng: 'randomBytes',
  pseudoRandomBytes: 'randomBytes',
  randomBytes: 'randomBytes',
  randomFill: 'randomFill',
  randomFillSync: 'randomFillSync',
  randomInt: 'randomInt',
  randomUUID: 'randomUUID',
  rng: 'randomBytes',
  scrypt: 'scrypt',
  scryptSync: 'scryptSync',
  secureHeapUsed: 'secureHeapUsed',
  setEngine: 'setEngine',
  setFips: 'setFips',
  sign: 'signOneShot',
  timingSafeEqual: 'timingSafeEqual',
  verify: 'verifyOneShot'
})
