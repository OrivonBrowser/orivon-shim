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

/** What the checks of this folder read of a key: what it was made with, which no script in the page can change. */
export interface KeyFacts {
  readonly type: KeyType
  readonly extractable: boolean
  readonly usages: readonly KeyUsage[]
  readonly algorithm: NormalizedAlgorithm
}

// The platform's getters, taken when the module loads: a key's own properties and the prototype can be redefined
// afterwards, and the `usages` array and `algorithm` object a getter gives are the page's to change.
const platformGetter = <T>(name: string): ((key: CryptoKey) => T) => {
  const get = typeof CryptoKey === 'undefined' ? undefined : Object.getOwnPropertyDescriptor(CryptoKey.prototype, name)?.get
  const call = Function.prototype.call.bind(Function.prototype.call) as (get: unknown, key: CryptoKey) => T
  return (key) => get === undefined ? (key as unknown as Record<string, T>)[name] as T : call(get, key)
}
const typeOf = platformGetter<KeyType>('type')
const extractableOf = platformGetter<boolean>('extractable')
const usagesOf = platformGetter<KeyUsage[]>('usages')
const algorithmOf = platformGetter<Record<string, unknown>>('algorithm')

function copyAlgorithm (algorithm: object): NormalizedAlgorithm {
  const out: Record<string, unknown> = { ...algorithm }
  if (out.hash !== undefined) out.hash = { ...(out.hash as object) }
  if (out.publicExponent !== undefined) out.publicExponent = new Uint8Array(out.publicExponent as Uint8Array)
  return out as unknown as NormalizedAlgorithm
}

const readPlatform = (key: CryptoKey): KeyFacts => ({
  type: typeOf(key),
  extractable: extractableOf(key),
  usages: [...usagesOf(key)],
  algorithm: copyAlgorithm(algorithmOf(key))
})

const platformFacts = new WeakMap<CryptoKey, KeyFacts>()

/** Files the facts of a platform key this folder made, before the page holds it. */
export const rememberFacts = (key: CryptoKey): void => { platformFacts.set(key, readPlatform(key)) }

/**
 * A shim key's record, else what a platform key was made with. A key of the page's own `crypto.subtle` is read
 * through the saved getters; the platform holds it to its own `extractable` and `usages`.
 */
export const keyFacts = (key: CryptoKey): KeyFacts => entries.get(key)?.record ?? platformFacts.get(key) ?? readPlatform(key)

const includes = Function.prototype.call.bind(Array.prototype.includes) as (list: readonly string[], item: string) => boolean
export const hasUsage = (key: CryptoKey, usage: string): boolean => includes(keyFacts(key).usages, usage)

const entries = new WeakMap<CryptoKey, ShimEntry>()
const materials = new WeakMap<CryptoKey, Material>()

export const shimEntry = (key: CryptoKey): ShimEntry | undefined => entries.get(key)
export const materialOf = (key: CryptoKey): Material | undefined => materials.get(key)
export const rememberMaterial = (key: CryptoKey, material: Material): void => { materials.set(key, material) }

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
  get algorithm (): KeyAlgorithm { return (viewOf(this).algorithm ??= copyAlgorithm(recordOf(this).algorithm) as unknown as KeyAlgorithm) }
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
