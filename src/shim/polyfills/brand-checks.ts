// The `util.types` checks that ask the engine, as Node's do. The `util` package answers these from the string tag or
// the prototype, which an object can carry without being the kind (`{ [Symbol.toStringTag]: 'Map' }`,
// `Object.create(Map.prototype)`), so a check here calls an intrinsic method that throws a TypeError for a value
// without the kind's internal slot, and is true when the call returns. A Proxy has no slot of its kind: every check
// is false for one, as Node's are, and the call never reaches a trap.
//
// The intrinsics are taken when this module loads, so an app that replaces a prototype method later does not change an
// answer. Nothing here reads a property of the value, runs an app's code or changes the value, except the one
// effect `isPromise` has (its own comment).
//
// Not here: `isMapIterator`, `isSetIterator` and `isGeneratorObject`. The only methods their intrinsics have are
// `next` and `return`, which advance the value, so a check that does not change it cannot be a brand check.

type Probe = (value: object) => unknown

const descriptorGetter = (prototype: object, name: string): ((this: unknown) => unknown) | undefined =>
  Object.getOwnPropertyDescriptor(prototype, name)?.get

/** A check that is true when `probe` returns: only an object can have a slot, so a primitive never reaches it. */
function slot (probe: Probe): (value: unknown) => boolean {
  return (value) => {
    if (typeof value !== 'object' || value === null) return false
    try { probe(value); return true } catch { return false }
  }
}

/** `probe` made of a method or getter of an intrinsic prototype, called on the value. */
function through (method: ((this: unknown, ...args: never[]) => unknown) | undefined): Probe {
  if (method === undefined) return () => { throw new TypeError('not available') }
  return (value) => Reflect.apply(method, value, [])
}

export const isMap = slot(through(Map.prototype.has))
export const isSet = slot(through(Set.prototype.has))
export const isWeakMap = slot(through(WeakMap.prototype.has))
export const isWeakSet = slot(through(WeakSet.prototype.has))
export const isDate = slot(through(Date.prototype.getTime))
/** `buffer` rather than `byteLength`: a view over a detached buffer is still a view. */
export const isDataView = slot(through(descriptorGetter(DataView.prototype, 'buffer')))
export const isArrayBuffer = slot(through(descriptorGetter(ArrayBuffer.prototype, 'byteLength')))
export const isSharedArrayBuffer = slot(through(typeof SharedArrayBuffer === 'undefined' ? undefined : descriptorGetter(SharedArrayBuffer.prototype, 'byteLength')))
export const isAnyArrayBuffer = (value: unknown): boolean => isArrayBuffer(value) || isSharedArrayBuffer(value)

const regExpGlobal = descriptorGetter(RegExp.prototype, 'global')
/** The `global` getter throws for a non-RegExp and is `undefined` for `RegExp.prototype`, which has no pattern. */
export const isRegExp = slot((value) => { if (typeof Reflect.apply(regExpGlobal as () => unknown, value, []) !== 'boolean') throw new TypeError('not a RegExp') })

const promiseThen = Promise.prototype.then
const ignoreRejection = (): void => {}

/**
 * `then` is the one promise method that throws for a non-promise before it does anything else, and for a promise it
 * returns a second promise that settles as the first does. It is also the only way to ask, and it counts as a handler:
 * a promise that rejects with no other handler is not reported as unhandled after this was called on it. Nothing else
 * of the value changes; the second promise gets a handler of its own so that it reports nothing either.
 */
export function isPromise (value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  let derived: unknown
  try { derived = Reflect.apply(promiseThen, value, []) } catch { return false }
  try { Reflect.apply(promiseThen, derived, [undefined, ignoreRejection]) } catch { /* a subclass whose second promise is no promise */ }
  return true
}
