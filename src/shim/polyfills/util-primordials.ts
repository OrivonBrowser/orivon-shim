// The intrinsics `util.inspect`, `util.format`, `util.styleText` and `util.debuglog` read, taken when this module loads and
// named as Node's `primordials` name them (`StringPrototypeSlice(text, 1)` is `text.slice(1)`), so the ported code reads as
// Node's. An app that replaces `Array.prototype.map`, `String.prototype.slice` or `RegExp.prototype.exec` afterwards does
// not change an answer: each function here is the one that existed when `util` was first loaded, and a method call
// goes through the original `Function.prototype.call`.

type Method = (...args: any[]) => any

/** A method turned into a function of its receiver: `uncurryThis(String.prototype.slice)(text, 1, 3)` is `text.slice(1, 3)`. */
type Uncurried<F extends Method> = (self: unknown, ...args: Parameters<F>) => ReturnType<F>

export function uncurryThis<F extends Method> (method: F): Uncurried<F> {
  return Function.prototype.call.bind(method) as Uncurried<F>
}

const getterOf = (prototype: object, key: PropertyKey): Method => {
  const getter = Object.getOwnPropertyDescriptor(prototype, key)?.get
  if (getter === undefined) throw new TypeError(`No getter ${String(key)}`)
  return getter
}

const TypedArray = Object.getPrototypeOf(Uint8Array) as new () => unknown
const TypedArrayPrototype = TypedArray.prototype as object

const mapGet = uncurryThis(Map.prototype.get)
const mapSet = uncurryThis(Map.prototype.set)
const mapHas = uncurryThis(Map.prototype.has)
const mapDelete = uncurryThis(Map.prototype.delete)
const setAdd = uncurryThis(Set.prototype.add)
const setHas = uncurryThis(Set.prototype.has)
const setDelete = uncurryThis(Set.prototype.delete)

/** A `Map` whose methods are the ones that existed at load, so an app replacing `Map.prototype.get` changes no lookup here. */
export class SafeMap<K = any, V = any> extends Map<K, V> {
  override get (key: K): V | undefined { return mapGet(this, key) }
  override set (key: K, value: V): this { mapSet(this, key, value); return this }
  override has (key: K): boolean { return mapHas(this, key) }
  override delete (key: K): boolean { return mapDelete(this, key) }
}

/** A `Set` whose methods are the ones that existed at load. */
export class SafeSet<T = any> extends Set<T> {
  override add (value: T): this { setAdd(this, value); return this }
  override has (value: T): boolean { return setHas(this, value) }
  override delete (value: T): boolean { return setDelete(this, value) }
}

export const ArrayIsArray = Array.isArray
export const ArrayPrototypeFilter = uncurryThis(Array.prototype.filter)
export const ArrayPrototypeForEach = uncurryThis(Array.prototype.forEach)
export const ArrayPrototypeIncludes = uncurryThis(Array.prototype.includes)
export const ArrayPrototypeIndexOf = uncurryThis(Array.prototype.indexOf)
export const ArrayPrototypeJoin = uncurryThis(Array.prototype.join)
export const ArrayPrototypeMap = uncurryThis(Array.prototype.map) as (self: unknown, callback: (value: any, index: number) => any) => any[]
export const ArrayPrototypePop = uncurryThis(Array.prototype.pop)
export const ArrayPrototypePush = uncurryThis(Array.prototype.push)
export const ArrayPrototypeSlice = uncurryThis(Array.prototype.slice)
export const ArrayPrototypeSort = uncurryThis(Array.prototype.sort)
export const ArrayPrototypeSplice = uncurryThis(Array.prototype.splice)
export const ArrayPrototypeUnshift = uncurryThis(Array.prototype.unshift)
export const ArrayPrototypeSome = uncurryThis(Array.prototype.some)
export const ArrayPrototypeReduce = uncurryThis(Array.prototype.reduce) as (self: unknown, callback: (accumulator: any, value: any) => any, initial: any) => any
const reflectApply = Reflect.apply
const arrayPush = Array.prototype.push
export const ArrayPrototypePushApply = (self: unknown, items: readonly unknown[]): number => reflectApply(arrayPush, self, items) as number

export const BigIntPrototypeValueOf = uncurryThis(BigInt.prototype.valueOf)
export const BooleanPrototypeValueOf = uncurryThis(Boolean.prototype.valueOf)
export const NumberPrototypeValueOf = uncurryThis(Number.prototype.valueOf)
export const NumberPrototypeToString = uncurryThis(Number.prototype.toString)
export const NumberPrototypeToFixed = uncurryThis(Number.prototype.toFixed)
export const StringPrototypeValueOf = uncurryThis(String.prototype.valueOf)
export const SymbolPrototypeToString = uncurryThis(Symbol.prototype.toString)
export const SymbolPrototypeValueOf = uncurryThis(Symbol.prototype.valueOf)

