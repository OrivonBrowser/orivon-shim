// `util.types.isKeyObject`, which `util` answers without importing `crypto`: `crypto`'s key objects carry a mark every
// copy of the package in a realm reads, and with no `crypto` loaded no `KeyObject` exists. As in Node the answer is a
// property read, so a Proxy of a key is one too, and an object that only has the prototype is not.

const KEY_OBJECT = Symbol.for('orivon.crypto.key-object')

/** Marks `key` as a `KeyObject`; nothing on it lists the mark. */
export function markKeyObject (key: object): void {
  // orivon:locked-global -- a mark on a `KeyObject` of the shim's `crypto`, never a page global
  Object.defineProperty(key, KEY_OBJECT, { value: true })
}

/** Node's `util.types.isKeyObject(value)`: whether `value` is a `KeyObject` `crypto` made. */
export function isKeyObject (value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as Record<symbol, unknown>)[KEY_OBJECT] === true
}
// Node's name for it, which a bundle would rename where `crypto`'s own `isKeyObject` is in it too.
Object.defineProperty(isKeyObject, 'name', { value: 'isKeyObject', configurable: true })

const READ_KEY = Symbol.for('orivon.crypto.key-object-of')

type KeyReader = (key: CryptoKey) => object

/** `crypto`'s `webcrypto` says how the material of its `CryptoKey`s is read, as a `KeyObject`. */
export function registerKeyReader (read: KeyReader): void {
  ;(globalThis as unknown as Record<symbol, KeyReader | undefined>)[READ_KEY] = read
}

/** The `KeyObject` of `key`, or `undefined` where no `crypto` that made it can read it. */
export function keyObjectOf (key: CryptoKey): object | undefined {
  try { return (globalThis as unknown as Record<symbol, KeyReader | undefined>)[READ_KEY]?.(key) } catch { return undefined }
}

const REVIVE_KEY = Symbol.for('orivon.crypto.revive-key')

/** Makes the `KeyObject` over the bytes a key crossed a channel as (`../worker/key-transfer.ts`). */
export type KeyReviver = (type: 'secret' | 'public' | 'private', bytes: Uint8Array) => object

type Holder = Record<symbol, KeyReviver | undefined>

/** `crypto`'s key objects say how one is made; the copy loaded last is the one a key arriving in this realm comes from. */
export function registerKeyReviver (revive: KeyReviver): void {
  ;(globalThis as unknown as Holder)[REVIVE_KEY] = revive
}

export function keyReviver (): KeyReviver | undefined {
  return (globalThis as unknown as Holder)[REVIVE_KEY]
}
