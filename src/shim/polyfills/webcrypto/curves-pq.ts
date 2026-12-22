// Ed448, X448, ML-DSA and ML-KEM for `crypto.subtle`, as Node 24.11.1 takes them: importing this file files them in the
// registry. A key record's `material` is the `AsymmetricKey` of crypto-key-encoding.ts, the one a `KeyObject` of the same
// key holds. SLH-DSA has no `crypto.subtle` form in Node, only `KeyObject`s. Not constant-time.

import { Buffer } from 'buffer'
import { codedError } from '../../node-errors.js'
import {
  type AsymmetricKey, type OkpKey, decodeAsymmetricDer, encodeJwk, encodePkcs8, encodeSpki, hasPrivatePart, publicPart
} from '../crypto-key-encoding.js'
import {
  CURVE448, type Curve448, ML_DSA, ML_KEM, type MlDsaKind, type MlKemKind, curve448PublicKey, curve448Seed, decapsulatePq,
  encapsulatePq, isMlDsa, isMlKem, pqFromSeed, pqGenerate, publicKeyLength, seedLength, signEd448, signPq, verifyEd448,
  verifyPq, x448Secret
} from '../crypto-pq-algorithms.js'
import { type PqKey, encodePqPkcs8, pqFromPublic } from '../crypto-pq-encoding.js'
import { firstElement } from './der.js'
import { dataError, invalidAccessError, notSupportedError, operationError, syntaxError } from './errors.js'
import { type AlgorithmImplementation, type KeyRecord, type NormalizedAlgorithm, type ShimKeyFormat, registerAlgorithm } from './registry.js'
import { checkUsages } from './usages.js'

type Kind = Curve448 | MlDsaKind | MlKemKind

interface Profile {
  name: string
  kind: Kind
  /** The usages of each half. */
  publicUsages: readonly KeyUsage[]
  privateUsages: readonly KeyUsage[]
  /** The JWK `use` a key of this algorithm may carry. */
  use?: 'sig' | 'enc'
}

const FAILED = 'The operation failed for an operation-specific reason'
const EMPTY_PRIVATE = 'Usages cannot be empty when importing a private key.'

const bytes = (value: unknown): Uint8Array | undefined => value instanceof Uint8Array ? value : undefined
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])

function record (profile: Profile, key: AsymmetricKey, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  const type = hasPrivatePart(key) ? 'private' : 'public'
  return { type, algorithm: { name: profile.name }, extractable, usages, material: key }
}

const material = (key: KeyRecord): AsymmetricKey => key.material as AsymmetricKey

const usagesFor = (profile: Profile, usages: readonly KeyUsage[], isPublic: boolean): KeyUsage[] =>
  checkUsages(usages, isPublic ? profile.publicUsages : profile.privateUsages, `Unsupported key usage for a ${profile.name} key`)

function privateFromSeed (profile: Profile, seed: Uint8Array): AsymmetricKey {
  if (profile.kind === 'ed448' || profile.kind === 'x448') {
    return { kind: profile.kind, publicKey: curve448PublicKey(profile.kind, seed), seed }
  }
  return { kind: profile.kind, ...pqFromSeed(profile.kind, seed) }
}

function publicFromRaw (profile: Profile, raw: Uint8Array): AsymmetricKey {
  if (profile.kind === 'ed448' || profile.kind === 'x448') {
    const length = CURVE448[profile.kind]
    if (raw.length !== length) throw dataError(`${profile.name} raw keys must be exactly ${length}-bytes`)
    return { kind: profile.kind, publicKey: raw }
  }
  if (raw.length !== publicKeyLength(profile.kind)) throw dataError('Invalid keyData')
  return pqFromPublic(profile.kind, raw)
}

function generate (profile: Profile): AsymmetricKey {
  if (profile.kind === 'ed448' || profile.kind === 'x448') return privateFromSeed(profile, curve448Seed(profile.kind))
  return { kind: profile.kind, ...pqGenerate(profile.kind) }
}