export const DatePrototypeGetTime = uncurryThis(Date.prototype.getTime)
export const DatePrototypeToISOString = uncurryThis(Date.prototype.toISOString)
export const DatePrototypeToString = uncurryThis(Date.prototype.toString)

export const ErrorPrototypeToString = uncurryThis(Error.prototype.toString)

export const FunctionPrototypeBind = uncurryThis(Function.prototype.bind) as (self: unknown, thisArg: unknown, ...args: any[]) => (...args: any[]) => any
export const FunctionPrototypeCall = uncurryThis(Function.prototype.call) as (self: unknown, thisArg: unknown, ...args: any[]) => any
export const FunctionPrototypeSymbolHasInstance = uncurryThis(Function.prototype[Symbol.hasInstance]) as (self: unknown, value: unknown) => boolean
export const FunctionPrototypeToString = uncurryThis(Function.prototype.toString)

export const MapPrototypeEntries = uncurryThis(Map.prototype.entries)
export const MapPrototypeGetSize = uncurryThis(getterOf(Map.prototype, 'size')) as (self: unknown) => number
export const SetPrototypeGetSize = uncurryThis(getterOf(Set.prototype, 'size')) as (self: unknown) => number
export const SetPrototypeForEach = uncurryThis(Set.prototype.forEach) as (self: unknown, callback: (value: any) => void) => void
export const NumberIsInteger = Number.isInteger
export const SetPrototypeValues = uncurryThis(Set.prototype.values)

export const ObjectPrototypeHasOwnProperty = uncurryThis(Object.prototype.hasOwnProperty) as (self: unknown, key: PropertyKey) => boolean
export const ObjectPrototypePropertyIsEnumerable = uncurryThis(Object.prototype.propertyIsEnumerable) as (self: unknown, key: PropertyKey) => boolean
export const ObjectPrototypeToString = uncurryThis(Object.prototype.toString)

export const RegExpPrototypeExec = uncurryThis(RegExp.prototype.exec) as (self: RegExp, text: string) => RegExpExecArray | null
export const RegExpPrototypeToString = uncurryThis(RegExp.prototype.toString)
export const RegExpPrototypeSymbolReplace = uncurryThis(RegExp.prototype[Symbol.replace]) as (self: RegExp, text: string, replacer: string | ((substring: string, ...args: any[]) => string)) => string
export const RegExpPrototypeSymbolSplit = uncurryThis(RegExp.prototype[Symbol.split]) as (self: RegExp, text: string, limit?: number) => string[]

const regExpSourceOf = uncurryThis(getterOf(RegExp.prototype, 'source')) as (self: unknown) => string
// Each flag by its own getter, which reads the pattern's own slots, in the order the `flags` getter writes them. The
// `flags` getter reads those as properties, which a pattern with no prototype lacks. An engine without a flag has no getter.
const regExpFlagReaders = ([['d', 'hasIndices'], ['g', 'global'], ['i', 'ignoreCase'], ['m', 'multiline'], ['s', 'dotAll'], ['u', 'unicode'], ['v', 'unicodeSets'], ['y', 'sticky']] as const)
  .flatMap(([letter, name]): Array<[string, (self: unknown) => unknown]> => {
    const getter = Object.getOwnPropertyDescriptor(RegExp.prototype, name)?.get
    return getter === undefined ? [] : [[letter, uncurryThis(getter)]]
  })

/**
 * What `RegExp.prototype.toString` answers for `new RegExp(pattern)`, a copy made from the pattern's own source and flags,
 * without making one: it holds for a pattern whose prototype is gone, whose `source` and `flags` no longer read through.
 */
export function regExpPatternText (pattern: RegExp): string {
  let flags = ''
  for (const [letter, read] of regExpFlagReaders) if (read(pattern) === true) flags += letter
  return `/${regExpSourceOf(pattern)}/${flags}`
}

const regExpMethods: Array<[PropertyKey, unknown]> = [
  [Symbol.match, RegExp.prototype[Symbol.match]],
  [Symbol.matchAll, RegExp.prototype[Symbol.matchAll]],
  [Symbol.replace, RegExp.prototype[Symbol.replace]],
  [Symbol.search, RegExp.prototype[Symbol.search]],
  [Symbol.split, RegExp.prototype[Symbol.split]],
  ['exec', RegExp.prototype.exec],
  ['constructor', RegExp]
]
const regExpFlagGetters = ['dotAll', 'flags', 'global', 'hasIndices', 'ignoreCase', 'multiline', 'source', 'sticky', 'unicode', 'unicodeSets']
  .map((name): [string, (self: unknown) => unknown] | undefined => {
    const getter = Object.getOwnPropertyDescriptor(RegExp.prototype, name)?.get
    return getter === undefined ? undefined : [name, uncurryThis(getter)]
  })
  .filter((entry): entry is [string, (self: unknown) => unknown] => entry !== undefined)

/**
 * A pattern that answers `replace`, `split`, `match` and `search` with the methods that existed at load, whatever an app
 * later does to `RegExp.prototype`: each of them, and the flag getters they read, is set on the pattern itself.
 */
