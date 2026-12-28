// The objects marked with `worker_threads.markAsUncloneable`, and the refusal Node gives when a value that holds one is
// posted. A leaf module, as `untransferable.ts` is: the `worker_threads` polyfill marks, and `worker/node-port.ts` and
// the polyfill's `BroadcastChannel` check a value before they post it. The platform's own `structuredClone` and a bare
// `postMessage` never read it.

const marked = new WeakSet<object>()
/** False until anything is marked, so a program that never marks pays nothing for the walk. */
let anyMarked = false

/** Marks an object (or a function, which never clones anyway); any other value is left alone, and nothing is returned. */
export function markAsUncloneable (object: unknown): void {
  if ((typeof object === 'object' && object !== null) || typeof object === 'function') {
    marked.add(object)
    anyMarked = true
  }
}

function hasBrand (probe: () => unknown): boolean {
  try { probe(); return true } catch { return false }
}

const getter = (prototype: object, name: string): (this: unknown) => unknown =>
  Object.getOwnPropertyDescriptor(prototype, name)?.get as (this: unknown) => unknown

const regExpSource = getter(RegExp.prototype, 'source')
const arrayBufferLength = getter(ArrayBuffer.prototype, 'byteLength')
const sharedBufferLength = typeof SharedArrayBuffer === 'function' ? getter(SharedArrayBuffer.prototype, 'byteLength') : undefined

const isMap = (value: object): boolean => hasBrand(() => Map.prototype.has.call(value, 0))
const isSet = (value: object): boolean => hasBrand(() => Set.prototype.has.call(value, 0))

/** The kinds the engine clones itself, before it asks whether an object is marked: Node's mark changes nothing for these (measured). */
function ignoresMark (value: object): boolean {
  return Array.isArray(value) || ArrayBuffer.isView(value) || isMap(value) || isSet(value) ||
    hasBrand(() => Date.prototype.getTime.call(value)) ||
    hasBrand(() => regExpSource.call(value)) ||
    hasBrand(() => arrayBufferLength.call(value)) ||
    (sharedBufferLength !== undefined && hasBrand(() => sharedBufferLength.call(value))) ||
    hasBrand(() => Number.prototype.valueOf.call(value)) ||
    hasBrand(() => String.prototype.valueOf.call(value)) ||
    hasBrand(() => Boolean.prototype.valueOf.call(value)) ||
    hasBrand(() => BigInt.prototype.valueOf.call(value))
}

/** Node's refusal of a value it cannot clone: a `DOMException` named `DataCloneError`, code 25. */
function unsupportedClone (): DOMException {
  return new DOMException('Cannot clone object of unsupported type.', 'DataCloneError')
}

function walk (value: unknown, seen: Set<object>): void {
  if (typeof value !== 'object' || value === null || seen.has(value)) return
  seen.add(value)
  if (marked.has(value) && !ignoresMark(value)) throw unsupportedClone()
  if (isMap(value)) {
    for (const [key, item] of Map.prototype.entries.call(value) as Iterable<[unknown, unknown]>) { walk(key, seen); walk(item, seen) }
    return
  }
  if (isSet(value)) {
    for (const item of Set.prototype.values.call(value) as Iterable<unknown>) walk(item, seen)
    return
  }
  // What holds only bytes or characters: a clone copies none of its named properties, and listing its keys would make a
  // string for every element.
  if (ArrayBuffer.isView(value) || hasBrand(() => arrayBufferLength.call(value)) || hasBrand(() => String.prototype.valueOf.call(value))) return
  // The own enumerable string keys are what a clone copies. A getter is not run here: the clone runs it once, and a
  // second run would be visible to the program.
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor !== undefined && 'value' in descriptor) walk(descriptor.value, seen)
  }
}

/** Throws Node's `DataCloneError` when `value` is, or holds at any depth, an object marked uncloneable. */
export function refuseUncloneable (value: unknown): void {
  if (anyMarked) walk(value, new Set())
}
