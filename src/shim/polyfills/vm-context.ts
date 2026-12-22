// `vm` contexts: a registry of the objects made contexts, and the engine that runs code in one.
//
// A context here is the page's own realm with a scope in front of it. A script runs as a direct `eval` inside two
// `with` statements (vm-scope.ts), so a free name in it is looked up on the sandbox first. A name that is a property of
// the page's global then reads as `undefined`, and a top-level `let`, `const` or `class` of a page script, which is no
// property of it, is found. `var` declarations and functions end up as properties of the sandbox, `let`, `const` and
// `class` bindings in a record of the context that later scripts read first (vm-source.ts says how the text is prepared).
// Nothing of the page's is hidden from the code that runs: the intrinsics are the page's, and `orivon`, `fetch` and the
// DOM are reachable by `this.constructor.constructor('return globalThis')()`. This is not a security boundary, and it
// needs the site's policy to allow `'unsafe-eval'`.
//
// Entry points for the rest of the module: `contextRecordOf`, `evaluateIn`, `functionIn` and `scopeOf`.

import { invalidArgType } from '../arg-errors.js'
import { refuseShim } from '../errors.js'
import { codedError } from '../node-errors.js'
import { contextOptions, isDontContextify, optionsBag, type ImportCallback } from './vm-options.js'
import { createContextConsole, createGlobal, createGuard, type LexicalBinding, type ScopeState } from './vm-scope.js'
import { analyseFunction, analyseScript, frameText, RESERVED_PREFIX, type ScriptAnalysis } from './vm-source.js'
import { clock, CLOCK, instrument, timing } from './vm-timeout.js'

/** The engine's own `eval`, read as the module loads: the one function a direct eval is made through. */
const pageEval = globalThis.eval

/** Everything the module knows of one context. */
export class ContextRecord implements ScopeState {
  readonly sandbox: object
  readonly scope: object
  readonly guard: object
  readonly contextified: boolean
  readonly lexical = new Map<string, LexicalBinding>()
  /** The names scripts declared with `var` or as functions: a later `let` of one is a SyntaxError. */
  readonly declared = new Set<string>()
  readonly assigned = new Set<string>()
  readonly held = new Map<string, unknown>()
  /** `strings` stops `eval` and `Function` by name; `wasm` is kept and nothing reads it, since one context cannot refuse the page's WebAssembly compiler. */
  readonly codeGeneration: { readonly strings: boolean, readonly wasm: boolean }
  readonly name: string | undefined
  readonly origin: string | undefined
  readonly microtaskMode: 'afterEvaluate' | undefined
  hoisting: ReadonlySet<string> | undefined
  entering = false
  #function: unknown
  #console: unknown

  constructor (sandbox: object, contextified: boolean, options: { strings: boolean, wasm: boolean, name: string | undefined, origin: string | undefined, microtaskMode: 'afterEvaluate' | undefined }) {
    this.sandbox = sandbox
    this.contextified = contextified
    this.codeGeneration = { strings: options.strings, wasm: options.wasm }
    this.name = options.name
    this.origin = options.origin
    this.microtaskMode = options.microtaskMode
    this.scope = createGlobal(this, pageEval)
    this.guard = createGuard(this)
  }

  get thisValue (): object {
    return this.contextified ? this.scope : this.sandbox
  }

  contextFunction (): unknown {
    this.#function ??= makeContextFunction(this)
    return this.#function
  }

  contextConsole (): unknown {
    this.#console ??= createContextConsole()
    return this.#console
  }
}

const records = new WeakMap<object, ContextRecord>()

/** The record of a context made by `createContext`; `undefined` for any other value. */
export function contextRecordOf (object: unknown): ContextRecord | undefined {
  return typeof object === 'object' && object !== null ? records.get(object) : undefined
}

/** What a context's code sees as its global scope: the object the engine puts in front of the sandbox. */
export function scopeOf (record: ContextRecord): object {
  return record.scope
}

/** `vm.isContext(object)`: whether `object` was made a context. */
export function isContext (object: unknown): boolean {
  if (typeof object !== 'object' || object === null) throw invalidArgType('object', 'of type object', object)
  return records.has(object)
}

/**
 * Makes `object` a context (a new ordinary object when none is given) and returns it. The options of a call that makes a
 * context for a script (`runInNewContext`) name the context's `name`, `origin` and `codeGeneration` as `contextName`,
 * `contextOrigin` and `contextCodeGeneration`.
 */
