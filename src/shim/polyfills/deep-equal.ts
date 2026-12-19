// Node 24.11.1's deep comparisons (lib/internal/util/comparisons.js): the one home of `util.isDeepStrictEqual` and of
// `assert`'s `deepEqual`, `deepStrictEqual` and `partialDeepStrictEqual`, so every answer is Node's own, including the
// cases a hand-written walk gets wrong (two URLs, two different functions, WeakSets and WeakMaps, `lastIndex`, `-0` and
// `NaN` in typed arrays, the pool algorithm for Sets and Maps, sparse arrays, symbol keys, Errors with `cause`).
// Node's primordials are written as the intrinsics they hold, and its binding calls (`getOwnNonIndexProperties`,
// `compare`) as the plain JavaScript that does the same.
//
// What differs: Node also compares a `KeyObject` by `equals()` and a `CryptoKey` by its algorithm, usages and key; this
// module has neither class, so both are compared as plain objects here. A typed array of more than 65,536 elements is
// not asked for own properties that are named (`MAX_LISTED_ELEMENTS` says why); its bytes and its symbols are compared.
// `isNativeError` asks `Error.isError`, which the engine ships from V8 13.6; an engine without it answers from the
// string tag, which an object can carry without being an error.
//
// Copyright Node.js contributors. All rights reserved.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to
// deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
// sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
// FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
// IN THE SOFTWARE.

import { isAnyArrayBuffer, isDate, isMap, isRegExp, isSet, isWeakMap, isWeakSet } from './brand-checks.js'

// A comparison reads properties of any value, as Node's does: its operands are `any` where it does.
/* eslint-disable @typescript-eslint/no-explicit-any */

