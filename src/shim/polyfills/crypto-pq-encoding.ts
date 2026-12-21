// The encodings of ML-DSA, ML-KEM and SLH-DSA keys, as OpenSSL 3.5 writes and reads them: SubjectPublicKeyInfo, PKCS#8
// (an ML key as its seed, its expanded form, or both; an SLH-DSA key as its bytes) and, for ML-DSA, the `AKP` JWK.
// crypto-key-encoding.ts hands a key of these kinds here.

import { OCTET_STRING, SEQUENCE, childrenOf, concatBytes, hasTag, integer, objectId, octetString, parseAsn1, sequence, bitString, toBase64Url } from './crypto-asn1.js'
import {
  ML_DSA, ML_KEM, SLH_DSA, type PqKind, isSlhDsa, pqFromSeed, pqPublicKey, publicKeyLength, secretKeyLength, seedLength, type MlDsaKind, type MlKemKind
} from './crypto-pq-algorithms.js'

/** `expanded` is the private key as the algorithm signs or decapsulates with it; `seed` what it grew from, where the key still has it. */
export interface PqKey { kind: PqKind, publicKey: Uint8Array, seed?: Uint8Array, expanded?: Uint8Array }

const NIST = '2.16.840.1.101.3.4.'
const KINDS = new Map<string, PqKind>(
  [ML_DSA, ML_KEM, SLH_DSA].flatMap((table) => Object.entries(table).map(([kind, { oid }]) => [NIST + oid, kind as PqKind] as const))
)
export const pqKindByOid = (oid: string): PqKind | undefined => KINDS.get(oid)

const oidOf = (kind: PqKind): string => NIST + (kind.startsWith('ml-dsa') ? ML_DSA[kind as MlDsaKind].oid : kind.startsWith('ml-kem') ? ML_KEM[kind as MlKemKind].oid : SLH_DSA[kind as keyof typeof SLH_DSA].oid)

/** Bytes that are no key of their algorithm: `invalid` where OpenSSL reads the structure and refuses the key, `form` where it cannot read it. */
export class PqKeyError extends Error {
  constructor (readonly failure: 'invalid' | 'form') { super(failure) }
}

export const encodePqSpki = (key: PqKey): Uint8Array => sequence(sequence(objectId(oidOf(key.kind))), bitString(key.publicKey))

/** `form` is what the structure holds of an ML key: as KeyObject#export writes it (`both`, where there is a seed), or the seed alone, as Web Crypto does. */
export function encodePqPkcs8 (key: PqKey, form: 'openssl' | 'seed' = 'openssl'): Uint8Array {
  let body: Uint8Array
  if (isSlhDsa(key.kind)) body = key.expanded!
  else if (key.seed === undefined) body = octetString(key.expanded!)
  else if (form === 'seed') body = concatBytes(Uint8Array.of(0x80, key.seed.length), key.seed)
  else body = sequence(octetString(key.seed), octetString(key.expanded!))
  return sequence(integer(0n), sequence(objectId(oidOf(key.kind))), octetString(body))
}

export function pqFromPublic (kind: PqKind, publicKey: Uint8Array): PqKey {
  if (publicKey.length !== publicKeyLength(kind)) throw new PqKeyError('form')
  return { kind, publicKey }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])

function fromSeed (kind: MlDsaKind | MlKemKind, seed: Uint8Array): PqKey {
  if (seed.length !== seedLength(kind)) throw new PqKeyError('form')
  return { kind, ...pqFromSeed(kind, seed) }
}

function fromExpanded (kind: PqKind, expanded: Uint8Array): PqKey {
  if (expanded.length !== secretKeyLength(kind)) throw new PqKeyError('form')
  try {
    return { kind, publicKey: pqPublicKey(kind, expanded).slice(), expanded: expanded.slice() }
  } catch {
    throw new PqKeyError('invalid')
  }
}

/** The private key in the `privateKey` octets of a PKCS#8. */
export function pqFromPkcs8 (kind: PqKind, payload: Uint8Array): PqKey {
  if (isSlhDsa(kind)) return fromExpanded(kind, payload)
  const ml = kind as MlDsaKind | MlKemKind
  if (payload[0] === 0x80) {
    if (payload[1] !== payload.length - 2) throw new PqKeyError('form')
    return fromSeed(ml, payload.slice(2))
  }
  const node = parseAsn1(payload)
  if (node.tag === OCTET_STRING) return fromExpanded(kind, node.content)
  if (!hasTag(node, SEQUENCE)) throw new PqKeyError('form')
  const [seed, expanded, ...rest] = childrenOf(node)
  if (!hasTag(seed, OCTET_STRING) || !hasTag(expanded, OCTET_STRING) || rest.length > 0) throw new PqKeyError('form')
  const key = fromSeed(ml, seed.content)
  if (!sameBytes(key.expanded!, expanded.content)) throw new PqKeyError('invalid')
  return key
}

/** The `AKP` JWK of an ML-DSA key, members in Node's order; `undefined` for a key that has no JWK form here. */
export function encodePqJwk (key: PqKey): Record<string, string> | undefined {
  if (!key.kind.startsWith('ml-dsa')) return undefined
  const { name } = ML_DSA[key.kind as MlDsaKind]
  const pub = toBase64Url(key.publicKey)
  if (key.expanded === undefined) return { kty: 'AKP', alg: name, pub }
  // An ML-DSA JWK's private member is the seed, which a key read in its expanded form does not have.
  if (key.seed === undefined) return undefined
  return { priv: toBase64Url(key.seed), kty: 'AKP', alg: name, pub }
}

