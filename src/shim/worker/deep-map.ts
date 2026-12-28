// A value with a function applied to every object inside it, the way a structured clone enters one: plain objects,
// arrays, `Map` and `Set` are walked to the bottom, and anything else (a `Date`, a `Blob`, a typed array, a
// `WebAssembly.Memory`) is a leaf. Cycles and shared references survive the copy, and a value with nothing to
// convert comes back as the very same object. A leaf module: `node-port.ts` converts the ports of a message with it,
// and `deep-ports.ts` re-exports it for `workerData`.
//
// What this package puts into a message in place of a value (a signal, a key, a port with memory, a mailbox notice) is
// a plain object under a reserved key. An app's own object with such a key is renamed on the way out (`escaped`) and
// back on the way in (`unescaped`), so data is never taken for one of them. The package's own objects are marked
// (`asWire`) where a later walk on the way out meets them, and are left whole.

const RESERVED = /^~*orivon(:key-object|:abort-signal|\.mail|\.mail\.port)$/

/** Shared by every copy of this module in a realm, as a thread's runtime and the app's bundle each hold one. */
const wires = ((globalThis as Record<symbol, WeakSet<object> | undefined>)[Symbol.for('orivon.worker.wire-objects')] ??= new WeakSet())

/** Marks `made` as this package's own: no walk enters it. */
export function asWire<T extends object> (made: T): T {
  wires.add(made)
  return made
}

export const escaped = (key: string): string => RESERVED.test(key) ? `~${key}` : key
export const unescaped = (key: string): string => key.startsWith('~') && RESERVED.test(key) ? key.slice(1) : key
const same = (key: string): string => key

/** Whether `item` is the shim's `MessagePort`, or stands for one (`node-port.ts` files both under this symbol): a port travels as itself, never copied as the record it looks like. */
function isShimPort (item: object): boolean {
  const registry = (globalThis as Record<symbol, { readonly ports: WeakSet<object>, readonly standIns: WeakMap<object, unknown> } | undefined>)[Symbol.for('orivon.node-message-port.registry')]
  return registry !== undefined && (registry.ports.has(item) || registry.standIns.has(item))
}

/** Whether a structured clone would enter `item` for the values inside it. */
function enterable (item: unknown): item is object {
  if (typeof item !== 'object' || item === null || isShimPort(item) || wires.has(item)) return false
  return Array.isArray(item) || item instanceof Map || item instanceof Set || Object.prototype.toString.call(item) === '[object Object]'
}

// Both walks keep their own list of what is left: a message may be nested far deeper than a thread's stack goes. Each
// asks `convert` in the order a descent would, which is the order ports are wrapped in.

/** Whether `convert` or `rename` changes anything reachable from `value`; `convert` is asked about objects only. */
function changes (value: unknown, convert: (item: unknown) => unknown, rename: (key: string) => string): boolean {
  const seen = new Set<unknown>()
  const left: unknown[] = [value]
  while (left.length > 0) {
    const item = left.pop()
    if (typeof item !== 'object' || item === null) continue
    if (convert(item) !== item) return true
    if (!enterable(item) || seen.has(item)) continue
    seen.add(item)
    const inside: unknown[] = []
    if (item instanceof Map) for (const entry of [...item.keys(), ...item.values()]) inside.push(entry)
    else if (Array.isArray(item) || item instanceof Set) item.forEach((inner: unknown) => { inside.push(inner) })
    else for (const [key, inner] of Object.entries(item)) { if (rename(key) !== key) return true; inside.push(inner) }
    while (inside.length > 0) left.push(inside.pop())
  }
  return false
}

/** `value` with `convert` applied to every object reachable through plain objects, arrays, Maps and Sets (and to `value` itself). */
export function mapDeep (value: unknown, convert: (item: unknown) => unknown, rename: (key: string) => string = same): unknown {
  if (!changes(value, convert, rename)) return value
  const copies = new Map<object, unknown>()
  /** The copies being filled, the innermost last: each stops after every value, so that one is filled before the next. */
  const filling: Iterator<void>[] = []
  const copy = (item: unknown): unknown => {
    if (typeof item !== 'object' || item === null) return item
    const converted = convert(item)
    if (converted !== item || !enterable(item)) return converted
    if (copies.has(item)) return copies.get(item)
    if (item instanceof Map) {
      const made = new Map<unknown, unknown>()
      copies.set(item, made)
      filling.push((function * () {
        for (const [key, inner] of item) {
          const under = copy(key)
          yield
          made.set(under, copy(inner))
          yield
        }
      })())
      return made
    }
    if (item instanceof Set) {
      const made = new Set<unknown>()
      copies.set(item, made)
      filling.push((function * () { for (const inner of item) { made.add(copy(inner)); yield } })())
      return made
    }
    if (Array.isArray(item)) {
      const made = new Array<unknown>(item.length)
      copies.set(item, made)
      filling.push((function * () { for (let at = 0; at < item.length; at++) if (at in item) { made[at] = copy(item[at]); yield } })())
      return made
    }
    const made: Record<string, unknown> = {}
    copies.set(item, made)
    // Defined, not assigned: an own `__proto__` key stays data and never sets the copy's prototype.
    filling.push((function * () {
      // orivon:locked-global -- the fresh copy made above, never a page global
      for (const key of Object.keys(item)) { Object.defineProperty(made, rename(key), { value: copy((item as Record<string, unknown>)[key]), writable: true, enumerable: true, configurable: true }); yield }
    })())
    return made
  }
  const top = copy(value)
  while (filling.length > 0) if (filling[filling.length - 1]!.next().done === true) filling.pop()
  return top
}