function generateKey (profile: Profile, extractable: boolean, usages: readonly KeyUsage[]): { publicKey: KeyRecord, privateKey: KeyRecord } {
  const all = [...profile.publicUsages, ...profile.privateUsages]
  const asked = checkUsages(usages, all, `Unsupported key usage for an ${profile.name} key`)
  const mine = (allowed: readonly KeyUsage[]): KeyUsage[] => asked.filter((usage) => allowed.includes(usage))
  const privateUsages = mine(profile.privateUsages)
  if (privateUsages.length === 0) throw syntaxError('Usages cannot be empty when creating a key.')
  const key = generate(profile)
  return { publicKey: record(profile, publicPart(key), true, mine(profile.publicUsages)), privateKey: record(profile, key, extractable, privateUsages) }
}

function fromDer (profile: Profile, der: Uint8Array, wantPrivate: boolean): AsymmetricKey {
  let key: AsymmetricKey
  try {
    const decoded = decodeAsymmetricDer(firstElement(der))
    if (!('key' in decoded) || hasPrivatePart(decoded.key) !== wantPrivate || (!wantPrivate && decoded.form !== 'spki')) throw new Error('der type')
    key = decoded.key
  } catch (error) {
    throw dataError('Invalid keyData', error)
  }
  if (key.kind !== profile.kind) throw dataError('Invalid key type')
  return key
}

/** Node's `validateKeyOps`: a repeated operation is refused, and every usage asked for must be among them. */
function checkKeyOps (keyOps: unknown, usages: readonly KeyUsage[]): void {
  if (keyOps === undefined) return
  if (!Array.isArray(keyOps)) throw dataError('Invalid keyData')
  const known = ['sign', 'verify', 'encrypt', 'decrypt', 'wrapKey', 'unwrapKey', 'deriveKey', 'deriveBits', 'encapsulateKey', 'encapsulateBits', 'decapsulateKey', 'decapsulateBits']
  const seen = keyOps.filter((op) => known.includes(op as string))
  if (new Set(seen).size !== seen.length) throw dataError('Duplicate key operation')
  if (usages.some((usage) => !keyOps.includes(usage))) throw dataError('Key operations and usage mismatch')
}

function fromJwk (profile: Profile, jwk: JsonWebKey & Record<string, unknown>, extractable: boolean, usages: readonly KeyUsage[]): { key: AsymmetricKey, usages: KeyUsage[] } {
  const curve = profile.kind === 'ed448' || profile.kind === 'x448'
  if (!jwk.kty) throw dataError('Invalid keyData')
  if (jwk.kty !== (curve ? 'OKP' : 'AKP')) throw dataError('Invalid JWK "kty" Parameter')
  if (curve && jwk.crv !== profile.name) throw dataError('JWK "crv" Parameter and algorithm name mismatch')
  if (!curve && jwk['alg'] !== profile.name) throw dataError('JWK "alg" Parameter and algorithm name mismatch')
  const privateMember = curve ? jwk.d : jwk['priv']
  const publicMember = curve ? jwk.x : jwk['pub']
  const isPublic = privateMember === undefined
  if (usages.length > 0 && jwk.use !== undefined && jwk.use !== profile.use) throw dataError('Invalid JWK "use" Parameter')
  checkKeyOps(jwk.key_ops, usages)
  if (jwk.ext === false && extractable) throw dataError('JWK "ext" Parameter and extractable mismatch')
  if (profile.kind === 'ed448' && jwk.alg !== undefined && jwk.alg !== 'Ed448' && jwk.alg !== 'EdDSA') throw dataError('JWK "alg" does not match the requested algorithm')
  if (!isPublic && typeof publicMember !== 'string') throw dataError('Invalid JWK')
  const granted = usagesFor(profile, usages, isPublic)
  try {
    const publicKey = new Uint8Array(Buffer.from(publicMember as string, 'base64'))
    const publicHalf = publicFromRaw(profile, publicKey) as OkpKey | PqKey
    if (isPublic) return { key: publicHalf, usages: granted }
    const secret = new Uint8Array(Buffer.from(privateMember as string, 'base64'))
    if (secret.length !== (curve ? CURVE448[profile.kind as Curve448] : seedLength(profile.kind as MlDsaKind))) throw new Error('private length')
    const key = privateFromSeed(profile, secret) as OkpKey | PqKey
    if (!same(key.publicKey, publicKey)) throw new Error('the two halves differ')
    return { key, usages: granted }
  } catch (error) {
    throw dataError('Invalid keyData', error)
  }
}

