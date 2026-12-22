// What a `vm` context's code sees as its global scope. Two objects stand in front of the page's global: the
// context's global (what `this` and `globalThis` are, and the first `with` object a free name meets), and a guard
// behind it (the second) that answers `undefined` for a name the context does not hold but the page's global has as a
// property, so the page's value is not reached by name, and that takes an undeclared assignment into the sandbox. A
// page script's top-level `let`, `const` or `class` is no property of the page's global, so the guard never sees it and
// the name is found. Neither object is a security boundary: code can still reach the page by the page's own intrinsics
// (`({}).constructor.constructor('return globalThis')()`), and the module's note says so.

import { RESERVED_PREFIX } from './vm-source.js'

/** A `let`, `const` or `class` binding of an earlier script, read and written through the closures made beside its declaration. */
export interface LexicalBinding {
  readonly get: () => unknown
  readonly set: (value: unknown) => void
}

/** What the scope objects read of their context. */
export interface ScopeState {
  /** The object the caller handed to `createContext`: where `var`, functions and undeclared assignments end up. */
  readonly sandbox: object
  /** The bindings the scripts run so far declared lexically. */
  readonly lexical: ReadonlyMap<string, LexicalBinding>
  /** Names a script assigns to somewhere: an undeclared assignment to one creates a property of the sandbox. */
  readonly assigned: ReadonlySet<string>
  /** Values assigned to names a sandbox that is frozen or sealed would not take: the context keeps them, as the engine's global does. */
  readonly held: Map<string, unknown>
  /** The function names whose declarations are being instantiated: they resolve to the evaluation's own bindings. */
  hoisting: ReadonlySet<string> | undefined
  /**
   * Set just before the evaluator names `eval`, so that lookup alone finds the engine's own `eval` (a direct eval): the
   * context's global answers it before the lexical record and the sandbox are asked, whatever they hold under that name.
   */
  entering: boolean
  readonly codeGeneration: { readonly strings: boolean }
  /** What `this` and `globalThis` are at the top level: the context's global (or the sandbox itself, for a context with no global of its own). */
  readonly thisValue: object
  /** The `Function` a context's code sees, and its `console`: made when first read. */
  contextFunction: () => unknown
  contextConsole: () => unknown
}

/** The names of the ECMAScript global object that a fresh context holds, from Node 24's `vm`: the page's own values answer them. */
const INTRINSIC_NAMES: ReadonlySet<string> = new Set([
  'AggregateError', 'Array', 'ArrayBuffer', 'AsyncDisposableStack', 'Atomics', 'BigInt', 'BigInt64Array',
  'BigUint64Array', 'Boolean', 'DataView', 'Date', 'DisposableStack', 'Error', 'EvalError', 'FinalizationRegistry',
  'Float16Array', 'Float32Array', 'Float64Array', 'Function', 'Infinity', 'Int16Array', 'Int32Array', 'Int8Array',
  'Intl', 'Iterator', 'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError',
  'ReferenceError', 'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer', 'String', 'SuppressedError', 'Symbol',
  'SyntaxError', 'TypeError', 'URIError', 'Uint16Array', 'Uint32Array', 'Uint8Array', 'Uint8ClampedArray', 'WeakMap',
  'WeakRef', 'WeakSet', 'WebAssembly', 'console', 'decodeURI', 'decodeURIComponent', 'encodeURI',
  'encodeURIComponent', 'escape', 'eval', 'globalThis', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'undefined',
  'unescape',
  // Only where `--expose-gc` or `v8.setFlagsFromString` gave the page one (../expose-gc.ts), as V8 gives it to new contexts.
  'gc'
])

/** The names a context's global lists beside the sandbox's own: those this page's engine has. */
export function intrinsicNames (): string[] {
  return [...INTRINSIC_NAMES].filter((name) => name in globalThis)
}

function isIntrinsic (name: string): boolean {
  return INTRINSIC_NAMES.has(name) && name in globalThis
}

/** The value of one of the context's own names. */
function intrinsicValue (state: ScopeState, name: string, pageEval: unknown): unknown {
  switch (name) {
    case 'globalThis': return state.thisValue
    case 'console': return state.contextConsole()
    case 'Function': return state.contextFunction()
    case 'eval': return state.codeGeneration.strings ? pageEval : disallowedEval
    default: return (globalThis as unknown as Record<string, unknown>)[name]
  }
}

function disallowedEval (): never {
  throw new EvalError('Code generation from strings disallowed for this context')
}

function isReserved (name: string): boolean {
  return name.startsWith(RESERVED_PREFIX)
}

