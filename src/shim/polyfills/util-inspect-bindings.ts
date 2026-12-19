// What Node's `util.inspect` reads through `internalBinding('util')` and `internal/util/types`, as far as a script can ask
// the engine. Four answers are not available to a script:
// - a live Proxy cannot be told from its target, so an inspected Proxy is read through its traps (a revoked one is known),
//   and a Proxy of a Map, a Set or a class prints as an object or a function, which holds none of their slots;
// - a Promise is always pending, since its state cannot be read without a handler that changes when it settles;
// - the entries of a Map or Set iterator and of a WeakMap or WeakSet are not readable without advancing or holding them;
// - the constructor a null-prototype object was made by is `Object`, or the name its own `constructor` or string tag gives.
// Every kind the engine can check by its internal slot is checked that way (`brand-checks.ts`), never by its string tag,
// which an object may carry without being the kind.

import {
  ArrayIsArray,
  ArrayPrototypePush,
  BigIntPrototypeValueOf,
  BooleanPrototypeValueOf,
  FunctionPrototypeSymbolHasInstance,
  FunctionPrototypeToString,
  NumberIsInteger,
  NumberPrototypeValueOf,
  ObjectGetOwnPropertyDescriptor,
  ObjectGetPrototypeOf,
  ObjectPrototypeHasOwnProperty,
  ObjectPrototypePropertyIsEnumerable,
  ObjectPrototypeToString,
  ReflectOwnKeys,
  RegExpPrototypeExec,
  StringPrototypeValueOf,
  SymbolPrototypeValueOf,
  SymbolToStringTag,
  TypedArrayPrototypeGetSymbolToStringTag
} from './util-primordials.js'

export { isAnyArrayBuffer, isArrayBuffer, isDataView, isDate, isMap, isPromise, isRegExp, isSet, isWeakMap, isWeakSet } from './brand-checks.js'

/** The property filters of V8's `GetOwnNonIndexProperties`. */
export const ALL_PROPERTIES = 0
export const ONLY_ENUMERABLE = 2

/** The promise states of `getPromiseDetails`. */
export const kPending = 0
export const kRejected = 2

/** An integer index is a canonical array index: `'0'` to `'4294967294'`. */
function isIndexKey (key: string): boolean {
  const index = Number(key)
  return NumberIsInteger(index) && index >= 0 && index < 4294967295 && String(index) === key
}

/** The own keys of `value` that are not array indices (every one, or only the enumerable ones), strings then symbols. */
export function getOwnNonIndexProperties (value: object, filter: number): Array<string | symbol> {
  const output: Array<string | symbol> = []
  const keys = ReflectOwnKeys(value)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string | symbol
    if (typeof key === 'string' && isIndexKey(key)) continue
    if (filter === ONLY_ENUMERABLE && !ObjectPrototypePropertyIsEnumerable(value, key)) continue
    ArrayPrototypePush(output, key)
  }
  return output
}

/** `[kPending]`: a script cannot read the state of a promise without changing when it settles. */
export function getPromiseDetails (_promise: unknown): [number, unknown] {
  return [kPending, undefined]
}

/**
 * `null` for a Proxy that has been revoked, which `Array.isArray` alone reports by throwing and which it asks no trap of;
 * `undefined` for every other value, a live Proxy included, since a script cannot tell one from its target.
 */
export function getProxyDetails (value: unknown, _full: boolean): null | undefined {
  try { ArrayIsArray(value) } catch { return null }
  return undefined
}

/** The data property `key` of `object` itself: a getter is never run, and an accessor reads as absent. */
function ownData (object: object, key: PropertyKey): unknown {
  const descriptor = ObjectGetOwnPropertyDescriptor(object, key)
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
}

/**
 * V8's constructor name of a value, for one no prototype names: along the chain the first string tag held as data, then the
 * name of the first `constructor` function held as data on a prototype (not on the value itself) that is not `Object`, then
 * the class of the value.
 */
export function internalGetConstructorName (value: object): string {
  let current: object | null = value
  for (let depth = 0; current !== null && depth < 1000; depth++) {
    const tag = ownData(current, SymbolToStringTag)
    if (typeof tag === 'string') return tag
    if (current !== value) {
      const made = ownData(current, 'constructor')
      if (typeof made === 'function' && typeof made.name === 'string' && made.name !== '' && made.name !== 'Object') return made.name
    }
    current = ObjectGetPrototypeOf(current) as object | null
  }
  if (typeof value === 'function') return 'Function'
  if (ArrayIsArray(value)) return 'Array'
  if (isArgumentsObject(value)) return 'Arguments'
  if (isNativeError(value)) return 'Error'
  return 'Object'
}

const boxed = (check: (value: object) => unknown) => (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false
  try { check(value); return true } catch { return false }
}

