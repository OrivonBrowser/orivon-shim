// The digests of `crypto`: the names OpenSSL answers to (its own, the `RSA-` and `WithRSAEncryption` aliases of
// signature algorithms, the object identifiers) mapped to the function of `@noble/hashes` that computes each (SM3 and
// MD5-SHA1 are written here, over the same base), the name SubtleCrypto knows it by where it does, and the size of its
// output. `createHash`, `createHmac`, `pbkdf2` and `hkdf` all read this one table. A digest with `xof` takes any output
// length, as `createHash` and `hash` give it and the derivations refuse.

import { blake2b, blake2s } from '@noble/hashes/blake2.js'
import { md5, ripemd160, sha1 } from '@noble/hashes/legacy.js'
import { sha224, sha256, sha384, sha512, sha512_224, sha512_256 } from '@noble/hashes/sha2.js'
import { sha3_224, sha3_256, sha3_384, sha3_512, shake128, shake256 } from '@noble/hashes/sha3.js'
import type { CHash, CHashXOF } from '@noble/hashes/utils.js'
import { md5sha1 } from './crypto-md5-sha1.js'
import { sm3 } from './crypto-sm3.js'

export interface Digest {
  /** What OpenSSL calls it, where the key engine computes with it. */
  readonly name: string
  /** The hash of `@noble/hashes`; `undefined` for an extendable-output digest and for one Node's OpenSSL lacks too. */
  readonly hash: CHash | undefined
  /** The function of an extendable-output digest, whose output takes any length. */
  readonly xof: CHashXOF | undefined
  /** What a call to the platform's SubtleCrypto names it: only SHA-1 and the SHA-2 digests of 256 bits and over. */
  readonly subtle: 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512' | undefined
  /** Bytes of output, the default length for an extendable-output digest. */
  readonly size: number
}

type Facts = Omit<Digest, 'name'>

const digest = (size: number, hash: CHash | undefined, subtle?: Digest['subtle'], xof?: CHashXOF): Facts => ({ size, hash, xof, subtle })

/** Each digest with every name Node answers to it, in lower case: OpenSSL matches a name without regard to case. */
const FAMILIES: ReadonlyArray<readonly [Facts, readonly string[]]> = [
  [digest(20, sha1, 'SHA-1'), ['sha1', 'sha-1', 'ssl3-sha1', 'rsa-sha1', 'rsa-sha1-2', 'sha1withrsaencryption', 'dss1', '1.3.14.3.2.26']],
  [digest(28, sha224), ['sha224', 'sha-224', 'sha2-224', 'rsa-sha224', 'sha224withrsaencryption', '2.16.840.1.101.3.4.2.4']],
  [digest(32, sha256, 'SHA-256'), ['sha256', 'sha-256', 'sha2-256', 'rsa-sha256', 'sha256withrsaencryption', '2.16.840.1.101.3.4.2.1']],
  [digest(48, sha384, 'SHA-384'), ['sha384', 'sha-384', 'sha2-384', 'rsa-sha384', 'sha384withrsaencryption', '2.16.840.1.101.3.4.2.2']],
  [digest(64, sha512, 'SHA-512'), ['sha512', 'sha-512', 'sha2-512', 'rsa-sha512', 'sha512withrsaencryption', '2.16.840.1.101.3.4.2.3']],
  [digest(28, sha512_224), ['sha512-224', 'sha-512/224', 'sha2-512/224', 'rsa-sha512/224', 'sha512-224withrsaencryption', '2.16.840.1.101.3.4.2.5']],
  [digest(32, sha512_256), ['sha512-256', 'sha-512/256', 'sha2-512/256', 'rsa-sha512/256', 'sha512-256withrsaencryption', '2.16.840.1.101.3.4.2.6']],
  [digest(28, sha3_224), ['sha3-224', 'rsa-sha3-224', 'id-rsassa-pkcs1-v1_5-with-sha3-224', '2.16.840.1.101.3.4.2.7']],
  [digest(32, sha3_256), ['sha3-256', 'rsa-sha3-256', 'id-rsassa-pkcs1-v1_5-with-sha3-256', '2.16.840.1.101.3.4.2.8']],
  [digest(48, sha3_384), ['sha3-384', 'rsa-sha3-384', 'id-rsassa-pkcs1-v1_5-with-sha3-384', '2.16.840.1.101.3.4.2.9']],
  [digest(64, sha3_512), ['sha3-512', 'rsa-sha3-512', 'id-rsassa-pkcs1-v1_5-with-sha3-512', '2.16.840.1.101.3.4.2.10']],
  [digest(16, md5), ['md5', 'ssl3-md5', 'rsa-md5', 'md5withrsaencryption', '1.2.840.113549.2.5']],
  [digest(20, ripemd160), ['ripemd160', 'ripemd', 'ripemd-160', 'rmd160', 'rsa-ripemd160', 'ripemd160withrsa', '1.3.36.3.2.1']],
  [digest(64, blake2b), ['blake2b512', 'blake2b-512', '1.3.6.1.4.1.1722.12.2.1.16']],
  [digest(32, blake2s), ['blake2s256', 'blake2s-256', '1.3.6.1.4.1.1722.12.2.2.8']],
  [digest(32, sm3), ['sm3', 'rsa-sm3', 'sm3withrsaencryption', '1.2.156.10197.1.401']],
  [digest(36, md5sha1), ['md5-sha1']],
  // Extendable-output digests: Node's OpenSSL hashes with them and fails to derive or MAC with them.
  [digest(16, undefined, undefined, shake128), ['shake128', 'shake-128', '2.16.840.1.101.3.4.2.11']],
  [digest(32, undefined, undefined, shake256), ['shake256', 'shake-256', '2.16.840.1.101.3.4.2.12']],
  // Digests Node knows the name of and its OpenSSL provider leaves out.
  [digest(16, undefined), ['md4', 'rsa-md4', '1.2.840.113549.2.4']],
  [digest(16, undefined), ['mdc2', 'rsa-mdc2', '2.5.8.3.101']],
  [digest(64, undefined), ['whirlpool', '1.0.10118.3.0.55']]
]

const BY_NAME: ReadonlyMap<string, Digest> = new Map(FAMILIES.flatMap(([facts, names]) => {
  const each: Digest = { name: names[0]!, ...facts }
  return names.map((name) => [name, each] as const)
}))

/**
 * The digest Node calls `name`, or `undefined` for a name it knows no digest by. OpenSSL reads the name
 * as a C string, so it ends at a NUL, and it drops spaces after the name (not a tab, and not a space before it).
 */
export function digestNamed (name: string): Digest | undefined {
  const end = name.indexOf('\0')
  return BY_NAME.get((end === -1 ? name : name.slice(0, end)).replace(/ +$/, '').toLowerCase())
}
