// The digests `crypto.sign` and `crypto.verify` name. OpenSSL answers to many spellings of one digest ('SHA256',
// 'RSA-SHA256', 'sha256WithRSAEncryption', 'sha-256') in any case. The hashes are those of `createHash`
// (crypto-kdf-digests.ts); SHAKE, MD4, MDC2 and Whirlpool sign nothing here and are refused by name, and a name no
// OpenSSL knows is Node's invalid digest.

import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { nullValue, objectId, octetString, sequence } from './crypto-asn1.js'
import { digestNamed as hashNamed } from './crypto-kdf-digests.js'

export type DigestName =
  'md5' | 'sha1' | 'sha224' | 'sha256' | 'sha384' | 'sha512' | 'ripemd160' | 'sha512-224' | 'sha512-256' |
  'sha3-224' | 'sha3-256' | 'sha3-384' | 'sha3-512' | 'sm3' | 'md5-sha1' | 'blake2b512' | 'blake2s256'

export interface Digest {
  readonly name: DigestName
  /** Bytes of a hash. */
  readonly size: number
  hash: (data: Uint8Array) => Uint8Array
  /** The DER `DigestInfo` of `hash`, which a PKCS#1 v1.5 signature wraps; MD5-SHA1 goes in bare, as TLS signs it. */
  info: (hash: Uint8Array) => Uint8Array
}

/** `oid` is absent where the digest has no `DigestInfo`: MD5-SHA1, and BLAKE2, which no RSA key signs with. */
const FACTS: Record<DigestName, { size: number, oid?: string }> = {
  md5: { size: 16, oid: '1.2.840.113549.2.5' },
  sha1: { size: 20, oid: '1.3.14.3.2.26' },
  sha224: { size: 28, oid: '2.16.840.1.101.3.4.2.4' },
  sha256: { size: 32, oid: '2.16.840.1.101.3.4.2.1' },
  sha384: { size: 48, oid: '2.16.840.1.101.3.4.2.2' },
  sha512: { size: 64, oid: '2.16.840.1.101.3.4.2.3' },
  ripemd160: { size: 20, oid: '1.3.36.3.2.1' },
  'sha512-224': { size: 28, oid: '2.16.840.1.101.3.4.2.5' },
  'sha512-256': { size: 32, oid: '2.16.840.1.101.3.4.2.6' },
  'sha3-224': { size: 28, oid: '2.16.840.1.101.3.4.2.7' },
  'sha3-256': { size: 32, oid: '2.16.840.1.101.3.4.2.8' },
  'sha3-384': { size: 48, oid: '2.16.840.1.101.3.4.2.9' },
  'sha3-512': { size: 64, oid: '2.16.840.1.101.3.4.2.10' },
  // OpenSSL wraps an SM3 hash under the identifier of the signature algorithm, sm3WithRSAEncryption, not SM3's own.
  sm3: { size: 32, oid: '1.2.156.10197.1.504' },
  'md5-sha1': { size: 36 },
  blake2b512: { size: 64 },
  blake2s256: { size: 32 }
}

const DIGESTS = new Map<DigestName, Digest>()

/** The digest the page computes under its own name. */
export function digestNamed (name: DigestName): Digest {
  let digest = DIGESTS.get(name)
  if (digest === undefined) {
    const { size, oid } = FACTS[name]
    digest = {
      name,
      size,
      hash: (data) => hashNamed(name)!.hash!(data),
      info: (hash) => oid === undefined ? hash : sequence(sequence(objectId(oid), nullValue()), octetString(hash))
    }
    DIGESTS.set(name, digest)
  }
  return digest
}

/** What a digest signature uses where the caller names none (OpenSSL's default for RSA and EC keys). */
export const defaultDigest = (): Digest => digestNamed('sha256')

/** Every spelling, in lower case, of the digests a signature takes. */
const SPELLINGS = new Map<string, DigestName>()
for (const name of Object.keys(FACTS) as DigestName[]) {
  for (const spelling of [name, `rsa-${name}`]) SPELLINGS.set(spelling, name)
  if (/^(md5|sha(1|224|256|384|512|512-224|512-256)|sm3)$/.test(name)) SPELLINGS.set(`${name}withrsaencryption`, name)
  if (name.startsWith('sha3-')) SPELLINGS.set(`id-rsassa-pkcs1-v1_5-with-${name}`, name)
}
for (const [spelling, name] of [
  ['rsa-sha1-2', 'sha1'], ['rsa-sha-1', 'sha1'], ['ssl3-md5', 'md5'], ['ssl3-sha1', 'sha1'], ['ripemd', 'ripemd160'], ['rmd160', 'ripemd160'],
  ['ripemd-160', 'ripemd160'], ['ripemd160withrsa', 'ripemd160']
] as const) SPELLINGS.set(spelling, name)
for (const bits of ['1', '224', '256', '384', '512']) {
  SPELLINGS.set(`sha-${bits}`, `sha${bits}` as DigestName)
  if (bits !== '1') SPELLINGS.set(`sha2-${bits}`, `sha${bits}` as DigestName)
}
for (const bits of ['224', '256'] as const) {
  for (const spelling of [`sha-512/${bits}`, `sha2-512/${bits}`, `rsa-sha512/${bits}`]) SPELLINGS.set(spelling, `sha512-${bits}`)
}

/** The digests Node has and no signature here takes, without the `rsa-` prefix and the `WithRSAEncryption` suffix. */
const NOT_BUILT = new Set(['shake128', 'shake256', 'md4', 'mdc2', 'whirlpool'])

/** The digest `algorithm` names for `api`: none for null or undefined; Node's error for a name that is no digest; a refusal for one the page cannot compute. */
export function resolveDigest (algorithm: string | null | undefined, api: string): Digest | undefined {
  if (algorithm === null || algorithm === undefined) return undefined
  const lower = algorithm.toLowerCase()
  const known = SPELLINGS.get(lower)
  if (known !== undefined) return digestNamed(known)
  const base = lower.replace(/^rsa-/, '').replace(/withrsaencryption$/, '')
  if (NOT_BUILT.has(base)) {
    throw refuseShim(api, 'unimplemented', `${api}: the digest '${algorithm}' is one this build signs nothing with. It signs with md5, sha1, the sha2 and sha3 digests, ripemd160, sm3, md5-sha1 and, on an EC key, the blake2 digests.`)
  }
  throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${algorithm}`)
}
