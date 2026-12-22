// The algorithms this folder computes itself: what Node's `crypto.subtle` takes and the platform's does not.
//
// `registerAlgorithm` files an implementation under its name. The wrapper (subtle.ts) asks here first and
// hands every other name to the platform. An implementation sees key records, never a `CryptoKey`: the
// wrapper makes the `CryptoKey` and keeps the record in a table of its own, so `material` is not reachable
// from the object an app holds.

export type SubtleOperation =
  | 'digest' | 'generateKey' | 'importKey' | 'exportKey' | 'sign' | 'verify' | 'encrypt' | 'decrypt'
  | 'deriveBits' | 'encapsulateBits' | 'decapsulateBits' | 'getPublicKey'

export type ShimKeyType = 'secret' | 'public' | 'private'

/** An algorithm dictionary as an implementation gets it: the registered name in its own case, every
 * `BufferSource` member copied into a `Uint8Array`, and `public`, the other party's key of a derivation, as
 * its `KeyRecord`. */
export type NormalizedAlgorithm = { readonly name: string } & Readonly<Record<string, unknown>>

export interface KeyRecord {
  readonly type: ShimKeyType
  /** What `CryptoKey.algorithm` reads: `{ name }`, with `length` or `hash` where Node's has them. */
  readonly algorithm: NormalizedAlgorithm
  readonly extractable: boolean
  readonly usages: readonly KeyUsage[]
  /** The implementation's own. A secret key's is its bytes, a `Uint8Array`. */
  readonly material: unknown
}

export interface KeyPairRecords { readonly publicKey: KeyRecord, readonly privateKey: KeyRecord }

/** Node's format names: `raw`, `raw-public`, `raw-secret`, `raw-seed`, `raw-private`, `spki`, `pkcs8`, `jwk`. */
export type ShimKeyFormat = 'raw' | 'raw-public' | 'raw-private' | 'raw-secret' | 'raw-seed' | 'spki' | 'pkcs8' | 'jwk'

type Awaitable<T> = T | Promise<T>

/**
 * One algorithm. Every member is optional: an absent one is Node's `NotSupportedError` for that operation.
 * `importKey` and `exportKey` answer at once: `KeyObject.from` and `toCryptoKey` cannot wait.
 * The wrapper has already checked the argument types, that a key is of this algorithm and has the usage, and
 * that an exported key is extractable. The implementation checks the algorithm's parameters, the usages a new
 * key asks for (`checkUsages`), the key's type and the data, and throws from errors.ts.
 */
export interface AlgorithmImplementation {
  digest?: (algorithm: NormalizedAlgorithm, data: Uint8Array) => Awaitable<Uint8Array>
  generateKey?: (algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]) => Awaitable<KeyRecord | KeyPairRecords>
  /** `keyData` is a `JsonWebKey` object for `jwk` and a copy of the bytes for every other format. */
  importKey?: (format: ShimKeyFormat, keyData: Uint8Array | JsonWebKey, algorithm: NormalizedAlgorithm, extractable: boolean, usages: readonly KeyUsage[]) => Awaitable<KeyRecord>
  exportKey?: (format: ShimKeyFormat, key: KeyRecord) => Awaitable<Uint8Array | JsonWebKey>
  sign?: (algorithm: NormalizedAlgorithm, key: KeyRecord, data: Uint8Array) => Awaitable<Uint8Array>
  verify?: (algorithm: NormalizedAlgorithm, key: KeyRecord, signature: Uint8Array, data: Uint8Array) => Awaitable<boolean>
  encrypt?: (algorithm: NormalizedAlgorithm, key: KeyRecord, data: Uint8Array) => Awaitable<Uint8Array>
  decrypt?: (algorithm: NormalizedAlgorithm, key: KeyRecord, data: Uint8Array) => Awaitable<Uint8Array>
  /** `length` is in bits, `null` when the caller gave none. */
  deriveBits?: (algorithm: NormalizedAlgorithm, key: KeyRecord, length: number | null) => Awaitable<Uint8Array>
  encapsulateBits?: (algorithm: NormalizedAlgorithm, key: KeyRecord) => Awaitable<{ sharedKey: Uint8Array, ciphertext: Uint8Array }>
  decapsulateBits?: (algorithm: NormalizedAlgorithm, key: KeyRecord, ciphertext: Uint8Array) => Awaitable<Uint8Array>
  /** The public half of a private key, with the usages asked for. */
  getPublicKey?: (key: KeyRecord, usages: readonly KeyUsage[]) => Awaitable<KeyRecord>
  /** Whether `SubtleCrypto.supports` answers true for these parameters. Absent: true for every member present. */
  supports?: (operation: SubtleOperation, algorithm: NormalizedAlgorithm) => boolean
  /** The bits `deriveKey` and `encapsulateKey` take for a key of this algorithm, `null` for all there are. */
  keyLength?: (algorithm: NormalizedAlgorithm) => number | null
}

const algorithms = new Map<string, { readonly name: string, readonly implementation: AlgorithmImplementation }>()

/** Files an implementation under `name`, in the case Node writes it. Names are matched ignoring case. */
export function registerAlgorithm (name: string, implementation: AlgorithmImplementation): void {
  algorithms.set(name.toLowerCase(), { name, implementation })
}

export function findAlgorithm (name: string): { readonly name: string, readonly implementation: AlgorithmImplementation } | undefined {
  return algorithms.get(name.toLowerCase())
}