const hasOwn = (value: object, key: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(value, key)
const hasEnumerable = (value: object, key: PropertyKey): boolean => Object.prototype.propertyIsEnumerable.call(value, key)
const objectToString = (value: unknown): string => Object.prototype.toString.call(value)
const getOwnSymbols = Object.getOwnPropertySymbols
const getPrototypeOf = Object.getPrototypeOf
const objectKeys = Object.keys
const objectIs = Object.is
const isArray = Array.isArray
const hasInstanceOfError = (value: unknown): boolean => Function.prototype[Symbol.hasInstance].call(Error, value)

/** A check that is true when `method` accepts the value as its receiver: only an object can have the slot. */
function slotOf (method: Function): (value: unknown) => boolean {
  return (value) => {
    if (typeof value !== 'object' || value === null) return false
    try { Reflect.apply(method, value, []); return true } catch { return false }
  }
}

const isNumberObject = slotOf(Number.prototype.valueOf)
const isStringObject = slotOf(String.prototype.valueOf)
const isBooleanObject = slotOf(Boolean.prototype.valueOf)
const isBigIntObject = slotOf(BigInt.prototype.valueOf)
const isSymbolObject = slotOf(Symbol.prototype.valueOf)
const isBoxedPrimitive = (value: unknown): boolean =>
  isNumberObject(value) || isStringObject(value) || isBooleanObject(value) || isBigIntObject(value) || isSymbolObject(value)

/** `%TypedArray%.prototype[Symbol.toStringTag]`: the kind's name for a typed array, `undefined` for anything else, and never a throw. */
const typedArrayTag = Object.getOwnPropertyDescriptor(getPrototypeOf(Uint8Array.prototype) as object, Symbol.toStringTag)?.get as (this: unknown) => string | undefined
const tagOfView = (value: unknown): string | undefined => Reflect.apply(typedArrayTag, value, [])
const isFloat16Array = (value: unknown): boolean => tagOfView(value) === 'Float16Array'
const isFloat32Array = (value: unknown): boolean => tagOfView(value) === 'Float32Array'
const isFloat64Array = (value: unknown): boolean => tagOfView(value) === 'Float64Array'

function isNativeError (value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const asked = (Error as unknown as { isError?: (value: unknown) => boolean }).isError
  if (typeof asked === 'function') return asked(value)
  return objectToString(value) === '[object Error]'
}
/** An Error of any realm, or an object that inherits from this realm's `Error`. */
const isError = (value: unknown): boolean => isNativeError(value) || hasInstanceOfError(value)

/** A URL as Node's `isURL` tells it: by what it exposes, so a URL of another realm or a polyfill counts. */
function isURL (value: any): boolean {
  return Boolean(value?.href && value.protocol && value.auth === undefined && value.path === undefined)
}

/** The constructors whose own `constructor` property is trusted to name the kind (a prototype is compared otherwise). */
const wellKnownConstructors = new Set<unknown>([
  Array, ArrayBuffer, BigInt, BigInt64Array, BigUint64Array, Boolean, DataView, Date, Error, Float32Array, Float64Array,
  Function, Int16Array, Int32Array, Int8Array, Map, Number, Object, Promise, RegExp, Set, String, Symbol, Uint16Array,
  Uint32Array, Uint8Array, Uint8ClampedArray, WeakMap, WeakSet
])
const float16Array = (globalThis as { Float16Array?: unknown }).Float16Array
if (float16Array !== undefined) wellKnownConstructors.add(float16Array)
/** `Buffer` is the page's global when the page has one: this module cannot import the `buffer` module without loading it for every comparison. */
function isWellKnown (constructor: unknown): boolean {
  return wellKnownConstructors.has(constructor) || (constructor !== undefined && constructor === (globalThis as { Buffer?: unknown }).Buffer)
}

const kStrict = 2
const kStrictWithoutPrototypes = 3
const kLoose = 0
const kPartial = 1
type Mode = 0 | 1 | 2 | 3

const kNoIterator = 0
const kIsArray = 1
const kIsSet = 2
const kIsMap = 3
type IterationType = 0 | 1 | 2 | 3

interface Memos { set: Set<unknown> | undefined, a: unknown, b: unknown, c: unknown, d: unknown, deep: boolean }
/** `null` before a cycle is suspected, `undefined` when the first pair is about to be recorded. */
type MemoArg = Memos | null | undefined

/** An array index as the engine keeps it in an element store: a canonical integer below 2^32 - 1. */
function isIndexKey (key: string): boolean {
  return key === String(Number(key) >>> 0) && key !== '4294967295'
}

/**
 * The most elements of a typed array whose own keys are listed. The engine lists a typed array's indices as strings with
 * the rest, 170 ms and 75 MB for a million of them, and refuses ten million ("Too many properties to enumerate"), where
 * Node's own call skips them; past this size only the symbols of a typed array are looked at.
 */
const MAX_LISTED_ELEMENTS = 1 << 16

/** The own enumerable keys of an array or a typed array that are not indices, the symbols after the strings. */
function getOwnNonIndexProperties (value: object, skipSymbols: boolean): PropertyKey[] {
  const keys: PropertyKey[] = []
  const tooLong = tagOfView(value) !== undefined && (value as { length: number }).length > MAX_LISTED_ELEMENTS
  for (const key of tooLong ? getOwnSymbols(value) : Reflect.ownKeys(value)) {
    if (typeof key === 'symbol') {
      if (skipSymbols) continue
    } else if (isIndexKey(key)) continue
    if (hasEnumerable(value, key)) keys.push(key)
  }
  return keys
}

/** Byte equality of two views, as `Buffer.compare(a, b) === 0`. */
function sameBytes (a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

// Check if they have the same source and flags
function areSimilarRegExps (a: RegExp, b: RegExp): boolean {
  return a.source === b.source &&
         a.flags === b.flags &&
         a.lastIndex === b.lastIndex
}

function isPartialUint8Array (a: Uint8Array, b: Uint8Array): boolean {
  const lenA = a.byteLength
  const lenB = b.byteLength
  if (lenA < lenB) return false
  let offsetA = 0
  for (let offsetB = 0; offsetB < lenB; offsetB++) {
    while (!objectIs(a[offsetA], b[offsetB])) {
      offsetA++
      if (offsetA > lenA - lenB + offsetB) return false
    }
    offsetA++
  }
  return true
}

function isPartialArrayBufferView (a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength < b.byteLength) return false
  return isPartialUint8Array(
    new Uint8Array(a.buffer, a.byteOffset, a.byteLength),
    new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
}

function areSimilarFloatArrays (a: any, b: any): boolean {
  const len: number = a.byteLength
  if (len !== b.byteLength) return false
  for (let offset = 0; offset < len; offset++) {
    if (a[offset] !== b[offset]) return false
  }
  return true
}

function areSimilarTypedArrays (a: ArrayBufferView, b: ArrayBufferView): boolean {
  if (a.byteLength !== b.byteLength) return false
  return sameBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
}

function areEqualArrayBuffers (buf1: ArrayBuffer, buf2: ArrayBuffer): boolean {
  return buf1.byteLength === buf2.byteLength && sameBytes(new Uint8Array(buf1), new Uint8Array(buf2))
}

function isEqualBoxedPrimitive (val1: any, val2: any): boolean {
  if (isNumberObject(val1)) {
    return isNumberObject(val2) && objectIs(Number.prototype.valueOf.call(val1), Number.prototype.valueOf.call(val2))
  }
  if (isStringObject(val1)) {
    return isStringObject(val2) && String.prototype.valueOf.call(val1) === String.prototype.valueOf.call(val2)
  }
  if (isBooleanObject(val1)) {
    return isBooleanObject(val2) && Boolean.prototype.valueOf.call(val1) === Boolean.prototype.valueOf.call(val2)
  }
  if (isBigIntObject(val1)) {
    return isBigIntObject(val2) && BigInt.prototype.valueOf.call(val1) === BigInt.prototype.valueOf.call(val2)
  }
  if (isSymbolObject(val1)) {
    return isSymbolObject(val2) && Symbol.prototype.valueOf.call(val1) === Symbol.prototype.valueOf.call(val2)
  }
  throw new Error(`Unknown boxed type ${String(val1)}`)
}

function isEnumerableOrIdentical (val1: any, val2: any, prop: string, mode: Mode, memos: MemoArg): boolean {
  return hasEnumerable(val2, prop) || // This is handled by Object.keys()
      (mode === kPartial && (val2[prop] === undefined || (prop === 'message' && val2[prop] === ''))) ||
      innerDeepEqual(val1[prop], val2[prop], mode, memos)
}

function innerDeepEqual (val1: any, val2: any, mode: Mode, memos?: MemoArg): boolean {
  // All identical values are equivalent, as determined by ===.
  if (val1 === val2) {
    return val1 !== 0 || objectIs(val1, val2) || mode === kLoose
  }

  // Check more closely if val1 and val2 are equal.
  if (mode !== kLoose) {
    if (typeof val1 === 'number') {
      // Check for NaN
      return val1 !== val1 && val2 !== val2
    }
    if (typeof val2 !== 'object' ||
        typeof val1 !== 'object' ||
        val1 === null ||
        val2 === null) {
      return false
    }
  } else {
    if (val1 === null || typeof val1 !== 'object') {
      return (val2 === null || typeof val2 !== 'object') &&
             // Check for NaN
             // eslint-disable-next-line eqeqeq
             (val1 == val2 || (val1 !== val1 && val2 !== val2))
    }
    if (val2 === null || typeof val2 !== 'object') {
      return false
    }
  }
  return objectComparisonStart(val1, val2, mode, memos)
}

function objectComparisonStart (val1: any, val2: any, mode: Mode, memos?: MemoArg): boolean {
  if (mode === kStrict) {
    if (isWellKnown(val1.constructor) ||
        (val1.constructor !== undefined && !hasOwn(val1, 'constructor'))) {
      if (val1.constructor !== val2.constructor) return false
    } else if (getPrototypeOf(val1) !== getPrototypeOf(val2)) {
      return false
    }
  }

  const val1Tag = objectToString(val1)
  const val2Tag = objectToString(val2)

  if (val1Tag !== val2Tag) return false

  if (isArray(val1)) {
    if (!isArray(val2) ||
        (val1.length !== val2.length && (mode !== kPartial || val1.length < val2.length))) {
      return false
    }

    const skipSymbols = mode === kLoose
    const keys2 = getOwnNonIndexProperties(val2, skipSymbols)
    if (mode !== kPartial &&
        keys2.length !== getOwnNonIndexProperties(val1, skipSymbols).length) {
      return false
    }
    return keyCheck(val1, val2, mode, memos, kIsArray, keys2)
  } else if (val1Tag === '[object Object]') {
    return keyCheck(val1, val2, mode, memos, kNoIterator)
  } else if (isDate(val1)) {
    if (!isDate(val2) ||
        Date.prototype.getTime.call(val1) !== Date.prototype.getTime.call(val2)) {
      return false
    }
  } else if (isRegExp(val1)) {
    if (!isRegExp(val2) || !areSimilarRegExps(val1, val2)) return false
  } else if (ArrayBuffer.isView(val1)) {
    if (tagOfView(val1) !== tagOfView(val2)) return false
    if (mode === kPartial && val1.byteLength !== val2.byteLength) {
      if (!isPartialArrayBufferView(val1, val2)) return false
    } else if (mode === kLoose &&
               (isFloat32Array(val1) || isFloat64Array(val1) || isFloat16Array(val1))) {
      if (!areSimilarFloatArrays(val1, val2)) return false
    } else if (!areSimilarTypedArrays(val1, val2)) {
      return false
    }
    // The bytes are equal, so val1.length === val2.length. If they both
    // only contain numeric keys, we don't need to exam further than checking
    // the symbols.
    const skipSymbols = mode === kLoose
    const keys2 = getOwnNonIndexProperties(val2, skipSymbols)
    if (mode !== kPartial &&
        keys2.length !== getOwnNonIndexProperties(val1, skipSymbols).length) {
      return false
    }
    return keyCheck(val1, val2, mode, memos, kNoIterator, keys2)
  } else if (isSet(val1)) {
    if (!isSet(val2) ||
        (val1.size !== val2.size && (mode !== kPartial || val1.size < val2.size))) {
      return false
    }
    return keyCheck(val1, val2, mode, memos, kIsSet)
  } else if (isMap(val1)) {
    if (!isMap(val2) ||
        (val1.size !== val2.size && (mode !== kPartial || val1.size < val2.size))) {
      return false
    }
    return keyCheck(val1, val2, mode, memos, kIsMap)
  } else if (isAnyArrayBuffer(val1)) {
    if (!isAnyArrayBuffer(val2)) return false
    if (mode !== kPartial || val1.byteLength === val2.byteLength) {
      if (!areEqualArrayBuffers(val1, val2)) return false
    } else if (!isPartialUint8Array(new Uint8Array(val1), new Uint8Array(val2))) {
      return false
    }
  } else if (isError(val1)) {
    // Do not compare the stack as it might differ even though the error itself
    // is otherwise identical.
    if (!isError(val2) ||
        !isEnumerableOrIdentical(val1, val2, 'message', mode, memos) ||
        !isEnumerableOrIdentical(val1, val2, 'name', mode, memos) ||
        !isEnumerableOrIdentical(val1, val2, 'cause', mode, memos) ||
        !isEnumerableOrIdentical(val1, val2, 'errors', mode, memos)) {
      return false
    }
    const hasOwnVal2Cause = hasOwn(val2, 'cause')
    if ((hasOwnVal2Cause !== hasOwn(val1, 'cause') && (mode !== kPartial || hasOwnVal2Cause))) {
      return false
    }
  } else if (isBoxedPrimitive(val1)) {
    if (!isEqualBoxedPrimitive(val1, val2)) return false
  } else if (isArray(val2) ||
             ArrayBuffer.isView(val2) ||
             isSet(val2) ||
             isMap(val2) ||
             isDate(val2) ||
             isRegExp(val2) ||
             isAnyArrayBuffer(val2) ||
             isBoxedPrimitive(val2) ||
             isNativeError(val2) ||
             val2 instanceof Error) {
    return false
  } else if (isURL(val1)) {
    if (!isURL(val2) || val1.href !== val2.href) return false
  // Where Node compares a KeyObject by `equals()` and a CryptoKey by its extractable flag, algorithm, usages and key
  // object (`isKeyObject(val1)`, `isCryptoKey(val1)`): the classes are not in this module's reach, so both fall through
  // to the key check below, as any other object.
  } else if (isWeakMap(val1) || isWeakSet(val1)) {
    return false
  }

  return keyCheck(val1, val2, mode, memos, kNoIterator)
}

function getEnumerables (val: object, keys: PropertyKey[]): PropertyKey[] {
  return keys.filter((key) => hasEnumerable(val, key))
}

function partialSymbolEquiv (val1: object, val2: object, keys2: PropertyKey[]): boolean {
  const symbolKeys = getOwnSymbols(val2)
  if (symbolKeys.length !== 0) {
    for (const key of symbolKeys) {
      if (hasEnumerable(val2, key)) {
        if (!hasEnumerable(val1, key)) return false
        keys2.push(key)
      }
    }
  }
  return true
}

function keyCheck (val1: any, val2: any, mode: Mode, memos: MemoArg, iterationType: IterationType, keys2?: PropertyKey[]): boolean {
  // For all remaining Object pairs, including Array, objects and Maps,
  // equivalence is determined by having:
  // a) The same number of owned enumerable properties
  // b) The same set of keys/indexes (although not necessarily the same order)
  // c) Equivalent values for every corresponding key/index
  // d) For Sets and Maps, equal contents
  // Note: this accounts for both named and indexed properties on Arrays.
  const isArrayLikeObject = keys2 !== undefined

  if (keys2 === undefined) {
    keys2 = objectKeys(val2)
  }
  let keys1: string[] | undefined

  if (!isArrayLikeObject) {
    // The pair must have the same number of owned properties.
    if (mode === kPartial) {
      if (!partialSymbolEquiv(val1, val2, keys2)) return false
    } else if (keys2.length !== (keys1 = objectKeys(val1)).length) {
      return false
    } else if (mode === kStrict || mode === kStrictWithoutPrototypes) {
      const symbolKeysA = getOwnSymbols(val1)
      if (symbolKeysA.length !== 0) {
        let count = 0
        for (const key of symbolKeysA) {
          if (hasEnumerable(val1, key)) {
            if (!hasEnumerable(val2, key)) return false
            keys2.push(key)
            count++
          } else if (hasEnumerable(val2, key)) {
            return false
          }
        }
        const symbolKeysB = getOwnSymbols(val2)
        if (symbolKeysA.length !== symbolKeysB.length &&
            getEnumerables(val2, symbolKeysB).length !== count) {
          return false
        }
      } else {
        const symbolKeysB = getOwnSymbols(val2)
        if (symbolKeysB.length !== 0 &&
            getEnumerables(val2, symbolKeysB).length !== 0) {
          return false
        }
      }
    }
  }

  if (keys2.length === 0 &&
      (iterationType === kNoIterator ||
        (iterationType === kIsArray && val2.length === 0) ||
        val2.size === 0)) {
    return true
  }

  if (memos === null) {
    return objEquiv(val1, val2, mode, keys1, keys2, memos, iterationType)
  }
  return handleCycles(val1, val2, mode, keys1, keys2, memos, iterationType)
}

function handleCycles (val1: any, val2: any, mode: Mode, keys1: string[] | undefined, keys2: PropertyKey[], memos: MemoArg, iterationType: IterationType): boolean {
  // Use memos to handle cycles.
  if (memos === undefined) {
    memos = {
      set: undefined,
      a: val1,
      b: val2,
      c: undefined,
      d: undefined,
      deep: false
    }
    return objEquiv(val1, val2, mode, keys1, keys2, memos, iterationType)
  }
  if (memos === null) return objEquiv(val1, val2, mode, keys1, keys2, memos, iterationType)

  if (memos.set === undefined) {
    if (!memos.deep) {
      if (memos.a === val1) return memos.b === val2
      if (memos.b === val2) return false
      memos.c = val1
      memos.d = val2
      memos.deep = true
      const result = objEquiv(val1, val2, mode, keys1, keys2, memos, iterationType)
      memos.deep = false
      return result
    }
    memos.set = new Set()
    memos.set.add(memos.a)
    memos.set.add(memos.b)
    memos.set.add(memos.c)
    memos.set.add(memos.d)
  }

  const { set } = memos

  const originalSize = set.size
  set.add(val1)
  set.add(val2)
  if (originalSize !== set.size - 2) {
    return originalSize === set.size
  }

  const areEq = objEquiv(val1, val2, mode, keys1, keys2, memos, iterationType)

  set.delete(val1)
  set.delete(val2)

  return areEq
}

// See https://developer.mozilla.org/en-US/docs/Web/JavaScript/Equality_comparisons_and_sameness#Loose_equality_using
// Sadly it is not possible to detect corresponding values properly in case the
// type is a string, number, bigint or boolean. The reason is that those values
// can match lots of different string values (e.g., 1n == '+00001').
function findLooseMatchingPrimitives (prim: unknown): null | undefined | boolean {
  switch (typeof prim) {
    case 'undefined':
      return null
    case 'object': // Only pass in null as object!
      return undefined
    case 'symbol':
      return false
    case 'string':
      // Loose equal entries exist only if the string is possible to convert to
      // a regular number and not NaN.
      return !Number.isNaN(+prim)
    case 'number':
      return !Number.isNaN(prim)
    default:
      return true
  }
}

function setMightHaveLoosePrim (a: Set<unknown>, b: Set<unknown>, prim: unknown): boolean {
  const altValue = findLooseMatchingPrimitives(prim)
  if (altValue != null) return altValue

  return !b.has(altValue) && a.has(altValue)
}

function mapMightHaveLoosePrim (a: Map<unknown, unknown>, b: Map<unknown, unknown>, prim: unknown, item2: unknown, memo: MemoArg): boolean {
  const altValue = findLooseMatchingPrimitives(prim)
  if (altValue != null) return altValue
  const item1 = a.get(altValue)
  if ((item1 === undefined && !a.has(altValue)) ||
      !innerDeepEqual(item1, item2, kLoose, memo)) {
    return false
  }
  return !b.has(altValue) && innerDeepEqual(item1, item2, kLoose, memo)
}

type Comparator = (val1: any, val2: any, mode: Mode, memo?: MemoArg) => boolean

function partialObjectSetEquiv (array: unknown[], a: Set<unknown>, b: Set<unknown>, mode: Mode, memo: MemoArg): boolean {
  let aPos = 0
  let direction = 1
  let start = 0
  let end = array.length - 1
  for (const val1 of a) {
    aPos++
    if (!b.has(val1)) {
      let innerStart = start
      if (direction === 1) {
        if (innerDeepEqual(val1, array[start], mode, memo)) {
          if (start === end) return true
          start += 1
          continue
        }
        if (start === end) {
          // The last element of set b might match a later element in set a.
          continue
        }
        direction = -1
        innerStart += 1
      }
      let matched = true
      if (!innerDeepEqual(val1, array[end], mode, memo)) {
        direction = 1
        matched = arrayHasEqualElement(array, val1, mode, memo, innerDeepEqual, innerStart, end)
      }
      if (matched) {
        if (start === end) return true
        end -= 1
      }
    }
    if (a.size - aPos <= end - start) return false
  }
  return false
}

function arrayHasEqualElement (array: unknown[], val1: unknown, mode: Mode, memo: MemoArg, comparator: Comparator, start: number, end: number): boolean {
  let matched = false
  for (let i = end - 1; i >= start; i--) {
    if (comparator(val1, array[i], mode, memo)) {
      // Remove the matching element to make sure we do not check that again.
      array.splice(i, 1)
      matched = true
      break
    }
  }
  return matched
}

function setObjectEquiv (array: unknown[], a: Set<unknown>, b: Set<unknown>, mode: Mode, memo: MemoArg): boolean {
  let direction = 1
  let start = 0
  let end = array.length - 1
  const comparator: Comparator = mode !== kLoose ? objectComparisonStart : innerDeepEqual
  const extraChecks = mode === kLoose || array.length !== a.size
  for (const val1 of a) {
    if (extraChecks) {
      if (typeof val1 === 'object') {
        if (b.has(val1)) continue
      } else if (mode !== kLoose || b.has(val1)) {
        continue
      }
    }

    let innerStart = start
    if (direction === 1) {
      if (comparator(val1, array[start], mode, memo)) {
        start += 1
        continue
      }
      if (start === end) return false
      direction = -1
      innerStart += 1
    }
    if (!comparator(val1, array[end], mode, memo)) {
      direction = 1
      if (!arrayHasEqualElement(array, val1, mode, memo, comparator, innerStart, end)) return false
    }
    end -= 1
  }
  return true
}

function compareSmallSets (a: Set<unknown>, b: Set<unknown>, val: unknown, iteratorB: Iterator<unknown>, mode: Mode, memo: MemoArg): boolean {
  const iteratorA = a.values()
  const firstA = iteratorA.next().value
  const first = innerDeepEqual(firstA, val, mode, memo)
  if (first) {
    if (b.size === 1) { // Partial mode && a.size === 1 || b.size === 1
      return true
    }
    const secondA = iteratorA.next().value
    return b.has(secondA) || innerDeepEqual(secondA, iteratorB.next().value, mode, memo)
  }
  return a.size !== 1 && innerDeepEqual(iteratorA.next().value, val, mode, memo) && (
    b.size === 1 || // Partial mode
    b.has(firstA) || // Primitive or reference equal
    innerDeepEqual(firstA, iteratorB.next().value, mode, memo)
  )
}

function setEquiv (a: Set<unknown>, b: Set<unknown>, mode: Mode, memo: MemoArg): boolean {
  // This is a lazily initiated Set of entries which have to be compared
  // pairwise.
  let array: unknown[] | undefined

  const iteratorB = b.values()
  for (const val of iteratorB) {
    if (!a.has(val)) {
      if ((typeof val !== 'object' || val === null) &&
          (mode !== kLoose || !setMightHaveLoosePrim(a, b, val))) {
        return false
      }

      if (array === undefined) {
        if (a.size < 3) {
          return compareSmallSets(a, b, val, iteratorB, mode, memo)
        }
        array = []
      }
      // If the specified value doesn't exist in the second set it's a object
      // (or in loose mode: a non-matching primitive). Find the
      // deep-(mode-)equal element in a set copy to reduce duplicate checks.
      array.push(val)
    }
  }

  if (array === undefined) return true
  if (mode === kPartial) return partialObjectSetEquiv(array, a, b, mode, memo)
  return setObjectEquiv(array, a, b, mode, memo)
}

function partialObjectMapEquiv (array: unknown[], a: Map<unknown, unknown>, b: Map<unknown, unknown>, mode: Mode, memo: MemoArg): boolean {
  let aPos = 0
  let direction = 1
  let start = 0
  let end = array.length - 1
  for (const { 0: key1, 1: item1 } of a) {
    aPos++
    if (typeof key1 === 'object' && key1 !== null) {
      let innerStart = start
      if (direction === 1) {
        const key2 = array[start]
        if (objectComparisonStart(key1, key2, mode, memo) && innerDeepEqual(item1, b.get(key2), mode, memo)) {
          if (start === end) return true
          start += 1
          continue
        }
        if (start === end) {
          // The last element of map b might match a later element in map a.
          continue
        }
        direction = -1
        innerStart += 1
      }
      let matched = true
      const key2 = array[end]
      if (!objectComparisonStart(key1, key2, mode, memo) || !innerDeepEqual(item1, b.get(key2), mode, memo)) {
        direction = 1
        matched = arrayHasEqualMapElement(array, key1, item1, b, mode, memo, objectComparisonStart, innerStart, end)
      }
      if (matched) {
        if (start === end) return true
        end -= 1
      }
    }
    if (a.size - aPos <= end - start) return false
  }
  return false
}

function arrayHasEqualMapElement (array: unknown[], key1: unknown, item1: unknown, b: Map<unknown, unknown>, mode: Mode, memo: MemoArg, comparator: Comparator, start: number, end: number): boolean {
  let matched = false
  for (let i = end - 1; i >= start; i--) {
    const key2 = array[i]
    if (comparator(key1, key2, mode, memo) &&
        innerDeepEqual(item1, b.get(key2), mode, memo)) {
      // Remove the matching element to make sure we do not check that again.
      array.splice(i, 1)
      matched = true
      break
    }
  }
  return matched
}

function mapObjectEquiv (array: unknown[], a: Map<unknown, unknown>, b: Map<unknown, unknown>, mode: Mode, memo: MemoArg): boolean {
  let direction = 1
  let start = 0
  let end = array.length - 1
  const comparator: Comparator = mode !== kLoose ? objectComparisonStart : innerDeepEqual
  const extraChecks = mode === kLoose || array.length !== a.size

  for (const { 0: key1, 1: item1 } of a) {
    if (extraChecks &&
        (typeof key1 !== 'object' || key1 === null) &&
        (mode !== kLoose ||
          (b.has(key1) && innerDeepEqual(item1, b.get(key1), mode, memo)))) { // Mixed mode
      continue
    }

    let innerStart = start
    if (direction === 1) {
      const key2 = array[start]
      if (comparator(key1, key2, mode, memo) && innerDeepEqual(item1, b.get(key2), mode, memo)) {
        start += 1
        continue
      }
      if (start === end) return false
      direction = -1
      innerStart += 1
    }
    const key2 = array[end]
    if ((!comparator(key1, key2, mode, memo) || !innerDeepEqual(item1, b.get(key2), mode, memo))) {
      direction = 1
      if (!arrayHasEqualMapElement(array, key1, item1, b, mode, memo, comparator, innerStart, end)) return false
    }
    end -= 1
  }
  return true
}

function mapEquiv (a: Map<unknown, unknown>, b: Map<unknown, unknown>, mode: Mode, memo: MemoArg): boolean {
  let array: unknown[] | undefined

  for (const { 0: key2, 1: item2 } of b) {
    if (typeof key2 === 'object' && key2 !== null) {
      if (array === undefined) {
        if (a.size === 1) {
          const { 0: key1, 1: item1 } = a.entries().next().value as [unknown, unknown]
          return innerDeepEqual(key1, key2, mode, memo) &&
                  innerDeepEqual(item1, item2, mode, memo)
        }
        array = []
      }
      array.push(key2)
    } else {
      // By directly retrieving the value we prevent another b.has(key2) check in
      // almost all possible cases.
      const item1 = a.get(key2)
      if (((item1 === undefined && !a.has(key2)) ||
          !innerDeepEqual(item1, item2, mode, memo))) {
        if (mode !== kLoose) return false
        // Fast path to detect missing string, symbol, undefined and null
        // keys.
        if (!mapMightHaveLoosePrim(a, b, key2, item2, memo)) return false
        if (array === undefined) {
          array = []
        }
        array.push(key2)
      }
    }
  }

  if (array === undefined) return true

  if (mode === kPartial) return partialObjectMapEquiv(array, a, b, mode, memo)

  return mapObjectEquiv(array, a, b, mode, memo)
}

function partialSparseArrayEquiv (a: any, b: any, mode: Mode, memos: MemoArg, startA: number, startB: number): boolean {
  let aPos = 0
  const keysA = objectKeys(a).slice(startA)
  const keysB = objectKeys(b).slice(startB)
  if (keysA.length < keysB.length) return false
  for (let i = 0; i < keysB.length; i++) {
    const keyB = keysB[i] as string
    while (!innerDeepEqual(a[keysA[aPos] as string], b[keyB], mode, memos)) {
      aPos++
      if (aPos > keysA.length - keysB.length + i) return false
    }
    aPos++
  }
  return true
}

function partialArrayEquiv (a: any, b: any, mode: Mode, memos: MemoArg): boolean {
  let aPos = 0
  for (let i = 0; i < b.length; i++) {
    let isSparse = b[i] === undefined && !hasOwn(b, i)
    if (isSparse) {
      return partialSparseArrayEquiv(a, b, mode, memos, aPos, i)
    }
    while (!(isSparse = a[aPos] === undefined && !hasOwn(a, aPos)) &&
           !innerDeepEqual(a[aPos], b[i], mode, memos)) {
      aPos++
      if (aPos > a.length - b.length + i) return false
    }
    if (isSparse) {
      return partialSparseArrayEquiv(a, b, mode, memos, aPos, i)
    }
    aPos++
  }
  return true
}

function sparseArrayEquiv (a: any, b: any, mode: Mode, memos: MemoArg, i: number): boolean {
  const keysA = objectKeys(a)
  const keysB = objectKeys(b)
  if (keysA.length !== keysB.length) return false
  for (; i < keysB.length; i++) {
    const key = keysB[i] as string
    if ((a[key] === undefined && !hasOwn(a, key)) || !innerDeepEqual(a[key], b[key], mode, memos)) {
      return false
    }
  }
  return true
}

function objEquiv (a: any, b: any, mode: Mode, keys1: string[] | undefined, keys2: PropertyKey[], memos: MemoArg, iterationType: IterationType): boolean {
  // The pair must have equivalent values for every corresponding key.
  if (keys2.length > 0) {
    let i = 0
    // Ordered keys
    if (keys1 !== undefined) {
      for (; i < keys2.length; i++) {
        const key = keys2[i] as PropertyKey
        if (keys1[i] !== key) break
        if (!innerDeepEqual(a[key], b[key], mode, memos)) return false
      }
    }
    // Unordered keys
    for (; i < keys2.length; i++) {
      const key = keys2[i] as PropertyKey
      const descriptor = Object.getOwnPropertyDescriptor(a, key)
      if (!descriptor?.enumerable ||
          !innerDeepEqual(descriptor.value !== undefined ? descriptor.value : a[key], b[key], mode, memos)) {
        return false
      }
    }
  }

  if (iterationType === kIsArray) {
    if (mode === kPartial) return partialArrayEquiv(a, b, mode, memos)
    for (let i = 0; i < a.length; i++) {
      if (b[i] === undefined) {
        if (!hasOwn(b, i)) return sparseArrayEquiv(a, b, mode, memos, i)
        if (a[i] !== undefined || !hasOwn(a, i)) return false
      } else if (a[i] === undefined || !innerDeepEqual(a[i], b[i], mode, memos)) {
        return false
      }
    }
  } else if (iterationType === kIsSet) {
    if (!setEquiv(a, b, mode, memos)) return false
  } else if (iterationType === kIsMap) {
    if (!mapEquiv(a, b, mode, memos)) return false
  }

  return true
}

// Only handle cycles when they are detected: the first run records nothing, and a throw (the stack overflow of a cycle,
// or a getter that throws) runs the comparison again with the pairs recorded, which stays so for every later comparison.
let detectCycles = function (val1: unknown, val2: unknown, mode: Mode): boolean {
  try {
    return innerDeepEqual(val1, val2, mode, null)
  } catch {
    detectCycles = innerDeepEqual
    return innerDeepEqual(val1, val2, mode, undefined)
  }
}

/** Loose (`assert.deepEqual`) when `strict` is false, strict (`assert.deepStrictEqual`) when it is true. */
export function isDeepEqual (a: unknown, b: unknown, strict: boolean): boolean {
  return detectCycles(a, b, strict ? kStrict : kLoose)
}

/**
 * `util.isDeepStrictEqual`; a truthy `skipPrototype` compares prototypes no more, as `assert.Assert`'s option of that
 * name. Node's is a method of an object literal, so it is no constructor and has no `prototype`.
 */
export const isDeepStrictEqual = {
  isDeepStrictEqual (a: unknown, b: unknown, skipPrototype?: boolean): boolean {
    if (skipPrototype) return detectCycles(a, b, kStrictWithoutPrototypes)
    return detectCycles(a, b, kStrict)
  }
}.isDeepStrictEqual

/** `assert.partialDeepStrictEqual`: whether `expected` is contained in `actual`, strictly. */
export function isPartialStrictEqual (actual: unknown, expected: unknown): boolean {
  return detectCycles(actual, expected, kPartial)
}
