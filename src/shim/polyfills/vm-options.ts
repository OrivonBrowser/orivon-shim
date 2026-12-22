// The options `vm` takes, checked as Node checks them: the same ERR_INVALID_ARG_TYPE and ERR_OUT_OF_RANGE wording, in
// the same order. Nothing here runs code.

import { invalidArgType, invalidOption, outOfRangeError, receivedText } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { DONT_CONTEXTIFY, USE_MAIN_CONTEXT_DEFAULT_LOADER } from './vm-constants.js'

/** Whether `value` is `vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER`: that symbol itself, as Node compares it, never one that only reads alike. */
export function isMainContextLoader (value: unknown): boolean {
  return value === USE_MAIN_CONTEXT_DEFAULT_LOADER
}

/** Whether `value` is `vm.constants.DONT_CONTEXTIFY`: that symbol itself, as Node compares it, never one that only reads alike. */
export function isDontContextify (value: unknown): boolean {
  return value === DONT_CONTEXTIFY
}

/** What a dynamic `import()` in a script asks: Node's callback, called with the specifier, the script and the import attributes. */
export type ImportCallback = (specifier: string, script: unknown, attributes: Record<string, string>) => unknown

export interface ScriptOptions {
  readonly filename: string | undefined
  readonly lineOffset: number
  readonly columnOffset: number
  readonly cachedData: ArrayBufferView | undefined
  readonly produceCachedData: boolean
  readonly importModuleDynamically: ImportCallback | 'main' | undefined
}

export interface RunOptions {
  readonly displayErrors: boolean
  readonly timeout: number | undefined
  readonly breakOnSigint: boolean
}

export interface ContextOptions {
  readonly name: string | undefined
  readonly origin: string | undefined
  readonly strings: boolean
  readonly wasm: boolean
  readonly microtaskMode: 'afterEvaluate' | undefined
}

type Bag = Record<string, unknown>

/** An options argument that is an object: `undefined` is none, a string is a file name where Node takes one. */
export function optionsBag (options: unknown, name = 'options', filenameString = true): Bag {
  if (options === undefined) return {}
  if (typeof options === 'string' && filenameString) return { filename: options }
  if (typeof options !== 'object' || options === null) throw invalidArgType(name, 'of type object', options)
  return options as Bag
}

function optionalType (bag: Bag, key: string, type: 'string' | 'number' | 'boolean', label = key): void {
  const value = bag[key]
  if (value !== undefined && typeof value !== type) throw invalidOption(label, `of type ${type}`, value)
}

function integer (bag: Bag, key: string, low: number, high: number, label = key): number | undefined {
  const value = bag[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number') throw invalidOption(label, 'of type number', value)
  if (!Number.isInteger(value)) throw outOfRangeError(`options.${label}`, 'an integer', value)
  if (value < low || value > high) throw outOfRangeError(`options.${label}`, `>= ${low} && <= ${high}`, value)
  return value
}

/** The options of `new vm.Script`: a string is the file name. */
export function scriptOptions (options: unknown): ScriptOptions {
  const bag = options === undefined ? {} : typeof options === 'string' ? { filename: options } : optionsBag(options)
  optionalType(bag, 'filename', 'string')
  const lineOffset = integer(bag, 'lineOffset', -2147483648, 2147483647) ?? 0
  const columnOffset = integer(bag, 'columnOffset', -2147483648, 2147483647) ?? 0
  const cachedData = bag.cachedData
  if (cachedData !== undefined && !ArrayBuffer.isView(cachedData)) throw invalidOption('cachedData', 'an instance of Buffer, TypedArray, or DataView', cachedData)
  optionalType(bag, 'produceCachedData', 'boolean')
  const loader = bag.importModuleDynamically
  if (loader !== undefined && typeof loader !== 'function' && !isMainContextLoader(loader)) throw invalidOption('importModuleDynamically', 'of type function', loader)
  return {
    filename: bag.filename as string | undefined,
    lineOffset,
    columnOffset,
    cachedData: cachedData as ArrayBufferView | undefined,
    produceCachedData: bag.produceCachedData === true,
    importModuleDynamically: loader === undefined ? undefined : typeof loader === 'function' ? loader as ImportCallback : 'main'
  }
}

/**
 * The options of a run: `displayErrors`, `timeout` (vm-timeout.ts) and `breakOnSigint`, which changes nothing: no signal
 * reaches a page while a synchronous run holds its thread.
 */
export function runOptions (options: unknown, filenameString = false): RunOptions {
  const bag = optionsBag(options, 'options', filenameString)
  optionalType(bag, 'displayErrors', 'boolean')
  const timeout = integer(bag, 'timeout', 1, 4294967295)
  optionalType(bag, 'breakOnSigint', 'boolean')
  return { displayErrors: bag.displayErrors !== false, timeout, breakOnSigint: bag.breakOnSigint === true }
}

function microtaskModeOf (value: unknown, label: string): 'afterEvaluate' | undefined {
  if (value === undefined || value === 'afterEvaluate') return value
  const shown = typeof value === 'string' ? `'${value}'` : receivedText(value).replace(/^Received /, '')
  throw codedError(TypeError, 'ERR_INVALID_ARG_VALUE', `The property 'options.${label}' must be one of: 'afterEvaluate', undefined. Received ${shown}`)
}

/**
 * The options that make a context. `createContext` names them `name`, `origin` and `codeGeneration`; the calls that make
 * one for a script (`runInNewContext`) name them `contextName`, `contextOrigin` and `contextCodeGeneration`.
 */
export function contextOptions (options: unknown, forScript: boolean): ContextOptions {
  const bag = optionsBag(options, 'options', false)
  const nameKey = forScript ? 'contextName' : 'name'
  const originKey = forScript ? 'contextOrigin' : 'origin'
  const generationKey = forScript ? 'contextCodeGeneration' : 'codeGeneration'
  optionalType(bag, nameKey, 'string')
  optionalType(bag, originKey, 'string')
  const generation = bag[generationKey]
  if (generation !== undefined && (typeof generation !== 'object' || generation === null)) throw invalidOption(generationKey, 'of type object', generation)
  const generationBag = (generation ?? {}) as Bag
  if (generationBag.strings !== undefined && typeof generationBag.strings !== 'boolean') throw invalidOption(`${generationKey}.strings`, 'of type boolean', generationBag.strings)
  if (generationBag.wasm !== undefined && typeof generationBag.wasm !== 'boolean') throw invalidOption(`${generationKey}.wasm`, 'of type boolean', generationBag.wasm)
  const microtaskMode = microtaskModeOf(bag.microtaskMode, 'microtaskMode')
  return {
    name: bag[nameKey] as string | undefined,
    origin: bag[originKey] as string | undefined,
    strings: generationBag.strings !== false,
    wasm: generationBag.wasm !== false,
    microtaskMode
  }
}
