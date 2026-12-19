// `util` module target (module-map.ts). The `util` package supplies types, deprecate, callbackify and the legacy isX
// helpers: the parts most costly to get right by hand. Node's own engine supplies format, formatWithOptions, inspect,
// stripVTControlCharacters, styleText and debuglog (util-inspect.ts and the files beside it). This file adds what the
// package gets wrong or predates: a promisify keyed on Node's registry symbol
// (the package's own is a private Symbol no library can set), inherits with
// Node's setPrototypeOf semantics (the package's `inherits` replaces the
// prototype, dropping methods already on it), isDeepStrictEqual, the
// TextEncoder/TextDecoder Node re-exports, and the `types` checks of a kind with an internal slot (brand-checks.ts: the
// package answers from a tag or a prototype, which an impostor carries). README.md's Design notes has why
// the package is used despite its dependency tree.

import utilPackage from 'util/util.js'
import { nodeModule } from './module-proxy.js'
// util-a
import { debuglog } from './util-debuglog.js'
import { format, formatWithOptions } from './util-format.js'
import { inspect } from './util-inspect.js'
import { stripVTControlCharacters } from './util-inspect-width.js'
import { styleText } from './util-style.js'
// util-b
import { diff } from './util-diff.js'
import { MIMEParams, MIMEType } from './util-mime.js'
import { parseEnv } from './dotenv.js'
import { getCallSites, setTraceSigInt } from './util-call-sites.js'
// util-c
import { isDeepStrictEqual } from './deep-equal.js'
import { parseArgs } from './util-parse-args.js'
// util-d
import { aborted, transferableAbortController, transferableAbortSignal } from './util-abort.js'
import { callbackify } from './util-callbackify.js'
import { deprecate } from './util-deprecate.js'
import { _errnoException, _exceptionWithHostPort, getSystemErrorMap, getSystemErrorMessage, getSystemErrorName } from './util-system-errors.js'
import * as brandChecks from './brand-checks.js'

// Typed as `Function`, matching @types/node's own signature for
// util.inherits -- callers pass an ordinary pre-ES6-class constructor
// function, called both as `new Ctor()` and, by some libraries, plain
// (`Ctor.call(this, ...)`), so a `new (...) => unknown` signature would
// reject calls this shim must accept.

export function inherits (ctor: Function, superCtor: Function): void {
  if (ctor === undefined || ctor === null) {
    throw new TypeError('The "ctor" argument must be of type function')
  }
  if (superCtor === undefined || superCtor === null) {
    throw new TypeError('The "superCtor" argument must be of type function')
  }
  if (superCtor.prototype === undefined) {
    throw new TypeError('The "superCtor.prototype" property must be of type object')
  }

  Object.defineProperty(ctor, 'super_', { value: superCtor, writable: true, configurable: true })
  Object.setPrototypeOf(ctor.prototype as object, superCtor.prototype as object)
}

const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom')

type Callback = (error: unknown, ...values: unknown[]) => void

function notAFunction (name: string, value: unknown): TypeError & { code: string } {
  return Object.assign(new TypeError(`The "${name}" argument must be of type function. Received ${typeof value}`), { code: 'ERR_INVALID_ARG_TYPE' })
}

/** Node's util.promisify: the callback's first value resolves the promise; a function carrying a custom form under the registry symbol gets that form back. */
export function promisify<T extends Function> (original: T): (...args: unknown[]) => Promise<unknown> {
  if (typeof original !== 'function') throw notAFunction('original', original)
  const custom = (original as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM]
  if (custom !== undefined) {
    if (typeof custom !== 'function') throw notAFunction('util.promisify.custom', custom)
    return custom as (...args: unknown[]) => Promise<unknown>
  }
  function promisified (this: unknown, ...args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const callback: Callback = (error, ...values) => { if (error !== null && error !== undefined) reject(error); else resolve(values[0]) }
      Reflect.apply(original, this, [...args, callback])
    })
  }
  Object.setPrototypeOf(promisified, Object.getPrototypeOf(original) as object)
  // orivon:locked-global -- `promisified` is the function an app is handed, never a page global; it takes `original`'s own descriptors as they are, as Node does
  Object.defineProperties(promisified, Object.getOwnPropertyDescriptors(original))
  ;(promisified as unknown as Record<symbol, unknown>)[PROMISIFY_CUSTOM] = promisified
  return promisified
}
promisify.custom = PROMISIFY_CUSTOM

export const TextEncoder = globalThis.TextEncoder
export const TextDecoder = globalThis.TextDecoder
// Real on the package's default export only: named here too, so a bundled
// CommonJS require()'s namespace (which never sees the default) carries them.
export const isArray = utilPackage.isArray
export const _extend = utilPackage._extend

// The named exports and the members of the default export are grouped by the names built together, so a block
// changes without touching its neighbours: util-a the inspect engine and what formats through it (format, inspect,
// debuglog, styleText), util-b MIME types, diff, dotenv and call sites, util-c deep comparison and argument
// parsing, util-d system errors, deprecation, abort signals and the type checks.
// util-a
export { debuglog, debuglog as debug, format, formatWithOptions, inspect, stripVTControlCharacters, styleText }
// util-b
export { diff }
export { getCallSites }
export { MIMEParams }
export { MIMEType }
export { parseEnv }
export { setTraceSigInt }
// util-c
export { isDeepStrictEqual, parseArgs }
// util-d
export {
  aborted,
  callbackify,
  deprecate,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  transferableAbortController,
  transferableAbortSignal,
  _errnoException,
  _exceptionWithHostPort
}
/** Node's `util.toUSVString`: the text of `input` with each unpaired surrogate replaced by U+FFFD. */
export function toUSVString (input: unknown): string {
  return (`${input as string}` as string & { toWellFormed: () => string }).toWellFormed()
}
/**
 * The `util` package throws for these three, which need engine internals. A library that asks (a
 * request timer asks `isProxy(socket)` for every socket it sees) must get an answer: a Proxy cannot
 * be told from its target in userland, so it is never reported, and no native external exists here.
 * A module namespace object does announce itself through its string tag.
 */
export const types = nodeModule('util.types', {
  ...utilPackage.types,
  ...brandChecks,
  isProxy: (_value: unknown): boolean => false,
  isExternal: (_value: unknown): boolean => false,
  isModuleNamespaceObject: (value: unknown): boolean => typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === '[object Module]'
})

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/util.js'

export default nodeModule('util', {
  ...utilPackage,
  // util-a
  debug: debuglog,
  debuglog,
  format,
  formatWithOptions,
  inspect,
  stripVTControlCharacters,
  styleText,
  // util-b
  diff,
  getCallSites,
  MIMEParams,
  MIMEType,
  parseEnv,
  setTraceSigInt,
  // util-c
  isDeepStrictEqual,
  parseArgs,
  // util-d
  aborted,
  callbackify,
  deprecate,
  getSystemErrorMap,
  getSystemErrorMessage,
  getSystemErrorName,
  toUSVString,
  transferableAbortController,
  transferableAbortSignal,
  _errnoException,
  _exceptionWithHostPort,
  types,
  // in no block
  inherits,
  promisify,
  TextEncoder,
  TextDecoder
})
