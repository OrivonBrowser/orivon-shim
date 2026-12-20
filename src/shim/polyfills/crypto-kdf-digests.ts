// The digests `crypto.hkdf` takes: the names OpenSSL answers to (its own, the `RSA-` and `WithRSAEncryption` aliases of
// signature algorithms, the object identifiers) mapped to the hash of `@noble/hashes` that computes each, the name
// SubtleCrypto knows it by where it does, and the size of its output, which bounds what HKDF can derive (255 blocks).
// A name Node takes and this build cannot compute is `refused`, one Node takes and then fails to derive with is `fails`.

import { blake2b, blake2s } from '@noble/hashes/blake2.js'
import { md5, ripemd160, sha1 } from '@noble/hashes/legacy.js'
import { sha224, sha256, sha384, sha512, sha512_224, sha512_256 } from '@noble/hashes/sha2.js'
import { sha3_224, sha3_256, sha3_384, sha3_512 } from '@noble/hashes/sha3.js'
import type { CHash } from '@noble/hashes/utils.js'

export interface Digest {
  /** The hash of `@noble/hashes`; `undefined` for a digest this build cannot compute. */
  readonly hash: CHash | undefined
  /** What a call to the platform's SubtleCrypto names it: only SHA-1 and the SHA-2 digests of 256 bits and over. */
  readonly subtle: 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512' | undefined
  /** Bytes of output. */
  readonly size: number
  /** What a derivation with it does in Node: `works`, or `fails` with `Deriving bits failed` (an extendable-output digest, one the provider lacks). */
  readonly nodeAnswer: 'works' | 'fails'
  /** The name in this build's refusal, for a digest Node computes and this build cannot. */
  readonly name: string
}

const digest = (name: string, size: number, hash: CHash | undefined, subtle?: Digest['subtle'], nodeAnswer: Digest['nodeAnswer'] = 'works'): Digest =>
  ({ name, size, hash, subtle, nodeAnswer })

/** Each digest with every name Node answers to it, in lower case: OpenSSL matches a name without regard to case. */
const FAMILIES: ReadonlyArray<readonly [Digest, readonly string[]]> = [
  [digest('sha1', 20, sha1, 'SHA-1'), ['sha1', 'sha-1', 'ssl3-sha1', 'rsa-sha1', 'rsa-sha1-2', 'sha1withrsaencryption', 'dss1', '1.3.14.3.2.26']],
  [digest('sha224', 28, sha224), ['sha224', 'sha-224', 'sha2-224', 'rsa-sha224', 'sha224withrsaencryption', '2.16.840.1.101.3.4.2.4']],
  [digest('sha256', 32, sha256, 'SHA-256'), ['sha256', 'sha-256', 'sha2-256', 'rsa-sha256', 'sha256withrsaencryption', '2.16.840.1.101.3.4.2.1']],
  [digest('sha384', 48, sha384, 'SHA-384'), ['sha384', 'sha-384', 'sha2-384', 'rsa-sha384', 'sha384withrsaencryption', '2.16.840.1.101.3.4.2.2']],
  [digest('sha512', 64, sha512, 'SHA-512'), ['sha512', 'sha-512', 'sha2-512', 'rsa-sha512', 'sha512withrsaencryption', '2.16.840.1.101.3.4.2.3']],
  [digest('sha512-224', 28, sha512_224), ['sha512-224', 'sha-512/224', 'sha2-512/224', 'rsa-sha512/224', 'sha512-224withrsaencryption', '2.16.840.1.101.3.4.2.5']],
  [digest('sha512-256', 32, sha512_256), ['sha512-256', 'sha-512/256', 'sha2-512/256', 'rsa-sha512/256', 'sha512-256withrsaencryption', '2.16.840.1.101.3.4.2.6']],
  [digest('sha3-224', 28, sha3_224), ['sha3-224', 'rsa-sha3-224', 'id-rsassa-pkcs1-v1_5-with-sha3-224', '2.16.840.1.101.3.4.2.7']],
  [digest('sha3-256', 32, sha3_256), ['sha3-256', 'rsa-sha3-256', 'id-rsassa-pkcs1-v1_5-with-sha3-256', '2.16.840.1.101.3.4.2.8']],
  [digest('sha3-384', 48, sha3_384), ['sha3-384', 'rsa-sha3-384', 'id-rsassa-pkcs1-v1_5-with-sha3-384', '2.16.840.1.101.3.4.2.9']],
  [digest('sha3-512', 64, sha3_512), ['sha3-512', 'rsa-sha3-512', 'id-rsassa-pkcs1-v1_5-with-sha3-512', '2.16.840.1.101.3.4.2.10']],
  [digest('md5', 16, md5), ['md5', 'ssl3-md5', 'rsa-md5', 'md5withrsaencryption', '1.2.840.113549.2.5']],
  [digest('ripemd160', 20, ripemd160), ['ripemd160', 'ripemd', 'ripemd-160', 'rmd160', 'rsa-ripemd160', 'ripemd160withrsa', '1.3.36.3.2.1']],
  [digest('blake2b512', 64, blake2b), ['blake2b512', 'blake2b-512', '1.3.6.1.4.1.1722.12.2.1.16']],
  [digest('blake2s256', 32, blake2s), ['blake2s256', 'blake2s-256', '1.3.6.1.4.1.1722.12.2.2.8']],
  // Digests Node computes that no hash of `@noble/hashes` stands for.
  [digest('sm3', 32, undefined), ['sm3', 'rsa-sm3', 'sm3withrsaencryption', '1.2.156.10197.1.401']],
  [digest('md5-sha1', 36, undefined), ['md5-sha1']],
  // Digests Node knows the name of and then cannot derive with: extendable-output digests, and those its provider leaves out.
  [digest('shake128', 16, undefined, undefined, 'fails'), ['shake128', 'shake-128', '2.16.840.1.101.3.4.2.11']],
  [digest('shake256', 32, undefined, undefined, 'fails'), ['shake256', 'shake-256', '2.16.840.1.101.3.4.2.12']],
  [digest('md4', 16, undefined, undefined, 'fails'), ['md4', 'rsa-md4', '1.2.840.113549.2.4']],
  [digest('mdc2', 16, undefined, undefined, 'fails'), ['mdc2', 'rsa-mdc2', '2.5.8.3.101']],
  [digest('whirlpool', 64, undefined, undefined, 'fails'), ['whirlpool', '1.0.10118.3.0.55']]
]

const BY_NAME: ReadonlyMap<string, Digest> = new Map(FAMILIES.flatMap(([each, names]) => names.map((name) => [name, each] as const)))

/**
 * The digest Node's `hkdf` calls `name`, or `undefined` for a name it answers `Invalid digest` to. OpenSSL reads the name
 * as a C string, so it ends at a NUL, and it drops spaces after the name (not a tab, and not a space before it).
 */
export function digestNamed (name: string): Digest | undefined {
  const end = name.indexOf('\0')
  return BY_NAME.get((end === -1 ? name : name.slice(0, end)).replace(/ +$/, '').toLowerCase())
}
