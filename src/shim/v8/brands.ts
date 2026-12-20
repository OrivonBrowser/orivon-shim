// What kind of value an object is, as V8's serializer tells it: by the internal slot the engine gave it, never by a
// name the object carries. The checks that take a slot from an intrinsic are brand-checks.ts's; the rest are made the
// same way here. A plain object is recognised first and by its tag alone, so an object graph is not charged one
// failed check per kind.
//
// What no script can ask: whether an object is a Proxy (every check below is false for one, so a Proxy is written as
// the object it stands for, except a Proxy of an array, which `Array.isArray` sees through), and whether the engine
// keeps an object natively (a DOM node), which V8 refuses.

import { isArrayBuffer, isDataView, isDate, isMap, isPromise, isRegExp, isSet, isSharedArrayBuffer, isWeakMap, isWeakSet } from '../polyfills/brand-checks.js'

export type Kind =
  | 'object' | 'array' | 'date' | 'regexp' | 'map' | 'set' | 'arraybuffer' | 'sharedarraybuffer' | 'typedarray'
  | 'dataview' | 'error' | 'boolean' | 'number' | 'string' | 'bigint' | 'refused'

const objectToString = Object.prototype.toString
const functionToString = Function.prototype.toString

/** The word after `[object `: the builtin tag, or the `Symbol.toStringTag` the value carries. */
function tagOf (value: object): string {
  return (Reflect.apply(objectToString, value, []) as string).slice(8, -1)
}

const typedArrayTagGetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype) as object, Symbol.toStringTag)?.get

/** The class name of a typed array (`Uint8Array`), or undefined for any other value: the accessor reads the slot. */
export function typedArrayName (value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || typedArrayTagGetter === undefined) return undefined
  const name: unknown = Reflect.apply(typedArrayTagGetter, value, [])
  return typeof name === 'string' ? name : undefined
}

/** A check that is true when `valueOf`, an intrinsic of a wrapper's prototype, accepts the value. */
function wrapper (valueOf: (this: unknown) => unknown): (value: object) => boolean {
  return (value) => {
    try { Reflect.apply(valueOf, value, []); return true } catch { return false }
  }
}

const isBooleanObject = wrapper(Boolean.prototype.valueOf)
const isNumberObject = wrapper(Number.prototype.valueOf)
const isStringObject = wrapper(String.prototype.valueOf)
const isBigIntObject = wrapper(BigInt.prototype.valueOf)
const isSymbolObject = wrapper(Symbol.prototype.valueOf)
const isWeakRef = typeof WeakRef === 'function' ? wrapper(WeakRef.prototype.deref) : () => false

const nativeIsError = (Error as unknown as { isError?: (value: unknown) => boolean }).isError
/** `Error.isError` reads the slot. An engine without it is asked for the builtin tag, which a `Symbol.toStringTag` can cover. */
const isError = (value: object): boolean => nativeIsError !== undefined ? Reflect.apply(nativeIsError, Error, [value]) as boolean : tagOf(value) === 'Error'

const BY_TAG = new Map<string, readonly [Kind, (value: object) => boolean]>([
  ['Date', ['date', isDate]], ['RegExp', ['regexp', isRegExp]], ['Map', ['map', isMap]], ['Set', ['set', isSet]],
  ['ArrayBuffer', ['arraybuffer', isArrayBuffer]], ['SharedArrayBuffer', ['sharedarraybuffer', isSharedArrayBuffer]],
  ['DataView', ['dataview', isDataView]], ['Error', ['error', isError]], ['Boolean', ['boolean', isBooleanObject]],
  ['Number', ['number', isNumberObject]], ['String', ['string', isStringObject]], ['BigInt', ['bigint', isBigIntObject]],
  ['Symbol', ['refused', isSymbolObject]], ['WeakMap', ['refused', isWeakMap]], ['WeakSet', ['refused', isWeakSet]],
  ['WeakRef', ['refused', isWeakRef]], ['Promise', ['refused', isPromise]]
])

/** The tags of the objects V8 never writes that have no slot to ask for: generators, iterators, a module namespace, a global. */
const REFUSED_TAGS: ReadonlySet<string> = new Set([
  'Arguments', 'Generator', 'AsyncGenerator', 'Map Iterator', 'Set Iterator', 'Array Iterator', 'String Iterator',
  'RegExp String Iterator', 'Iterator Helper', 'Segmenter String Iterator', 'Module', 'global', 'Window', 'FinalizationRegistry'
])

/** What kind of value `value` is, for the writer to pick its tag. */
export function classify (value: object): Kind {
  if (Array.isArray(value)) return 'array'
  const tag = tagOf(value)
  if (tag === 'Object') return 'object'
  const direct = BY_TAG.get(tag)
  if (direct !== undefined && direct[1](value)) return direct[0]
  if (typedArrayName(value) !== undefined) return 'typedarray'
  for (const [kind, check] of BY_TAG.values()) if (check(value)) return kind
  return REFUSED_TAGS.has(tag) || tag.startsWith('WebAssembly.') || tag.startsWith('Intl.') ? 'refused' : 'object'
}

/** The first data property named `key` along the prototype chain, as V8 reads one without running a getter. */
function dataProperty (value: object, key: PropertyKey): unknown {
  for (let at: object | null = value; at !== null; at = Reflect.getPrototypeOf(at)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(at, key)
    if (descriptor !== undefined) return 'value' in descriptor ? descriptor.value : undefined
  }
  return undefined
}

/** V8's `NoSideEffectsToString`, the word the "could not be cloned" message starts with: a function's source, a symbol as `Symbol(x)`, an object as `#<Constructor>` or `[object Tag]`. */
export function describeForClone (value: unknown): string {
  if (typeof value === 'symbol') return value.toString()
  if (typeof value === 'function') return Reflect.apply(functionToString, value, []) as string
  if (typeof value !== 'object' || value === null) return String(value)
  if (dataProperty(value, 'toString') === objectToString) {
    const constructor = dataProperty(value, 'constructor')
    const name = typeof constructor === 'function' ? dataProperty(constructor, 'name') : undefined
    if (typeof name === 'string' && name !== '') return `#<${name}>`
  }
  const tag = dataProperty(value, Symbol.toStringTag)
  return `[object ${typeof tag === 'string' ? tag : tagOf(value)}]`
}
