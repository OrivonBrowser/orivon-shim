// The digests `crypto.sign` and `crypto.verify` name. OpenSSL answers to many spellings of one digest ('SHA256',
// 'RSA-SHA256', 'sha256WithRSAEncryption', 'sha-256') in any case; the page computes md5, sha1, sha224, sha256,
// sha384, sha512 and ripemd160 (through `createHash`), and refuses by name a digest Node has and the page does not
// (SHA-3, SHA-512/t, SM3, BLAKE2, SHAKE and the rest), while a name no OpenSSL knows is Node's invalid digest.

import { Buffer } from 'buffer'
import cryptoBrowserify from 'crypto-browserify'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { nullValue, objectId, octetString, sequence } from './crypto-asn1.js'

export type DigestName = 'md5' | 'sha1' | 'sha224' | 'sha256' | 'sha384' | 'sha512' | 'ripemd160'

export interface Digest {
  readonly name: DigestName
  /** Bytes of a hash. */
  readonly size: number
  hash: (data: Uint8Array) => Uint8Array
  /** The DER `DigestInfo` of `hash`, which a PKCS#1 v1.5 signature wraps. */
  info: (hash: Uint8Array) => Uint8Array
}

const FACTS: Record<DigestName, { size: number, oid: string }> = {
  md5: { size: 16, oid: '1.2.840.113549.2.5' },
  sha1: { size: 20, oid: '1.3.14.3.2.26' },
  sha224: { size: 28, oid: '2.16.840.1.101.3.4.2.4' },
  sha256: { size: 32, oid: '2.16.840.1.101.3.4.2.1' },
  sha384: { size: 48, oid: '2.16.840.1.101.3.4.2.2' },
  sha512: { size: 64, oid: '2.16.840.1.101.3.4.2.3' },
  ripemd160: { size: 20, oid: '1.3.36.3.2.1' }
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
      hash: (data) => new Uint8Array(cryptoBrowserify.createHash(name).update(Buffer.from(data.buffer, data.byteOffset, data.byteLength)).digest()),
      info: (hash) => sequence(sequence(objectId(oid), nullValue()), octetString(hash))
    }
    DIGESTS.set(name, digest)
  }
  return digest
}

/** What a digest signature uses where the caller names none (OpenSSL's default for RSA and EC keys). */
export const defaultDigest = (): Digest => digestNamed('sha256')

/** Every spelling, in lower case, of the digests the page computes. */
const SPELLINGS = new Map<string, DigestName>()
for (const name of Object.keys(FACTS) as DigestName[]) {
  for (const spelling of [name, `rsa-${name}`]) SPELLINGS.set(spelling, name)
  if (name !== 'ripemd160') SPELLINGS.set(`${name}withrsaencryption`, name)
}
for (const [spelling, name] of [
  ['rsa-sha1-2', 'sha1'], ['rsa-sha-1', 'sha1'], ['ssl3-md5', 'md5'], ['ssl3-sha1', 'sha1'], ['ripemd', 'ripemd160'], ['rmd160', 'ripemd160'],
  ['ripemd-160', 'ripemd160'], ['ripemd160withrsa', 'ripemd160']
] as const) SPELLINGS.set(spelling, name)
for (const bits of ['1', '224', '256', '384', '512']) {
  SPELLINGS.set(`sha-${bits}`, `sha${bits}` as DigestName)
  if (bits !== '1') SPELLINGS.set(`sha2-${bits}`, `sha${bits}` as DigestName)
}

/** The digests Node has and the page cannot compute, in the spelling left once the `rsa-` prefix and the `WithRSAEncryption` suffix are taken off. */
const NOT_BUILT = new Set([
  'sha3-224', 'sha3-256', 'sha3-384', 'sha3-512', 'sha512-224', 'sha512-256', 'sm3', 'md5-sha1', 'blake2b512', 'blake2s256',
  'shake128', 'shake256', 'md4', 'mdc2', 'whirlpool'
])

/** The digest `algorithm` names for `api`: none for null or undefined; Node's error for a name that is no digest; a refusal for one the page cannot compute. */
export function resolveDigest (algorithm: string | null | undefined, api: string): Digest | undefined {
  if (algorithm === null || algorithm === undefined) return undefined
  const lower = algorithm.toLowerCase()
  const known = SPELLINGS.get(lower)
  if (known !== undefined) return digestNamed(known)
  const base = lower.replace(/^(rsa-|id-rsassa-pkcs1-v1_5-with-)/, '').replace(/withrsaencryption$/, '').replace(/^sha512\//, 'sha512-').replace(/^sha2-512[-/]/, 'sha512-')
  if (NOT_BUILT.has(base)) {
    throw refuseShim(api, 'unimplemented', `${api}: the digest '${algorithm}' is one this build does not compute. It computes md5, sha1, sha224, sha256, sha384, sha512 and ripemd160.`)
  }
  throw codedError(TypeError, 'ERR_CRYPTO_INVALID_DIGEST', `Invalid digest: ${algorithm}`)
}