export function hardenRegExp<T extends RegExp> (pattern: T): T {
  const properties: PropertyDescriptorMap = {}
  for (const [key, value] of regExpMethods) properties[key as string] = { value, configurable: true, writable: true }
  for (const [name, read] of regExpFlagGetters) properties[name] = { value: read(pattern), configurable: true, writable: true }
  // orivon:locked-global -- `pattern` is a regular expression of this module, never a page global; each own method is the prototype's own function, replaceable as any property of an object is
  Object.defineProperties(pattern, properties)
  return pattern
}

export const StringPrototypeCharCodeAt = uncurryThis(String.prototype.charCodeAt)
export const StringPrototypeCodePointAt = uncurryThis(String.prototype.codePointAt)
export const StringPrototypeEndsWith = uncurryThis(String.prototype.endsWith)
export const StringPrototypeIncludes = uncurryThis(String.prototype.includes)
export const StringPrototypeIndexOf = uncurryThis(String.prototype.indexOf)
export const StringPrototypeLastIndexOf = uncurryThis(String.prototype.lastIndexOf)
export const StringPrototypeNormalize = uncurryThis(String.prototype.normalize)
export const StringPrototypePadEnd = uncurryThis(String.prototype.padEnd)
export const StringPrototypePadStart = uncurryThis(String.prototype.padStart)
export const StringPrototypeRepeat = uncurryThis(String.prototype.repeat)
export const StringPrototypeReplace = uncurryThis(String.prototype.replace) as unknown as (self: unknown, search: string | RegExp, replacement: string) => string
export const StringPrototypeReplaceAll = uncurryThis(String.prototype.replaceAll) as unknown as (self: unknown, search: string | RegExp, replacement: string) => string
export const StringPrototypeSlice = uncurryThis(String.prototype.slice)
export const StringPrototypeSplit = uncurryThis(String.prototype.split) as (self: unknown, separator: string | RegExp, limit?: number) => string[]
export const StringPrototypeStartsWith = uncurryThis(String.prototype.startsWith)
export const StringPrototypeToLowerCase = uncurryThis(String.prototype.toLowerCase)
export const StringPrototypeToUpperCase = uncurryThis(String.prototype.toUpperCase)

export const TypedArrayPrototypeGetLength = uncurryThis(getterOf(TypedArrayPrototype, 'length')) as (self: unknown) => number
export const TypedArrayPrototypeGetSymbolToStringTag = uncurryThis(getterOf(TypedArrayPrototype, Symbol.toStringTag)) as (self: unknown) => string | undefined

export const JSONStringify = JSON.stringify
export const MathFloor = Math.floor
export const MathMax = Math.max
export const MathMin = Math.min
export const MathRound = Math.round
export const MathSqrt = Math.sqrt
export const MathTrunc = Math.trunc
export const NumberIsFinite = Number.isFinite
export const NumberIsNaN = Number.isNaN
export const NumberParseFloat = Number.parseFloat
export const NumberParseInt = Number.parseInt
export const ObjectAssign = Object.assign
export const ObjectDefineProperty = Object.defineProperty
export const ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor
export const ObjectGetOwnPropertyNames = Object.getOwnPropertyNames
export const ObjectGetOwnPropertySymbols = Object.getOwnPropertySymbols
export const ObjectGetPrototypeOf = Object.getPrototypeOf
export const ObjectIs = Object.is
export const ObjectKeys = Object.keys
export const ObjectSeal = Object.seal
export const ObjectSetPrototypeOf = Object.setPrototypeOf
export const ReflectApply = Reflect.apply
export const ReflectOwnKeys = Reflect.ownKeys
export const SymbolIterator = Symbol.iterator
export const SymbolToPrimitive = Symbol.toPrimitive
export const SymbolToStringTag = Symbol.toStringTag

// The constructors and prototypes the inspector compares with, read once.
export const AggregateErrorPrototype = (AggregateError as { prototype: object }).prototype
export const ArrayPrototype = Array.prototype
export const ArrayBufferPrototype = ArrayBuffer.prototype
export const BooleanPrototype = Boolean.prototype
export const DataViewPrototype = DataView.prototype
export const DatePrototype = Date.prototype
export const ErrorPrototype = Error.prototype
export const FunctionPrototype = Function.prototype
export const MapPrototype = Map.prototype
export const NumberPrototype = Number.prototype
export const ObjectPrototype = Object.prototype
export const PromisePrototype = Promise.prototype
export const RangeErrorPrototype = RangeError.prototype
export const RegExpPrototype = RegExp.prototype
export const SetPrototype = Set.prototype
export const StringPrototype = String.prototype
export const TypeErrorPrototype = TypeError.prototype
export const WeakMapPrototype = WeakMap.prototype
export const WeakSetPrototype = WeakSet.prototype
export { TypedArray, TypedArrayPrototype }
