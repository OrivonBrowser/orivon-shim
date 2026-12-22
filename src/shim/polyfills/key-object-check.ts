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