export function makeContext (object: unknown, options: unknown, forScript: boolean): object {
  if (object === undefined) object = {}
  if (!isDontContextify(object) && isContext(object)) return object as object
  const parsed = contextOptions(optionsBag(options, 'options', false), forScript)
  const contextified = !isDontContextify(object)
  const sandbox = contextified ? object as object : {}
  records.set(sandbox, new ContextRecord(sandbox, contextified, parsed))
  return sandbox
}

/** `vm.createContext(object, options)`: makes `object` a context (a new ordinary object when none is given) and returns it. */
export function createContext (object: unknown = {}, options?: unknown): object {
  return makeContext(object, options, false)
}

/** What the evaluator is given and a script's text may name; each parameter's name starts with the reserved prefix. */
type Evaluator = (guard: object, scope: object, code: string, declarations: string, enter: (mode: number) => void,
  put: (...pairs: unknown[]) => void, lexical: (bindings: Array<[string, () => unknown, (value: unknown) => void]>) => void,
  importModule: (specifier: unknown, options?: unknown) => Promise<unknown>, checks: typeof clock) => unknown

let evaluator: Evaluator | undefined

/** The one function that evaluates every script, made when a script first runs (so loading `vm` needs no `'unsafe-eval'`). */
function evaluatorFunction (): Evaluator {
  const p = RESERVED_PREFIX
  // Direct eval inside the two `with` statements: a name the script uses is looked up on the context before anything of the page's.
  evaluator ??= new Function(
    `return function (${p}Guard, ${p}Scope, ${p}Code, ${p}Decl, ${p}Enter, ${p}Put, ${p}Lex, ${p}Im, ${p}Checks) {` +
    `with (${p}Guard) { with (${p}Scope) {` +
    `const ${CLOCK} = ${p}Checks;` +
    `if (${p}Decl) { try { ${p}Enter(1); eval(${p}Decl) } finally { ${p}Enter(0) } }` +
    `${p}Enter(2); return eval(${p}Code)` +
    '} } }'
  )() as Evaluator
  return evaluator
}

/** What a dynamic `import()` in a script does: asks the callback the script was made with, as Node does. */
function importerFor (options: EvaluateOptions): (specifier: unknown, importOptions?: unknown) => Promise<unknown> {
  return (specifier, importOptions) => {
    const loader = options.importModuleDynamically
    if (typeof loader === 'function') {
      const attributes = (typeof importOptions === 'object' && importOptions !== null ? (importOptions as { with?: Record<string, string> }).with : undefined) ?? {}
      return new Promise((resolve) => { resolve(loader(String(specifier), options.script, { ...attributes })) })
    }
    if (loader === 'main') {
      return Promise.reject(refuseShim('vm.importModuleDynamically', 'unimplemented', 'a script run through vm cannot load modules through the main context\'s loader: the page has no module loader to hand it'))
    }
    return Promise.reject(codedError(TypeError, 'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING', 'A dynamic import callback was not specified.'))
  }
}

/** What a run of a script may carry beyond its code. */
export interface EvaluateOptions {
  readonly filename?: string | undefined
  readonly lineOffset?: number | undefined
  readonly columnOffset?: number | undefined
  /** The script's analysis, when the caller has it already (a `Script` reads its text once). */
  readonly analysis?: ScriptAnalysis | undefined
  readonly importModuleDynamically?: ImportCallback | 'main' | undefined
  /** The `Script` an `import()` callback is told of. */
  readonly script?: unknown
}

function alreadyDeclared (name: string): SyntaxError {
  return new SyntaxError(`Identifier '${name}' has already been declared`)
}