function importKey (profile: Profile, format: ShimKeyFormat, data: Uint8Array | JsonWebKey, extractable: boolean, usages: readonly KeyUsage[]): KeyRecord {
  const curve = profile.kind === 'ed448' || profile.kind === 'x448'
  const unable = (): DOMException => notSupportedError(`Unable to import ${profile.name} using ${format} format`)
  let key: AsymmetricKey
  let granted: KeyUsage[]
  switch (format) {
    case 'spki': case 'pkcs8':
      granted = usagesFor(profile, usages, format === 'spki')
      key = fromDer(profile, data as Uint8Array, format === 'pkcs8')
      break
    case 'jwk': {
      if (isMlKem(profile.kind)) throw unable()
      const read = fromJwk(profile, data as JsonWebKey & Record<string, unknown>, extractable, usages)
      key = read.key
      granted = read.usages
      break
    }
    case 'raw': case 'raw-public':
      if (format === 'raw' && !curve) throw unable()
      granted = usagesFor(profile, usages, true)
      key = publicFromRaw(profile, (data as Uint8Array).slice())
      break
    case 'raw-seed': {
      if (curve) throw unable()
      granted = usagesFor(profile, usages, false)
      const seed = data as Uint8Array
      if (seed.length !== seedLength(profile.kind as MlDsaKind)) throw dataError('Invalid keyData')
      key = privateFromSeed(profile, seed.slice())
      break
    }
    default:
      throw unable()
  }
  if (hasPrivatePart(key) && granted.length === 0) throw syntaxError(EMPTY_PRIVATE)
  return record(profile, key, extractable, granted)
}

/** What an export that needs the seed of a key read without it fails with, `cause` and all. */
const noSeed = (): DOMException => operationError(FAILED, codedError(Error, 'ERR_CRYPTO_OPERATION_FAILED', 'Failed to get raw seed'))

function exportKey (profile: Profile, format: ShimKeyFormat, key: KeyRecord): Uint8Array | JsonWebKey {
  const held = material(key)
  const unable = (): DOMException => notSupportedError(`Unable to export ${profile.name} ${key.type} key using ${format} format`)
  const curve = held as OkpKey
  const ml = held as PqKey
  const isCurve = profile.kind === 'ed448' || profile.kind === 'x448'
  const isPrivate = key.type === 'private'
  switch (format) {
    case 'spki':
      if (isPrivate) throw unable()
      return encodeSpki(held)
    case 'pkcs8':
      if (!isPrivate) throw unable()
      if (isCurve) return encodePkcs8(held)
      if (ml.seed === undefined) throw noSeed()
      return encodePqPkcs8(ml, 'seed')
    case 'jwk': {
      if (isMlKem(profile.kind)) throw unable()
      const jwk = encodeJwk(held)
      if (jwk === undefined) throw operationError(FAILED)
      const alg = profile.kind === 'ed448' ? { alg: 'Ed448' } : {}
      return { key_ops: [...key.usages], ext: key.extractable, ...alg, ...jwk }
    }
    case 'raw': case 'raw-public':
      if (isPrivate || (format === 'raw' && !isCurve)) throw unable()
      return (isCurve ? curve.publicKey : ml.publicKey).slice()
    case 'raw-seed':
      if (!isPrivate || isCurve) throw unable()
      if (ml.seed === undefined) throw noSeed()
      return ml.seed.slice()
    default:
      throw unable()
  }
}

function getPublicKey (profile: Profile, key: KeyRecord, usages: readonly KeyUsage[]): KeyRecord {
  if (key.type !== 'private') throw invalidAccessError('key must be a private key')
  return record(profile, publicPart(material(key)), true, usagesFor(profile, usages, true))
}

/** The `context` of a signature: up to 255 bytes. */
function contextOf (algorithm: NormalizedAlgorithm): Uint8Array | undefined {
  const context = bytes(algorithm['context'])
  if (context !== undefined && context.length > 255) {
    throw operationError(FAILED, codedError(RangeError, 'ERR_OUT_OF_RANGE', 'context string must be at most 255 bytes'))
  }
  return context
}

