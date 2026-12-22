// The keys this folder holds. A key of an algorithm computed here is a `CryptoKey` of its own, with its record
// in a table; a key of the platform stays the platform's, and what this folder knows of its material is filed
// beside it, so `KeyObject.from` and `getPublicKey`, which Node answers for every key, can be answered at once.

import type { AlgorithmImplementation, KeyRecord, NormalizedAlgorithm, ShimKeyFormat } from './registry.js'

/** Key bytes in a format both `importKey` and `createPrivateKey` read. */
export interface Material {
  readonly format: ShimKeyFormat
  readonly data: Uint8Array | JsonWebKey
}

export interface ShimEntry {
  readonly record: KeyRecord
  readonly implementation: AlgorithmImplementation | undefined
  /** A key `toCryptoKey` made of a platform algorithm: imported into the platform at its first use. */
  readonly pending?: { readonly material: Material, readonly algorithm: NormalizedAlgorithm, key?: Promise<CryptoKey> }
}

const entries = new WeakMap<CryptoKey, ShimEntry>()
const materials = new WeakMap<CryptoKey, Material>()

export const shimEntry = (key: CryptoKey): ShimEntry | undefined => entries.get(key)
export const materialOf = (key: CryptoKey): Material | undefined => materials.get(key)
export const rememberMaterial = (key: CryptoKey, material: Material): void => { materials.set(key, material) }

function describe (algorithm: NormalizedAlgorithm): KeyAlgorithm {
  const out: Record<string, unknown> = { ...algorithm }
  if (out.hash !== undefined) out.hash = { ...(out.hash as object) }
  return out as unknown as KeyAlgorithm
}

const views = new WeakMap<object, { algorithm?: KeyAlgorithm, usages?: KeyUsage[] }>()

const recordOf = (key: object): KeyRecord => (entries.get(key as CryptoKey) as ShimEntry).record

function viewOf (key: object): { algorithm?: KeyAlgorithm, usages?: KeyUsage[] } {
  let view = views.get(key)
  if (view === undefined) views.set(key, view = {})
  return view
}

/** What an app holds of a key computed here: Node's four getters, over an entry it cannot reach. */
class ShimCryptoKey {
  get type (): KeyType { return recordOf(this).type }
  get extractable (): boolean { return recordOf(this).extractable }
  get algorithm (): KeyAlgorithm { return (viewOf(this).algorithm ??= describe(recordOf(this).algorithm)) }
  get usages (): KeyUsage[] { return (viewOf(this).usages ??= [...recordOf(this).usages]) }
}

// `instanceof CryptoKey`, the tag and the name an app reads are the platform class's.
if (typeof CryptoKey !== 'undefined') {
  Object.setPrototypeOf(ShimCryptoKey.prototype, CryptoKey.prototype)
  ShimCryptoKey.prototype.constructor = CryptoKey
}

/**
 * A proxy, which structured clone refuses with a `DataCloneError`: an ordinary object would be copied into
 * IndexedDB or a message as `{}`, and the key lost without a word.
 */
export function shimKey (entry: ShimEntry): CryptoKey {
  const key = new Proxy(new ShimCryptoKey(), {}) as unknown as CryptoKey
  entries.set(key, entry)
  return key
}

export const isShimKey = (value: unknown): boolean => entries.has(value as CryptoKey)
