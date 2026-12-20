// A port inside `workerData`, at any depth. A message crosses with its ports unwrapped and wrapped one level deep
// (node-port.ts); `workerData` is Node's structured clone of a value that may hold a port in a nested object, array,
// `Map` or `Set` (measured: Node 24.11.1 hands a port at depth two to the thread as a `MessagePort`), so it is walked
// to the bottom. Only plain objects (as `Object.prototype.toString` names them), arrays, Maps and Sets are entered, as
// a structured clone enters them; a `Date`, a `Blob`, a typed array or a `WebAssembly.Memory` is a leaf. Cycles and
// shared references survive the copy, and a value with nothing to convert comes back as the very same object.

import { NodeMessagePort, wrapPort } from './node-port.js'

/** Whether a structured clone would enter `item` for the values inside it. */
function enterable (item: unknown): item is object {
  if (typeof item !== 'object' || item === null) return false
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

/** What a `Worker` posts for `workerData`: every Node-shaped port in it replaced by the web port it wraps. */
export function unwrapPortsDeep (value: unknown): unknown {
  return mapDeep(value, (item) => item instanceof NodeMessagePort ? item.rawPort() : item)
}

/** What a thread reads as `workerData`: every web port in it wrapped in Node's shape, the same wrapper for the same port. */
export function wrapPortsDeep (value: unknown): unknown {
  return mapDeep(value, (item) => item instanceof MessagePort ? wrapPort(item) : item)
}