function requireType (key: KeyRecord, type: 'public' | 'private'): void {
  if (key.type !== type) throw invalidAccessError(`Key must be a ${type} key`)
}

function signer (profile: Profile): AlgorithmImplementation {
  return {
    sign: (algorithm, key, data) => {
      requireType(key, 'private')
      const context = contextOf(algorithm)
      const held = material(key)
      return profile.kind === 'ed448' ? signEd448((held as OkpKey).seed!, data, context) : signPq(profile.kind as MlDsaKind, (held as PqKey).expanded!, data, context)
    },
    verify: (algorithm, key, signature, data) => {
      requireType(key, 'public')
      const context = contextOf(algorithm)
      const { publicKey } = material(key) as OkpKey | PqKey
      return profile.kind === 'ed448' ? verifyEd448(publicKey, data, signature, context) : verifyPq(profile.kind as MlDsaKind, publicKey, data, signature, context)
    }
  }
}

/** `bits` cut to `length` bits, as Node cuts a derived secret: whole bytes, the last one masked. */
function cut (bits: Uint8Array, length: number | null): Uint8Array {
  if (length === null) return bits
  const size = Math.ceil(length / 8)
  if (size > bits.length) throw operationError('derived bit length is too small')
  const out = bits.slice(0, size)
  if (length % 8 !== 0) out[size - 1] = out[size - 1]! & (0xff << (8 - length % 8))
  return out
}

const agreement: AlgorithmImplementation = {
  deriveBits: (algorithm, key, length) => {
    // `public` is the other side's key, as the record the wrapper holds for that CryptoKey.
    const other = algorithm['public'] as KeyRecord
    if (key.type !== 'private') throw invalidAccessError('baseKey must be a private key')
    if (other.algorithm.name !== 'X448') throw invalidAccessError('The public and private keys must be of the same type')
    const secret = x448Secret((material(key) as OkpKey).seed!, (material(other) as OkpKey).publicKey)
    if (secret === undefined) throw operationError(FAILED)
    return cut(secret, length)
  },
  supports: (operation, algorithm) => operation !== 'deriveBits' || algorithm['public'] !== undefined
}

function kem (profile: Profile): AlgorithmImplementation {
  const kind = profile.kind as MlKemKind
  return {
    encapsulateBits: (_algorithm, key) => {
      requireType(key, 'public')
      const made = encapsulatePq(kind, (material(key) as PqKey).publicKey)
      if (made === undefined) throw operationError(FAILED)
      return made
    },
    decapsulateBits: (_algorithm, key, ciphertext) => {
      requireType(key, 'private')
      const shared = decapsulatePq(kind, (material(key) as PqKey).expanded!, ciphertext)
      if (shared === undefined) throw operationError(FAILED)
      return shared
    }
  }
}

const SIGNING = { publicUsages: ['verify'], privateUsages: ['sign'], use: 'sig' } as const
const ENCAPSULATING = { publicUsages: ['encapsulateKey', 'encapsulateBits'] as string[] as KeyUsage[], privateUsages: ['decapsulateKey', 'decapsulateBits'] as string[] as KeyUsage[] }

const PROFILES: Profile[] = [
  { name: 'Ed448', kind: 'ed448', ...SIGNING },
  { name: 'X448', kind: 'x448', publicUsages: [], privateUsages: ['deriveKey', 'deriveBits'], use: 'enc' },
  ...Object.keys(ML_DSA).filter(isMlDsa).map((kind) => ({ name: ML_DSA[kind].name, kind, ...SIGNING })),
  ...Object.keys(ML_KEM).filter(isMlKem).map((kind) => ({ name: ML_KEM[kind].name, kind, ...ENCAPSULATING }))
]

for (const profile of PROFILES) {
  const members = profile.kind === 'x448' ? agreement : isMlKem(profile.kind) ? kem(profile) : signer(profile)
  registerAlgorithm(profile.name, {
    ...members,
    generateKey: (_algorithm, extractable, usages) => generateKey(profile, extractable, usages),
    importKey: (format, data, _algorithm, extractable, usages) => importKey(profile, format, data, extractable, usages),
    exportKey: (format, key) => exportKey(profile, format, key),
    getPublicKey: (key, usages) => getPublicKey(profile, key, usages)
  })
}
