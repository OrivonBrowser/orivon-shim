// `util/types` module target (module-map.ts): the `util` package's types
// object, as default export and as named members.

import { types } from './util.js'
import { pinNames } from '../pin-names.js'

export const {
  isAnyArrayBuffer, isArgumentsObject, isArrayBuffer, isArrayBufferView, isAsyncFunction, isBigInt64Array,
  isBigUint64Array, isBooleanObject, isBoxedPrimitive, isDataView, isDate, isFloat32Array, isFloat64Array,
  isGeneratorFunction, isGeneratorObject, isInt8Array, isInt16Array, isInt32Array, isMap, isMapIterator,
  isNativeError, isNumberObject, isPromise, isRegExp, isSet, isSetIterator, isSharedArrayBuffer, isStringObject,
  isSymbolObject, isProxy, isExternal, isModuleNamespaceObject, isTypedArray, isUint8Array, isUint8ClampedArray, isUint16Array, isUint32Array, isWeakMap, isWeakSet,
  isCryptoKey,
  isFloat16Array,
  isBigIntObject,
  isKeyObject
} = types

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(types, {
  isAnyArrayBuffer: 'isAnyArrayBuffer',
  isArgumentsObject: 'isArgumentsObject',
  isArrayBufferView: 'isView',
  isAsyncFunction: 'isAsyncFunction',
  isBigInt64Array: 'isBigInt64Array',
  isBigIntObject: 'isBigIntObject',
  isBigUint64Array: 'isBigUint64Array',
  isBooleanObject: 'isBooleanObject',
  isBoxedPrimitive: 'isBoxedPrimitive',
  isCryptoKey: 'isCryptoKey',
  isFloat16Array: 'isFloat16Array',
  isFloat32Array: 'isFloat32Array',
  isFloat64Array: 'isFloat64Array',
  isGeneratorFunction: 'isGeneratorFunction',
  isGeneratorObject: 'isGeneratorObject',
  isInt16Array: 'isInt16Array',
  isInt32Array: 'isInt32Array',
  isInt8Array: 'isInt8Array',
  isMapIterator: 'isMapIterator',
  isNativeError: 'isNativeError',
  isNumberObject: 'isNumberObject',
  isPromise: 'isPromise',
  isSetIterator: 'isSetIterator',
  isStringObject: 'isStringObject',
  isSymbolObject: 'isSymbolObject',
  isTypedArray: 'isTypedArray',
  isUint16Array: 'isUint16Array',
  isUint32Array: 'isUint32Array',
  isUint8Array: 'isUint8Array',
  isUint8ClampedArray: 'isUint8ClampedArray'
})
