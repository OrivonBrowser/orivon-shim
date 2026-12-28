// A `crypto.KeyObject` across a web channel, whose structured clone would give `{}`: its material lives in a table of the
// realm that made it. On the wire a key is a plain object under `WIRE` holding the material as bytes (a secret key's own,
// a public key as SPKI, a private one as PKCS#8), which the `crypto` of the realm it reaches makes a key of again.
// A realm with no `crypto` loaded keeps the plain object, so posting it on carries it whole.

import { isKeyObject, keyReviver } from '../polyfills/key-object-check.js'
import { asWire, escaped, mapDeep, unescaped } from './deep-map.js'

const WIRE = 'orivon:key-object'

type KeyType = 'secret' | 'public' | 'private'
interface Wire { readonly type: KeyType, readonly bytes: Uint8Array }

interface Exportable {
  readonly type: KeyType
  export: (options?: { type: string, format: 'der' }) => Uint8Array
}

/** One wire object for each key, so a message that holds a key twice arrives with one key held twice, as Node's does. */
const packed = new WeakMap<object, Record<typeof WIRE, Wire>>()

/** The wire object a `KeyObject` travels as; any other value unchanged. */
export function carriedKey (item: unknown): unknown {
  if (!isKeyObject(item)) return item
  const key = item as Exportable
  let wire = packed.get(key)
  if (wire === undefined) {
    const exported = key.type === 'secret' ? key.export() : key.export({ type: key.type === 'public' ? 'spki' : 'pkcs8', format: 'der' })
    // A copy of just these bytes: a view into a larger buffer would be cloned with all of it.
    wire = asWire({ [WIRE]: { type: key.type, bytes: new Uint8Array(exported) } })
    packed.set(key, wire)
  }
  return wire
}

const made = new WeakMap<object, object>()

/** The `KeyObject` a received wire object stands for; any other value unchanged. */
export function receivedKey (item: unknown): unknown {
  if (typeof item !== 'object' || item === null || !Object.prototype.hasOwnProperty.call(item, WIRE)) return item
  const wire = (item as Record<typeof WIRE, Wire | null>)[WIRE]
  const revive = keyReviver()
  if (wire === null || typeof wire !== 'object' || !(wire.bytes instanceof Uint8Array)) return item
  // With no `crypto` loaded it stays as it came, and posting it on carries the key.
  if (revive === undefined) return asWire(item)
  let key = made.get(item)
  if (key === undefined) {
    key = revive(wire.type, wire.bytes)
    made.set(item, key)
  }
  return key
}

/** `message` with every key in it, at any depth, as the wire object it travels as. */
export function withCarriedKeys (message: unknown): unknown {
  return mapDeep(message, carriedKey, escaped)
}

/** Puts the keys back into a received `MessageEvent`, for the listeners that run after this one. */
export function reviveEventKeys (event: Event): void {
  const data = (event as MessageEvent).data as unknown
  const revived = mapDeep(data, receivedKey, unescaped)
  if (revived !== data) Object.defineProperty(event, 'data', { value: revived, configurable: true })
}
