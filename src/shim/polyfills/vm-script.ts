// `vm.Script` and the calls that run a script: in the page's own context, as an indirect eval runs it, or in a context
// of `vm.createContext` (vm-context.ts). Code strings run only where the served policy admits `'unsafe-eval'`: under a
// policy that does not, the engine's own EvalError reaches the caller untouched.

import { carriedOnce } from '../async-context/run-time.js'
import { invalidArgType } from '../arg-errors.js'
import { Buffer } from './buffer.js'
import { evaluateInPage } from './vm-page-lexicals.js'
import { contextRecordOf, evaluateIn, isContext, makeContext, type ContextRecord } from './vm-context.js'
import { optionsBag, runOptions, scriptOptions, type ScriptOptions } from './vm-options.js'
import { analyseScript, frameText, type ScriptAnalysis } from './vm-source.js'
import { instrument, runWithTimeout } from './vm-timeout.js'

type ShimBuffer = InstanceType<typeof Buffer>

const indirectEval = globalThis.eval

/** The first bytes of the data `createCachedData` returns: it is the shim's own, not the engine's, and says which source it was made for. */
const CACHE_MAGIC = [0x4f, 0x56, 0x4d, 0x43, 1]

/** The bytes `Script#createCachedData` returns for a source: a marker and the source's length, which is what the engine's own check compares. */
export function cachedDataFor (source: string): ShimBuffer {
  const data = Buffer.alloc(CACHE_MAGIC.length + 4)
  data.set(CACHE_MAGIC, 0)
  data.writeUInt32LE(source.length, CACHE_MAGIC.length)
  return data
}

/**
 * Whether `cachedData` was refused for `source`: the data the engine itself produced is not something a page can read,
 * so anything but the shim's own bytes for a source of the same length is, as the engine refuses data made for another
 * source or by another build.
 */
export function cachedDataRejected (source: string, cachedData: ArrayBufferView): boolean {
  const bytes = new Uint8Array(cachedData.buffer, cachedData.byteOffset, cachedData.byteLength)
  if (bytes.length !== CACHE_MAGIC.length + 4 || CACHE_MAGIC.some((byte, index) => bytes[index] !== byte)) return true
  return new DataView(cachedData.buffer, cachedData.byteOffset, cachedData.byteLength).getUint32(CACHE_MAGIC.length, true) !== source.length
}

const sources = new WeakMap<object, string>()

/** What `Script` stands on in Node, so `createCachedData` is not an own member of `Script.prototype` there either. */
class ContextifyScript {
  /** The bytes `new Script(code, { cachedData })` accepts for this source: the shim's own marker, not engine data. */
  createCachedData (): ShimBuffer {
    return cachedDataFor(sources.get(this) as string)
  }
}

/** `new vm.Script(code, options)`: a script read once and run any number of times, in the page's own context or in a context. */
export class Script extends ContextifyScript {
  declare cachedData?: ShimBuffer
  declare cachedDataProduced?: boolean
  declare cachedDataRejected?: boolean
  declare sourceURL: string | undefined
  declare sourceMapURL: string | undefined
  readonly #source: string
  readonly #options: ScriptOptions
  readonly #analysis: ScriptAnalysis
  #timed: { source: string, analysis: ScriptAnalysis } | undefined

  constructor (code: unknown, options?: unknown) {
    super()
    const source = `${code as string}`
    const parsed = scriptOptions(options)
    this.#analysis = analyseScript(source)
    sources.set(this, source)
    this.#source = source
    this.#options = parsed
    if (parsed.cachedData !== undefined) this.cachedDataRejected = cachedDataRejected(source, parsed.cachedData)
    if (parsed.produceCachedData) {
      this.cachedData = cachedDataFor(source)
      this.cachedDataProduced = true
    }
    this.sourceURL = this.#analysis.sourceURL
    this.sourceMapURL = this.#analysis.sourceMapURL
  }

  /** The text and analysis a run with a `timeout` uses: the script with its clock checks. */
  #withChecks (): { source: string, analysis: ScriptAnalysis } {
    if (this.#timed === undefined) {
      const source = instrument(this.#source)
      this.#timed = { source, analysis: analyseScript(source) }
    }
    return this.#timed
  }

  /** Runs the script in the page's own context, as an indirect eval does. */
  runInThisContext (options?: unknown): unknown {
    const { timeout } = runOptions(options)
    const { source, analysis } = timeout === undefined ? { source: this.#source, analysis: this.#analysis } : this.#withChecks()
    const run = (): unknown => evaluateInPage(analysis, source, (text) => indirectEval(frameText(carriedOnce(analysis, text), this.#options, this.#analysis.sourceURL !== undefined)))
    return timeout === undefined ? run() : runWithTimeout(timeout, run)
  }

  /** Runs the script in a context `vm.createContext` made. */
  runInContext (contextifiedObject?: unknown, options?: unknown): unknown {
    const record = validateContext(contextifiedObject)
    const { timeout } = runOptions(options)
    const { source, analysis } = timeout === undefined ? { source: this.#source, analysis: this.#analysis } : this.#withChecks()
    const run = (): unknown => evaluateIn(record, source, {
      filename: this.#options.filename,
      lineOffset: this.#options.lineOffset,
      columnOffset: this.#options.columnOffset,
      analysis,
      importModuleDynamically: this.#options.importModuleDynamically,
      script: this
    })
    return timeout === undefined ? run() : runWithTimeout(timeout, run)
  }

  /** Runs the script in a context made for the call: `contextObject`, made one, or a new object. */
  runInNewContext (contextObject?: unknown, options?: unknown): unknown {
    const context = makeContext(contextObject, options === undefined || options === null ? undefined : optionsBag(options, 'options', false), true)
    return this.runInContext(context, options)
  }
}

/** The context of a `contextifiedObject` argument, or the TypeError Node throws for a value that is not one. */
function validateContext (contextifiedObject: unknown): ContextRecord {
  if (!isContext(contextifiedObject)) throw invalidArgType('contextifiedObject', 'an vm.Context', contextifiedObject)
  return contextRecordOf(contextifiedObject) as ContextRecord
}

/** What a top-level call's `options` argument is: a string is the file name, any other value is spread as an object is. */
function optionsOfCall (options: unknown): Record<string, unknown> {
  return typeof options === 'string' ? { filename: options } : { ...(options as object) }
}

/** `vm.createScript(code, options)`. */
export function createScript (code: unknown, options?: unknown): Script {
  return new Script(code, options)
}

/** `vm.runInThisContext(code, options)`: `code` run in the page's own context, as an indirect eval runs it, after it has been read as a script (the file name is appended to text nothing has read otherwise). */
export function runInThisContext (code: unknown, options?: unknown): unknown {
  const bag = optionsBag(options)
  return createScript(code, bag).runInThisContext(bag)
}

/** `vm.runInContext(code, contextifiedObject, options)`. */
export function runInContext (code: unknown, contextifiedObject: unknown, options?: unknown): unknown {
  validateContext(contextifiedObject)
  const bag = optionsOfCall(options)
  return createScript(code, bag).runInContext(contextifiedObject, bag)
}

/** `vm.runInNewContext(code, contextObject, options)`: `contextObject` is made a context, or a new object is. */
export function runInNewContext (code: unknown, contextObject?: unknown, options?: unknown): unknown {
  const bag = optionsOfCall(options)
  const context = makeContext(contextObject, bag, true)
  return createScript(code, bag).runInContext(context, bag)
}
