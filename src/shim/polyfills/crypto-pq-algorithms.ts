// The curve and post-quantum primitives Node 24.11.1 takes that have no code of their own here: Ed448, X448, ML-DSA,
// ML-KEM and SLH-DSA, over bytes, from `@noble/curves` and `@noble/post-quantum`. No encodings and no Node errors: those
// are crypto-pq-encoding.ts's and the members'. Not constant-time.

import type { OkpKey } from './crypto-key-encoding.js'
import { signMessage, verifyMessage } from '../crypto-engine/keys-pkey.js'
import { agreedSecret, handleOf } from './crypto-key-handle.js'
import { ed448, x448 } from '@noble/curves/ed448.js'
import { ml_dsa44, ml_dsa65, ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { ml_kem1024, ml_kem512, ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import {
  slh_dsa_sha2_128f, slh_dsa_sha2_128s, slh_dsa_sha2_192f, slh_dsa_sha2_192s, slh_dsa_sha2_256f, slh_dsa_sha2_256s,
  slh_dsa_shake_128f, slh_dsa_shake_128s, slh_dsa_shake_192f, slh_dsa_shake_192s, slh_dsa_shake_256f, slh_dsa_shake_256s
} from '@noble/post-quantum/slh-dsa.js'

/** `count` random bytes of the platform. */
const random = (count: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(count))

// ---------------------------------------------------------------------------------------------------- Ed448 and X448

/** The length of the private key (the seed) and of the public key of the two curves. */
export const CURVE448 = { ed448: 57, x448: 56 } as const
export type Curve448 = keyof typeof CURVE448

/** A new private key; X448's is clamped as OpenSSL clamps the one it generates (RFC 7748). */
export function curve448Seed (kind: Curve448): Uint8Array {
  const seed = random(CURVE448[kind])
  if (kind === 'x448') {
    seed[0] = seed[0]! & 252
    seed[55] = seed[55]! | 128
  }
  return seed
}

export const curve448PublicKey = (kind: Curve448, seed: Uint8Array): Uint8Array => kind === 'ed448' ? ed448.getPublicKey(seed) : x448.getPublicKey(seed)

export function signEd448 (seed: Uint8Array, data: Uint8Array, context?: Uint8Array): Uint8Array {
  const key: OkpKey = { kind: 'ed448', seed, publicKey: curve448PublicKey('ed448', seed) }
  return signMessage(handleOf(key, true)!, data, context)
}

export function verifyEd448 (publicKey: Uint8Array, data: Uint8Array, signature: Uint8Array, context?: Uint8Array): boolean {
  const handle = handleOf({ kind: 'ed448', publicKey } as OkpKey, false)
  return handle !== undefined && verifyMessage(handle, data, signature, context)
}

/** The X448 shared secret, or `undefined` where a point of small order made it all zeros. */
export function x448Secret (seed: Uint8Array, publicKey: Uint8Array): Uint8Array | undefined {
  const own: OkpKey = { kind: 'x448', seed, publicKey }
  return publicKey.length === 56 ? agreedSecret(own, { kind: 'x448', publicKey } as OkpKey) : undefined
}

// ---------------------------------------------------------------------------------------------------- ML-DSA, ML-KEM, SLH-DSA

interface Signer {
  lengths: { publicKey?: number, secretKey?: number, signature?: number, seed?: number }
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array, secretKey: Uint8Array }
  getPublicKey: (secretKey: Uint8Array) => Uint8Array
  sign: (message: Uint8Array, secretKey: Uint8Array, options?: { context?: Uint8Array }) => Uint8Array
  verify: (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, options?: { context?: Uint8Array }) => boolean
}
interface Kem {
  lengths: { publicKey?: number, secretKey?: number, cipherText?: number, seed?: number }
  keygen: (seed?: Uint8Array) => { publicKey: Uint8Array, secretKey: Uint8Array }
  getPublicKey: (secretKey: Uint8Array) => Uint8Array
  encapsulate: (publicKey: Uint8Array) => { sharedSecret: Uint8Array, cipherText: Uint8Array }
  decapsulate: (cipherText: Uint8Array, secretKey: Uint8Array) => Uint8Array
}

/** `oid` is the arc under 2.16.840.1.101.3.4 (NIST's algorithms). */
export const ML_DSA = {
  'ml-dsa-44': { oid: '3.17', algorithm: ml_dsa44 as unknown as Signer, name: 'ML-DSA-44' },
  'ml-dsa-65': { oid: '3.18', algorithm: ml_dsa65 as unknown as Signer, name: 'ML-DSA-65' },
  'ml-dsa-87': { oid: '3.19', algorithm: ml_dsa87 as unknown as Signer, name: 'ML-DSA-87' }
} as const

export const ML_KEM = {
  'ml-kem-512': { oid: '4.1', algorithm: ml_kem512 as unknown as Kem, name: 'ML-KEM-512' },
  'ml-kem-768': { oid: '4.2', algorithm: ml_kem768 as unknown as Kem, name: 'ML-KEM-768' },
  'ml-kem-1024': { oid: '4.3', algorithm: ml_kem1024 as unknown as Kem, name: 'ML-KEM-1024' }
} as const

export const SLH_DSA = {
  'slh-dsa-sha2-128s': { oid: '3.20', algorithm: slh_dsa_sha2_128s as unknown as Signer },
  'slh-dsa-sha2-128f': { oid: '3.21', algorithm: slh_dsa_sha2_128f as unknown as Signer },
  'slh-dsa-sha2-192s': { oid: '3.22', algorithm: slh_dsa_sha2_192s as unknown as Signer },
  'slh-dsa-sha2-192f': { oid: '3.23', algorithm: slh_dsa_sha2_192f as unknown as Signer },
  'slh-dsa-sha2-256s': { oid: '3.24', algorithm: slh_dsa_sha2_256s as unknown as Signer },
  'slh-dsa-sha2-256f': { oid: '3.25', algorithm: slh_dsa_sha2_256f as unknown as Signer },
  'slh-dsa-shake-128s': { oid: '3.26', algorithm: slh_dsa_shake_128s as unknown as Signer },
  'slh-dsa-shake-128f': { oid: '3.27', algorithm: slh_dsa_shake_128f as unknown as Signer },
  'slh-dsa-shake-192s': { oid: '3.28', algorithm: slh_dsa_shake_192s as unknown as Signer },
  'slh-dsa-shake-192f': { oid: '3.29', algorithm: slh_dsa_shake_192f as unknown as Signer },
  'slh-dsa-shake-256s': { oid: '3.30', algorithm: slh_dsa_shake_256s as unknown as Signer },
  'slh-dsa-shake-256f': { oid: '3.31', algorithm: slh_dsa_shake_256f as unknown as Signer }
} as const

export type MlDsaKind = keyof typeof ML_DSA
export type MlKemKind = keyof typeof ML_KEM
export type SlhDsaKind = keyof typeof SLH_DSA
export type PqKind = MlDsaKind | MlKemKind | SlhDsaKind

export const isMlDsa = (kind: string): kind is MlDsaKind => Object.hasOwn(ML_DSA, kind)
export const isMlKem = (kind: string): kind is MlKemKind => Object.hasOwn(ML_KEM, kind)
export const isSlhDsa = (kind: string): kind is SlhDsaKind => Object.hasOwn(SLH_DSA, kind)
export const isPqKind = (kind: string): kind is PqKind => isMlDsa(kind) || isMlKem(kind) || isSlhDsa(kind)

export const pqParameters = (kind: PqKind): { oid: string, algorithm: Signer | Kem } =>
  isMlDsa(kind) ? ML_DSA[kind] : isMlKem(kind) ? ML_KEM[kind] : SLH_DSA[kind]

/** The length of the seed an ML-DSA or ML-KEM key grows from; SLH-DSA keys are kept expanded and have none. */
export const seedLength = (kind: PqKind): number => isMlDsa(kind) ? 32 : isMlKem(kind) ? 64 : 0

export const publicKeyLength = (kind: PqKind): number => pqParameters(kind).algorithm.lengths.publicKey!
export const secretKeyLength = (kind: PqKind): number => pqParameters(kind).algorithm.lengths.secretKey!

export interface PqMaterial { publicKey: Uint8Array, seed?: Uint8Array, expanded: Uint8Array }

/** The key pair `seed` grows into (ML-DSA, ML-KEM). */
export function pqFromSeed (kind: MlDsaKind | MlKemKind, seed: Uint8Array): PqMaterial {
  const { publicKey, secretKey } = pqParameters(kind).algorithm.keygen(seed)
  return { publicKey, seed: seed.slice(), expanded: secretKey }
}

export function pqGenerate (kind: PqKind): PqMaterial {
  if (!isSlhDsa(kind)) return pqFromSeed(kind, random(seedLength(kind)))
  const { publicKey, secretKey } = SLH_DSA[kind].algorithm.keygen()
  return { publicKey, expanded: secretKey }
}

/** The public key an expanded private key holds; throws for one that is not a key of `kind`. */
export const pqPublicKey = (kind: PqKind, expanded: Uint8Array): Uint8Array => pqParameters(kind).algorithm.getPublicKey(expanded)

export const signPq = (kind: MlDsaKind | SlhDsaKind, expanded: Uint8Array, data: Uint8Array, context?: Uint8Array): Uint8Array =>
  (pqParameters(kind).algorithm as Signer).sign(data, expanded, context === undefined ? {} : { context })

export function verifyPq (kind: MlDsaKind | SlhDsaKind, publicKey: Uint8Array, data: Uint8Array, signature: Uint8Array, context?: Uint8Array): boolean {
  try {
    return (pqParameters(kind).algorithm as Signer).verify(signature, data, publicKey, context === undefined ? {} : { context })
  } catch {
    return false
  }
}

/** The shared key and ciphertext, or `undefined` for a public key that is not one of `kind`. */
export function encapsulatePq (kind: MlKemKind, publicKey: Uint8Array): { sharedKey: Uint8Array, ciphertext: Uint8Array } | undefined {
  try {
    const { sharedSecret, cipherText } = ML_KEM[kind].algorithm.encapsulate(publicKey)
    return { sharedKey: sharedSecret, ciphertext: cipherText }
  } catch {
    return undefined
  }
}

/** The shared key, or `undefined` for a ciphertext of the wrong length. A wrong ciphertext of the right length gives a key too (ML-KEM's implicit rejection). */
export function decapsulatePq (kind: MlKemKind, expanded: Uint8Array, ciphertext: Uint8Array): Uint8Array | undefined {
  try {
    return ML_KEM[kind].algorithm.decapsulate(ciphertext, expanded)
  } catch {
    return undefined
  }
}
