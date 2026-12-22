// `util` module target (module-map.ts). Node's own code supplies format, formatWithOptions, inspect,
// stripVTControlCharacters, styleText and debuglog (util-inspect.ts and the files beside it), the deep comparisons
// (deep-equal.ts), parseArgs, MIMEType, diff, parseEnv, getCallSites, callbackify, deprecate, the system errors and the
// abort helpers (the util-*.ts files beside this one). The `util` package supplies isArray, _extend, the legacy isX
// helpers and the base of `types`. This file adds what the package gets wrong or predates: a promisify keyed on Node's
// registry symbol (the package's own is a private Symbol no library can set), inherits with Node's setPrototypeOf
// semantics (the package's `inherits` replaces the prototype, dropping methods already on it), the TextEncoder and
// TextDecoder Node re-exports, toUSVString, and the `types` checks of a kind with an internal slot (brand-checks.ts: the
// package answers from a tag or a prototype, which an impostor carries). README.md's Design notes has why the package
// is used despite its dependency tree. `timers/promises` is imported for what it registers as it loads: the page's `setTimeout`
// and `setImmediate` hand its two functions to `promisify` under the custom symbol (globals.ts), as Node's do, and a realm that
// loads `util` without `timers` must find them there.

import utilPackage from 'util/util.js'
import { invalidArgType, invalidProperty } from '../arg-errors.js'
import { registerFormat, registerParseEnv, registerPart } from './process-slots.js'
import * as brandChecks from './brand-checks.js'
import { isDeepStrictEqual } from './deep-equal.js'
import { parseEnv } from './dotenv.js'
import { isKeyObject } from './key-object-check.js'
import { nodeModule } from './module-proxy.js'
import './timers-promises.js'
import { aborted, transferableAbortController, transferableAbortSignal } from './util-abort.js'
import { getCallSites, setTraceSigInt } from './util-call-sites.js'
import { callbackify } from './util-callbackify.js'
import { debuglog } from './util-debuglog.js'
import { deprecate } from './util-deprecate.js'
import { diff } from './util-diff.js'
import { format, formatWithOptions } from './util-format.js'
import { inspect } from './util-inspect.js'
import { stripVTControlCharacters } from './util-inspect-width.js'
import { MIMEParams, MIMEType } from './util-mime.js'
import { parseArgs } from './util-parse-args.js'
import { styleText } from './util-style.js'
import { _errnoException, _exceptionWithHostPort, getSystemErrorMap, getSystemErrorMessage, getSystemErrorName } from './util-system-errors.js'
import { pinNames } from '../pin-names.js'

// Typed as `Function`, matching @types/node's own signature for
// util.inherits -- callers pass an ordinary pre-ES6-class constructor
// function, called both as `new Ctor()` and, by some libraries, plain
// (`Ctor.call(this, ...)`), so a `new (...) => unknown` signature would
// reject calls this shim must accept.

export function inherits (ctor: Function, superCtor: Function): void {
  if (ctor === undefined || ctor === null) {
    throw invalidArgType('ctor', 'of type function', ctor)
  }
  if (superCtor === undefined || superCtor === null) {
    throw invalidArgType('superCtor', 'of type function', superCtor)
  }
  if (superCtor.prototype === undefined) {
    throw invalidProperty('superCtor.prototype', 'of type object', superCtor.prototype)
  }

  Object.defineProperty(ctor, 'super_', { value: superCtor, writable: true, configurable: true })
  Object.setPrototypeOf(ctor.prototype as object, superCtor.prototype as object)
}

const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom')

type Callback = (error: unknown, ...values: unknown[]) => void

/** Node's util.promisify: the callback's first value resolves the promise; a function carrying a custom form under the registry symbol gets that form back. */
export function promisify<T extends Function> (original: T): (...args: unknown[]) => Promise<unknown> {
  if (typeof original !== 'function') throw invalidArgType('original', 'of type function', original)
  const custom = (original as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM]
  if (custom) {
    if (typeof custom !== 'function') throw invalidProperty('util.promisify.custom', 'of type function', custom)
    // orivon:locked-global -- `custom` is the function an app set under the symbol, never a page global; Node marks it as its own result, not enumerable and not writable
    return Object.defineProperty(custom, PROMISIFY_CUSTOM, { value: custom, enumerable: false, writable: false, configurable: true }) as (...args: unknown[]) => Promise<unknown>
  }
  function promisified (this: unknown, ...args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const callback: Callback = (error, ...values) => { if (error) reject(error); else resolve(values[0]) }
      Reflect.apply(original, this, [...args, callback])
    })
  }
  Object.setPrototypeOf(promisified, Object.getPrototypeOf(original) as object)
  // orivon:locked-global -- `promisified` is the function an app is handed, never a page global; the symbol names it as its own custom form, not enumerable and not writable, as Node does
  Object.defineProperty(promisified, PROMISIFY_CUSTOM, { value: promisified, enumerable: false, writable: false, configurable: true })
  // orivon:locked-global -- `promisified` is the function an app is handed, never a page global; it takes `original`'s own descriptors as they are, as Node does
  Object.defineProperties(promisified, Object.getOwnPropertyDescriptors(original))
  return promisified
}
promisify.custom = PROMISIFY_CUSTOM

