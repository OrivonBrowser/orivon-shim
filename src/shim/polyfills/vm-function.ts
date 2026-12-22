// `vm.compileFunction(code, params, options)`: a function made from a body and parameter names, in the page's own
// context or, with `parsingContext`, in a `vm.createContext` context (vm-context.ts), with `contextExtensions` as
// scope layers in front of the parameters. Arguments are checked in Node's order and worded as Node words them.
//
// The function is a function expression `(function (a, b) {\ncode\n})`, so it is anonymous and reads in `toString()` as
// Node's does, which `new Function` cannot give (it names the function `anonymous`). Every parameter must be a plain
// identifier, which is what Node takes (it aborts the process on anything else): the header is one line, so a parameter
// holding a comment or a delimiter could otherwise swallow the `) {` and turn the body into the rest of the parameter
// list. The text is only evaluated after `new Function` has accepted the same parameters and body on their own: that is
// what stops a body such as `}), evil((function () {` from closing the wrapper, and it gives a syntax error the
// engine's own wording. Like every `vm` call that runs a string, it needs the site's policy to allow `'unsafe-eval'`,
// and the engine's EvalError of a site that forbids it reaches the caller.
//
// Positions: the header sits on a line of its own, so the code's first line is the second line of the text. A stack frame
// of the function therefore counts one line more than Node's when `lineOffset` is 0 and the same from 1 on, and a
// `columnOffset` is spaces before the code's first line, which `toString()` then shows. A negative offset is taken as 0.

import { carried } from '../async-context/run-time.js'
import { invalidArgType, invalidOption } from '../arg-errors.js'
import { validateInt32, validateObject, validateString } from '../net/validators.js'
import type { Buffer } from './buffer.js'
import { contextRecordOf, evaluateIn, type ContextRecord, type EvaluateOptions } from './vm-context.js'
import { isMainContextLoader, type ImportCallback } from './vm-options.js'
import { cachedDataFor, cachedDataRejected } from './vm-script.js'
import { analyseFunction, frameText, magicComments, RESERVED_PREFIX } from './vm-source.js'

const indirectEval = globalThis.eval

/** The function `compileFunction` returns, with what a compile that asked for cached data adds to it. */
export type CompiledFunction = ((...args: unknown[]) => unknown) & {
  cachedData?: InstanceType<typeof Buffer>
  cachedDataProduced?: boolean
  cachedDataRejected?: boolean
}

interface CompileOptions {
  readonly filename: string
  readonly lineOffset: number
  readonly columnOffset: number
  readonly cachedData: ArrayBufferView | undefined
  readonly produceCachedData: boolean
  readonly record: ContextRecord | undefined
  readonly extensions: readonly object[]
  readonly importModuleDynamically: ImportCallback | 'main' | undefined
}

/** The options of a call, read and checked in the order Node reads and checks them. */
function compileOptions (options: unknown): CompileOptions {
  validateObject(options, 'options')
  const {
    filename = '', columnOffset = 0, lineOffset = 0, cachedData, produceCachedData = false,
    parsingContext, contextExtensions = [], importModuleDynamically
  } = options
  validateString(filename, 'options.filename')
  validateInt32(columnOffset, 'options.columnOffset', -2147483648, 2147483647)
  validateInt32(lineOffset, 'options.lineOffset', -2147483648, 2147483647)
  if (cachedData !== undefined && !ArrayBuffer.isView(cachedData)) throw invalidOption('cachedData', 'an instance of Buffer, TypedArray, or DataView', cachedData)
  if (typeof produceCachedData !== 'boolean') throw invalidOption('produceCachedData', 'of type boolean', produceCachedData)
  const record = parsingContext === undefined ? undefined : contextRecordOf(parsingContext)
  if (parsingContext !== undefined && record === undefined) throw invalidOption('parsingContext', 'an instance of Context', parsingContext)
  if (!Array.isArray(contextExtensions)) throw invalidOption('contextExtensions', 'an instance of Array', contextExtensions)
  const extensions: object[] = []
  for (let index = 0; index < contextExtensions.length; index++) {
    const extension: unknown = contextExtensions[index]
    // Node lets a null through its own check and then aborts the process; here it is refused as any other non-object is.
    if (typeof extension !== 'object' || extension === null || Array.isArray(extension)) throw invalidOption(`contextExtensions[${index}]`, 'of type object', extension)
    extensions.push(extension)
  }
  if (importModuleDynamically !== undefined && typeof importModuleDynamically !== 'function' && !isMainContextLoader(importModuleDynamically)) {
    throw invalidOption('importModuleDynamically', 'of type function', importModuleDynamically)
  }
  return {
    filename,
    lineOffset,
    columnOffset,
    cachedData: cachedData as ArrayBufferView | undefined,
    produceCachedData,
    record,
    extensions,
    importModuleDynamically: importModuleDynamically === undefined ? undefined : typeof importModuleDynamically === 'function' ? importModuleDynamically as ImportCallback : 'main'
  }
}