export const isNumberObject = boxed((value) => NumberPrototypeValueOf(value))
export const isStringObject = boxed((value) => StringPrototypeValueOf(value))
export const isBooleanObject = boxed((value) => BooleanPrototypeValueOf(value))
export const isBigIntObject = boxed((value) => BigIntPrototypeValueOf(value))
export const isSymbolObject = boxed((value) => SymbolPrototypeValueOf(value))
export const isBoxedPrimitive = (value: unknown): boolean =>
  isNumberObject(value) || isStringObject(value) || isBooleanObject(value) || isBigIntObject(value) || isSymbolObject(value)

/** A view over an `ArrayBuffer`: the `%TypedArray%.prototype` tag getter answers `undefined` for anything else. */
export const isTypedArray = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false
  try { return TypedArrayPrototypeGetSymbolToStringTag(value) !== undefined } catch { return false }
}

const errorIsError = (Error as unknown as { isError?: (value: unknown) => boolean }).isError

/** Whether a string tag, a data property or an accessor, is anywhere on the chain of `value`: asked of descriptors, so no getter runs. */
function hasTag (value: object): boolean {
  let current: object | null = value
  for (let depth = 0; current !== null && depth < 1000; depth++) {
    if (ObjectGetOwnPropertyDescriptor(current, SymbolToStringTag) !== undefined) return true
    current = ObjectGetPrototypeOf(current) as object | null
  }
  return false
}

/** `Error.isError` where the engine has it; otherwise an object whose built-in tag is `Error` and which carries no tag of its own. */
export const isNativeError = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false
  if (errorIsError !== undefined) return errorIsError(value)
  return !hasTag(value) && ObjectPrototypeToString(value) === '[object Error]'
}

/** Whether `value` is an error: a native one of any realm, or an instance of this realm's `Error`. */
export function isError (value: unknown): boolean {
  return isNativeError(value) || FunctionPrototypeSymbolHasInstance(Error, value)
}

/** An `arguments` object: its built-in tag is `Arguments` and nothing, an own property or an inherited one, sets another. */
export const isArgumentsObject = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false
  return ObjectPrototypeHasOwnProperty(value, 'length') && !hasTag(value) && ObjectPrototypeToString(value) === '[object Arguments]'
}

const asyncFunctionPrototype = ObjectGetPrototypeOf(async function () {}) as object
const generatorFunctionPrototype = ObjectGetPrototypeOf(function * () {}) as object
const asyncGeneratorFunctionPrototype = ObjectGetPrototypeOf(async function * () {}) as object
const mapIteratorPrototype = ObjectGetPrototypeOf(new Map().entries()) as object
const setIteratorPrototype = ObjectGetPrototypeOf(new Set().values()) as object
const NATIVE_FUNCTION = /^function\s*\(\)\s*\{\s*\[native code\]\s*\}$/

/** Whether `prototype` is on the chain of `value`. */
function chainHas (value: object, prototype: object): boolean {
  let current = ObjectGetPrototypeOf(value) as object | null
  for (let depth = 0; current !== null && depth < 1000; depth++) {
    if (current === prototype) return true
    current = ObjectGetPrototypeOf(current) as object | null
  }
  return false
}

/** A bound function has the prototype of its target and the source `function () { [native code] }`, which no script function has. */
function isBound (value: Function): boolean {
  return RegExpPrototypeExec(NATIVE_FUNCTION, FunctionPrototypeToString(value) as string) !== null
}

export const isAsyncFunction = (value: unknown): boolean =>
  typeof value === 'function' && !isBound(value) && (chainHas(value, asyncFunctionPrototype) || chainHas(value, asyncGeneratorFunctionPrototype))

export const isGeneratorFunction = (value: unknown): boolean =>
  typeof value === 'function' && !isBound(value) && (chainHas(value, generatorFunctionPrototype) || chainHas(value, asyncGeneratorFunctionPrototype))

export const isMapIterator = (value: unknown): boolean => typeof value === 'object' && value !== null && chainHas(value, mapIteratorPrototype)
export const isSetIterator = (value: unknown): boolean => typeof value === 'object' && value !== null && chainHas(value, setIteratorPrototype)

/**
 * A module namespace object: no prototype, not extensible, and a `Symbol.toStringTag` of `'Module'` that is a non-writable,
 * non-enumerable, non-configurable data property, which no ordinary object made to look like one is, unless it is frozen the same way.
 */
export const isModuleNamespaceObject = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false
  if (ObjectGetPrototypeOf(value) !== null || Object.isExtensible(value)) return false
  const descriptor = ObjectGetOwnPropertyDescriptor(value, SymbolToStringTag)
  return descriptor !== undefined && descriptor.value === 'Module' && !descriptor.writable && !descriptor.enumerable && !descriptor.configurable
}