/** Reads a name for the scope: a lexical binding, then the sandbox (and what it inherits), then the context's own globals. */
function readName (state: ScopeState, name: string, pageEval: unknown): unknown {
  const binding = state.lexical.get(name)
  if (binding !== undefined) return binding.get()
  const sandbox = state.sandbox
  if (name === 'undefined' || name === 'NaN' || name === 'Infinity') return (globalThis as unknown as Record<string, unknown>)[name]
  if (Reflect.has(sandbox, name)) {
    try {
      const value = Reflect.get(sandbox, name, sandbox)
      // A property that holds the sandbox itself reads as the context's global, as Node answers it (`global` in a REPL).
      return value === sandbox ? state.thisValue : value
    } catch {
      // A getter that throws reads as a name nothing declared, as the engine's own context answers it.
      throw new ReferenceError(`${name} is not defined`)
    }
  }
  if (state.held.has(name)) return state.held.get(name)
  return isIntrinsic(name) ? intrinsicValue(state, name, pageEval) : undefined
}

/** Sets a name on the sandbox; a new name a frozen or sealed sandbox refuses is kept by the context, as the engine's global keeps it. */
function setOnSandbox (state: ScopeState, key: string | symbol, value: unknown): boolean {
  const done = Reflect.set(state.sandbox, key, value, state.sandbox)
  if (!done && typeof key === 'string' && !Reflect.has(state.sandbox, key)) {
    state.held.set(key, value)
    return true
  }
  return done
}

/**
 * The context's global: a proxy over the sandbox, so `this.x`, `globalThis.x` and a bare `x` all read and write the
 * sandbox, and the intrinsics show as non-enumerable properties beside its own.
 */
export function createGlobal (state: ScopeState, pageEval: unknown): object {
  const sandbox = state.sandbox
  return new Proxy(sandbox, {
    has (_target, key) {
      if (typeof key !== 'string') return Reflect.has(sandbox, key)
      if (state.entering && key === 'eval') return true
      if (isReserved(key) || state.hoisting?.has(key) === true) return false
      return state.lexical.has(key) || Reflect.has(sandbox, key) || state.held.has(key) || isIntrinsic(key)
    },
    get (_target, key) {
      if (key === Symbol.unscopables) return undefined
      if (typeof key !== 'string') return Reflect.get(sandbox, key, sandbox)
      if (state.entering && key === 'eval') { state.entering = false; return pageEval }
      return readName(state, key, pageEval)
    },
    set (_target, key, value) {
      if (typeof key === 'string') {
        const binding = state.lexical.get(key)
        if (binding !== undefined) { binding.set(value); return true }
      }
      return setOnSandbox(state, key, value)
    },
    deleteProperty (_target, key) {
      if (typeof key === 'string' && state.lexical.has(key)) return false
      if (typeof key === 'string') state.held.delete(key)
      return Reflect.deleteProperty(sandbox, key)
    },
    ownKeys () {
      const keys = Reflect.ownKeys(sandbox)
      if (!Object.isExtensible(sandbox)) return keys
      const present = new Set<string | symbol>(keys)
      for (const name of intrinsicNames()) if (!present.has(name)) keys.push(name)
      return keys
    },
    getOwnPropertyDescriptor (_target, key) {
      const own = Reflect.getOwnPropertyDescriptor(sandbox, key)
      if (own !== undefined || typeof key !== 'string' || !isIntrinsic(key) || !Object.isExtensible(sandbox)) return own
      return { value: intrinsicValue(state, key, pageEval), writable: true, enumerable: false, configurable: true }
    }
  })
}

/**
 * The scope behind the context's global: it holds the names a script assigns to (an undeclared assignment creates a
 * property of the sandbox), and the names of the properties of the page's global, which read as `undefined` instead of
 * the page's value. A page script's top-level `let`, `const` or `class` is not among them: the name is found.
 */
export function createGuard (state: ScopeState): object {
  return new Proxy(Object.create(null) as object, {
    has (_target, key) {
      // `$oc$` is what the calls of a rewritten script name (async-context/carrier.ts): the page's answers it in a context too.
      if (typeof key !== 'string' || key === '$oc$' || isReserved(key) || state.hoisting?.has(key) === true) return false
      return state.assigned.has(key) || key === 'arguments' || key in globalThis
    },
    get () { return undefined },
    set (_target, key, value) { return setOnSandbox(state, key, value) },
    deleteProperty (_target, key) { return Reflect.deleteProperty(state.sandbox, key) }
  })
}

/** What a context's `console` is: an object with the methods of the engine's, which print nothing (as the engine's does in a context). */
export function createContextConsole (): object {
  const quiet = (): undefined => undefined
  const methods = [
    'debug', 'error', 'info', 'log', 'warn', 'dir', 'dirxml', 'table', 'trace', 'group', 'groupCollapsed', 'groupEnd',
    'clear', 'count', 'countReset', 'assert', 'profile', 'profileEnd', 'time', 'timeLog', 'timeEnd', 'timeStamp'
  ]
  const contextConsole: Record<string, unknown> = {}
  for (const name of methods) contextConsole[name] = { [name]: quiet }[name]
  contextConsole.context = (): object => contextConsole
  contextConsole.createTask = (): object => ({ run: (callback: () => unknown) => callback() })
  return contextConsole
}