/** The text of the function: a function expression, or, with extensions, a maker that returns it from inside one `with` per extension (the last innermost). */
function functionText (params: readonly string[], code: string, columnOffset: number, extensions: number): string {
  const body = `function (${params.join(', ')}) {\n${' '.repeat(Math.max(0, columnOffset))}${code}\n}`
  if (extensions === 0) return `(${body})`
  const holder = `${RESERVED_PREFIX}Ext`
  let layers = ''
  for (let index = 0; index < extensions; index++) layers += `with (${holder}[${index}]) `
  return `(function (${holder}) { ${layers}return ${body} })`
}

/** Makes a function that is called with no receiver see the context's global as `this`, as one made in a context does in Node. */
function withContextThis (made: (...args: unknown[]) => unknown, record: ContextRecord): (...args: unknown[]) => unknown {
  return new Proxy(made, {
    apply (target, thisArg, args) {
      return Reflect.apply(target, thisArg === undefined || thisArg === null ? record.thisValue : thisArg, args)
    }
  })
}

/** What a parameter name is: an identifier's characters and nothing else (no space, comment, default value, rest marker or comma). */
const IDENTIFIER_NAME = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u

/**
 * Refuses a parameter that is not a plain identifier, before anything is evaluated. Node aborts the process on one; a
 * SyntaxError is what `new Function` gives for a parameter it cannot read, and a caller can handle it. A reserved word
 * passes here and is refused by the engine's own check of the parameters and the body.
 */
function validateParameterNames (names: readonly string[]): void {
  for (const name of names) {
    if (!IDENTIFIER_NAME.test(name)) throw new SyntaxError(`Invalid parameter name ${JSON.stringify(name)}`)
  }
}

/** `vm.compileFunction(code, params, options)`. */
export function compileFunction (code: unknown, params?: unknown, options: unknown = {}): CompiledFunction {
  validateString(code, 'code')
  const names: string[] = []
  if (params !== undefined) {
    if (!Array.isArray(params)) throw invalidArgType('params', 'an instance of Array', params)
    for (let index = 0; index < params.length; index++) {
      const name: unknown = params[index]
      if (typeof name !== 'string') throw invalidArgType(`params[${index}]`, 'of type string', name)
      names.push(name)
    }
  }
  const parsed = compileOptions(options)
  validateParameterNames(names)
  // The engine reads the parameters and the body on their own first: its SyntaxError, and no wrapper to escape.
  new Function(...names, code) // eslint-disable-line no-new, @typescript-eslint/no-implied-eval
  const text = functionText(names, code, parsed.columnOffset, parsed.extensions.length)
  const lineOffset = Math.max(0, parsed.lineOffset - 1)
  const filename = parsed.filename === '' ? undefined : parsed.filename
  const { record } = parsed
  // What an `import()` in the function asks: only a function made in a context reaches the callback (the engine rewrites it there).
  const evaluation: { -readonly [K in keyof EvaluateOptions]: EvaluateOptions[K] } = { filename, lineOffset, importModuleDynamically: parsed.importModuleDynamically }
  let made: unknown
  if (record === undefined) {
    made = indirectEval(frameText(carried(text), { filename, lineOffset }, magicComments(code).sourceURL !== undefined))
  } else {
    // The function is made by the engine of vm-context.ts, so its free names resolve on the context as a script's do.
    made = evaluateIn(record, text, evaluation)
  }
  if (parsed.extensions.length > 0) made = (made as (extensions: readonly object[]) => unknown)(parsed.extensions)
  let result = made as CompiledFunction
  if (record !== undefined) {
    const analysis = analyseFunction(names, code)
    if (analysis !== undefined && analysis.usesThis && !analysis.strict) result = withContextThis(result, record) as CompiledFunction
  }
  evaluation.script = result
  if (parsed.produceCachedData) {
    result.cachedDataProduced = true
    result.cachedData = cachedDataFor(code)
  }
  if (parsed.cachedData !== undefined) result.cachedDataRejected = cachedDataRejected(code, parsed.cachedData)
  return result
}
