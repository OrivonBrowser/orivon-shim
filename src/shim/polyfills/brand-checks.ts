// The `util.types` checks that ask the engine, as Node's do. The `util` package answers these from the string tag or
// the prototype, which an object can carry without being the kind (`{ [Symbol.toStringTag]: 'Map' }`,
// `Object.create(Map.prototype)`), so a check here calls an intrinsic method that throws a TypeError for a value
// without the kind's internal slot, and is true when the call returns. A Proxy has no slot of its kind: every check
// is false for one, as Node's are, and the call never reaches a trap.
//
// The intrinsics are taken when this module loads, so an app that replaces a prototype method later does not change an
// answer. Nothing here reads a property of the value, runs an app's code or changes the value, except what `isPromise`
// has to ask of a Proxy and of a value that says it is a promise (its own comment).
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
const promiseResolve = Promise.resolve
const functionToString = Function.prototype.toString
const ignoreRejection = (): void => {}
const BUILT_IN = /\{\s*\[native code\]\s*\}\s*$/

/**
 * Whether a prototype of `value` has a built-in `Promise` for its own `constructor`: the chain of a promise of any
 * realm, and of a subclass. Reading it is a walk of the chain and the descriptors on it, which runs no getter.
 */
function namesPromise (value: object): boolean {
  let prototype = Reflect.getPrototypeOf(value)
  for (let depth = 0; prototype !== null && depth < 1000; depth++) {
    const made = Reflect.getOwnPropertyDescriptor(prototype, 'constructor')?.value as unknown
    if (typeof made === 'function' && made.name === 'Promise' && BUILT_IN.test(Reflect.apply(functionToString, made, []))) return true
    prototype = Reflect.getPrototypeOf(prototype)
  }
  return false
}

/**
 * Node reads the slot of a promise and changes nothing. A script cannot: `then` is the one call that throws for a
 * non-promise, and it counts as a handler, so a rejection nothing else handles would go unreported after the question.
 * `Promise.resolve` called on the promise's own constructor hands the promise back, without a handler, exactly when the
 * value has the slot, so that is the check, and the chain is looked at first so that it is only made for a value that
 * says it is one. What that makes different:
 * - A Proxy is asked for its prototype, which calls its `getPrototypeOf` trap, where Node's check calls none. One whose
 *   chain says Promise is asked for `constructor` and `then` as well, and answers false.
 * - A promise whose chain no longer names a built-in `Promise` (its prototype set to `null`), or whose `constructor` is
 *   no function, answers false, where Node's answers true. Neither is changed by the check.
 * - A value that only has `Promise.prototype` in its chain (`Object.create(Promise.prototype)`) gets a promise made for
 *   it, which is given a handler at once, so it reports nothing.
 */
export function isPromise (value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  let made: unknown
  try {
    if (!namesPromise(value)) return false
    made = (value as { constructor?: unknown }).constructor
    if (typeof made !== 'function') return false
    const answer: unknown = Reflect.apply(promiseResolve, made, [value])
    if (answer === value) return true
    // A promise made for something that is not one, which would otherwise report its own rejection.
    if (typeof answer === 'object' && answer !== null) Reflect.apply(promiseThen, answer, [undefined, ignoreRejection])
    return false
  } catch {
    return false
  }
}
