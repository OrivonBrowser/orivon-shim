// A value with a function applied to every object inside it, the way a structured clone enters one: plain objects,
// arrays, `Map` and `Set` are walked to the bottom, and anything else (a `Date`, a `Blob`, a typed array, a
// `WebAssembly.Memory`) is a leaf. Cycles and shared references survive the copy, and a value with nothing to
// convert comes back as the very same object. A leaf module: `node-port.ts` converts the ports of a message with it,
// and `deep-ports.ts` re-exports it for `workerData`.

/** Whether `item` is the shim's `MessagePort`, or stands for one (`node-port.ts` files both under this symbol): a port travels as itself, never copied as the record it looks like. */
function isShimPort (item: object): boolean {
  const registry = (globalThis as Record<symbol, { readonly ports: WeakSet<object>, readonly standIns: WeakMap<object, unknown> } | undefined>)[Symbol.for('orivon.node-message-port.registry')]
  return registry !== undefined && (registry.ports.has(item) || registry.standIns.has(item))
}

/** Whether a structured clone would enter `item` for the values inside it. */
function enterable (item: unknown): item is object {
  if (typeof item !== 'object' || item === null || isShimPort(item)) return false
  return Array.isArray(item) || item instanceof Map || item instanceof Set || Object.prototype.toString.call(item) === '[object Object]'
}

/** Whether `convert` changes anything reachable from `value`; it is asked about objects only. */
function changes (value: unknown, convert: (item: unknown) => unknown, seen: Set<unknown>): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (convert(value) !== value) return true
  if (!enterable(value) || seen.has(value)) return false
  seen.add(value)
  if (Array.isArray(value)) return value.some((item) => changes(item, convert, seen))
  if (value instanceof Map) return [...value.keys(), ...value.values()].some((item) => changes(item, convert, seen))
  if (value instanceof Set) return [...value].some((item) => changes(item, convert, seen))
  return Object.values(value).some((item) => changes(item, convert, seen))
}

/** `value` with `convert` applied to every object reachable through plain objects, arrays, Maps and Sets (and to `value` itself). */
export function mapDeep (value: unknown, convert: (item: unknown) => unknown): unknown {
  if (!changes(value, convert, new Set())) return value
  const copies = new Map<object, unknown>()
  const copy = (item: unknown): unknown => {
    if (typeof item !== 'object' || item === null) return item
    const converted = convert(item)
    if (converted !== item || !enterable(item)) return converted
    if (copies.has(item)) return copies.get(item)
    if (item instanceof Map) {
      const made = new Map<unknown, unknown>()
      copies.set(item, made)
      for (const [key, inner] of item) made.set(copy(key), copy(inner))
      return made
    }
    if (item instanceof Set) {
      const made = new Set<unknown>()
      copies.set(item, made)
      for (const inner of item) made.add(copy(inner))
      return made
    }
    if (Array.isArray(item)) {
      const made = new Array<unknown>(item.length)
      copies.set(item, made)
      for (let at = 0; at < item.length; at++) if (at in item) made[at] = copy(item[at])
      return made
    }
    const made: Record<string, unknown> = {}
    copies.set(item, made)
    for (const key of Object.keys(item)) made[key] = copy((item as Record<string, unknown>)[key])
    return made
  }
  return copy(value)
}