export const TextEncoder = globalThis.TextEncoder
export const TextDecoder = globalThis.TextDecoder
// Real on the package's default export only: named here too, so a bundled
// CommonJS require()'s namespace (which never sees the default) carries them. Node 24 warns when either is first called.
export const isArray = deprecate(utilPackage.isArray, 'The `util.isArray` API is deprecated. Please use `Array.isArray()` instead.', 'DEP0044')
export const _extend = deprecate(utilPackage._extend, 'The `util._extend` API is deprecated. Please use Object.assign() instead.', 'DEP0060')

export { debuglog as debug }
export {
  aborted,
  callbackify,
  debuglog,
  deprecate,
  diff,
  format,
  formatWithOptions,
  getCallSites,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  inspect,
  isDeepStrictEqual,
  MIMEParams,
  MIMEType,
  parseArgs,
  parseEnv,
  setTraceSigInt,
  stripVTControlCharacters,
  styleText,
  transferableAbortController,
  transferableAbortSignal,
  _errnoException,
  _exceptionWithHostPort
}
/** Node's `util.toUSVString`: the text of `input` with each unpaired surrogate replaced by U+FFFD. */
export function toUSVString (input: unknown): string {
  return (`${input as string}` as string & { toWellFormed: () => string }).toWellFormed()
}

// What `process` reads of util as it runs: `format` for its warnings and `parseEnv` for `loadEnvFile`.
registerFormat(format)
registerParseEnv(parseEnv)
/**
 * The `util` package throws for these three, which need engine internals. A library that asks (a
 * request timer asks `isProxy(socket)` for every socket it sees) must get an answer: a Proxy cannot
 * be told from its target in userland, so it is never reported, and no native external exists here.
 * A module namespace object does announce itself through its string tag.
 */
export const types = nodeModule('util.types', {
  ...utilPackage.types,
  ...brandChecks,
  isKeyObject,
  isProxy: (_value: unknown): boolean => false,
  isExternal: (_value: unknown): boolean => false,
  isModuleNamespaceObject: (value: unknown): boolean => typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === '[object Module]'
})

registerPart('util.types', types)

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/util.js'

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('util', {
  ...utilPackage,
  _extend,
  aborted,
  callbackify,
  debug: debuglog,
  debuglog,
  deprecate,
  diff,
  format,
  formatWithOptions,
  getCallSites,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  inherits,
  inspect,
  isArray,
  isDeepStrictEqual,
  MIMEParams,
  MIMEType,
  parseArgs,
  parseEnv,
  promisify,
  setTraceSigInt,
  stripVTControlCharacters,
  styleText,
  TextDecoder,
  TextEncoder,
  toUSVString,
  transferableAbortController,
  transferableAbortSignal,
  types,
  _errnoException,
  _exceptionWithHostPort
}), {
  MIMEParams: 'MIMEParams',
  MIMEType: 'MIMEType',
  _errnoException: '_errnoException',
  _exceptionWithHostPort: '_exceptionWithHostPort',
  _extend: 'deprecated',
  aborted: 'aborted',
  callbackify: 'callbackify',
  debuglog: 'debuglog',
  deprecate: 'deprecate',
  diff: 'diff',
  format: 'format',
  formatWithOptions: 'formatWithOptions',
  getCallSites: 'getCallSites',
  getSystemErrorMap: 'getSystemErrorMap',
  getSystemErrorMessage: 'getSystemErrorMessage',
  getSystemErrorName: 'getSystemErrorName',
  inherits: 'inherits',
  inspect: 'inspect',
  isArray: 'deprecated',
  parseArgs: 'parseArgs',
  parseEnv: 'parseEnv',
  promisify: 'promisify',
  setTraceSigInt: 'setTraceSigInt',
  stripVTControlCharacters: 'stripVTControlCharacters',
  styleText: 'styleText',
  toUSVString: 'toUSVString',
  transferableAbortController: 'transferableAbortController',
  transferableAbortSignal: 'transferableAbortSignal',
  'types.isAnyArrayBuffer': 'isAnyArrayBuffer',
  'types.isArgumentsObject': 'isArgumentsObject',
  'types.isArrayBufferView': 'isView',
  'types.isAsyncFunction': 'isAsyncFunction',
  'types.isBigInt64Array': 'isBigInt64Array',
  'types.isBigIntObject': 'isBigIntObject',
  'types.isBigUint64Array': 'isBigUint64Array',
  'types.isBooleanObject': 'isBooleanObject',
  'types.isBoxedPrimitive': 'isBoxedPrimitive',
  'types.isCryptoKey': 'isCryptoKey',
  'types.isFloat16Array': 'isFloat16Array',
  'types.isFloat32Array': 'isFloat32Array',
  'types.isFloat64Array': 'isFloat64Array',
  'types.isGeneratorFunction': 'isGeneratorFunction',
  'types.isGeneratorObject': 'isGeneratorObject',
  'types.isInt16Array': 'isInt16Array',
  'types.isInt32Array': 'isInt32Array',
  'types.isInt8Array': 'isInt8Array',
  'types.isMapIterator': 'isMapIterator',
  'types.isNativeError': 'isNativeError',
  'types.isNumberObject': 'isNumberObject',
  'types.isPromise': 'isPromise',
  'types.isSetIterator': 'isSetIterator',
  'types.isStringObject': 'isStringObject',
  'types.isSymbolObject': 'isSymbolObject',
  'types.isTypedArray': 'isTypedArray',
  'types.isUint16Array': 'isUint16Array',
  'types.isUint32Array': 'isUint32Array',
  'types.isUint8Array': 'isUint8Array',
  'types.isUint8ClampedArray': 'isUint8ClampedArray'
})