/** Runs the evaluator on prepared text: `enter`, `put` and `lexical` are the evaluator's only way to reach the record. */
function run (record: ContextRecord, text: string, declarations: string, functions: readonly string[], options: EvaluateOptions): unknown {
  const hoisting = new Set(functions)
  const enter = (mode: number): void => {
    if (mode === 0) { record.hoisting = undefined; return }
    if (mode === 1) record.hoisting = hoisting
    record.entering = true
  }
  // A function declaration replaces a property that can be redefined, as the engine's does, and calls no setter of it.
  const put = (...pairs: unknown[]): void => {
    for (let index = 0; index < pairs.length; index += 2) {
      const name = pairs[index] as string
      const value = pairs[index + 1]
      if (Reflect.getOwnPropertyDescriptor(record.sandbox, name)?.configurable === true) {
        // orivon:locked-global -- the target is a context's own sandbox, never the page's global
        Reflect.defineProperty(record.sandbox, name, { value, writable: true, enumerable: true, configurable: true })
      } else Reflect.set(record.scope, name, value, record.scope)
    }
  }
  const lexical = (bindings: Array<[string, () => unknown, (value: unknown) => void]>): void => {
    for (const [name, get, set] of bindings) record.lexical.set(name, { get, set })
  }
  const evaluate = evaluatorFunction()
  try {
    return evaluate.call(record.thisValue, record.guard, record.scope, text, declarations, enter, put, lexical, importerFor(options), clock)
  } finally {
    record.entering = false
    record.hoisting = undefined
  }
}

/**
 * Runs `code` in the context: `this` and `globalThis` are the context's global, `var` and function declarations become
 * properties of its sandbox, `let`, `const` and `class` bindings stay for the scripts run in it later, and the value of
 * the last statement is returned. A script's own errors, and the engine's EvalError of a site that forbids
 * `'unsafe-eval'`, reach the caller as they are.
 */
export function evaluateIn (record: ContextRecord, code: string, options: EvaluateOptions = {}): unknown {
  const analysis = options.analysis ?? analyseScript(String(code))
  for (const name of analysis.lexicals) if (record.lexical.has(name) || record.declared.has(name)) throw alreadyDeclared(name)
  for (const name of analysis.vars) if (record.lexical.has(name)) throw alreadyDeclared(name)
  for (const name of analysis.vars) record.declared.add(name)
  for (const name of analysis.assigned) record.assigned.add(name)
  const hasUrl = analysis.sourceURL !== undefined
  const main = frameText(analysis.code, options, hasUrl)
  const declarations = analysis.functions.length === 0
    ? ''
    : frameText(`${analysis.declarations}\n;${RESERVED_PREFIX}Put(${analysis.functions.map((name) => `${JSON.stringify(name)},${name}`).join(',')})`, options, hasUrl)
  return run(record, main, declarations, analysis.functions, options)
}

/** Where a function made in a context reads as made: the file and the line and column offsets its stack frames count. */
export interface FunctionOptions {
  readonly filename?: string | undefined
  readonly lineOffset?: number | undefined
  readonly columnOffset?: number | undefined
}

/**
 * A function made in the context: the free names in its body resolve on the context as a script's do, and called with no
 * `this` it sees the context's global where its text uses `this`. It is a plain function, so `toString()` is its text;
 * one that uses `this` is wrapped by a `Proxy` that supplies the global, and reads as native code there.
 */
export function functionIn (record: ContextRecord, params: readonly string[], code: string, options: FunctionOptions = {}): (...args: unknown[]) => unknown {
  const analysis = analyseFunction(params, code)
  // `acorn` refusing the text: the engine says why, and a text it accepts runs as written.
  if (analysis === undefined) new Function(...params, code) // eslint-disable-line no-new, @typescript-eslint/no-implied-eval
  else for (const name of analysis.assigned) record.assigned.add(name)
  const text = `(function anonymous(${params.join(',')}\n) {\n${code}\n})`
  const made = run(record, frameText(timing() ? instrument(text) : text, options, false), '', [], {}) as (...args: unknown[]) => unknown
  if (analysis === undefined || !analysis.usesThis || analysis.strict) return made
  return new Proxy(made, {
    apply (target, thisArg, args) {
      return Reflect.apply(target, thisArg === undefined || thisArg === null ? record.thisValue : thisArg, args)
    }
  })
}

/** The `Function` a context's code sees: it makes functions that resolve their names on the context. */
function makeContextFunction (record: ContextRecord): unknown {
  // A property of an object literal, so the function is named `Function` whatever a bundler does to a declaration of that name.
  const { Function: ContextFunction } = {
    Function: function (...args: unknown[]): unknown {
      if (!record.codeGeneration.strings) throw new EvalError('Code generation from strings disallowed for this context')
      const params = args.slice(0, -1).map(String)
      return functionIn(record, params.length === 0 ? [] : [params.join(',')], args.length === 0 ? '' : String(args[args.length - 1]))
    }
  }
  ContextFunction.prototype = globalThis.Function.prototype
  return ContextFunction
}
