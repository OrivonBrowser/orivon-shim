// The modules a guest writes while its program runs, because a JavaScript value cannot say what a function's type is
// and cannot carry every value of one (a float's bits, a 128-bit vector):
//   - a probe that says which of a list of types the function in a table slot has,
//   - a caller that loads a function's arguments from memory, calls it and stores what it returns,
//   - a closure, a function of any type that hands its arguments in memory to one C function.
// Loading and calling stay in WebAssembly, so no JavaScript frame stands between a closure and the program it calls, and
// the program may switch contexts from inside one.

import type { FunctionType, ValueKind } from '../module-info.js'
import { functionType, imports, load, Op, type ScalarKind, signedLeb, store, TYPE_CODE, unsignedLeb, writeModule } from './wasm-writer.js'

export interface Signature {
  readonly parameters: readonly ScalarKind[]
  readonly results: readonly ScalarKind[]
}

export const SIZE: Readonly<Record<ScalarKind, number>> = { i32: 4, i64: 8, f32: 4, f64: 8, v128: 16 }

export const byteLength = (kinds: readonly ScalarKind[]): number => kinds.reduce((sum, kind) => sum + SIZE[kind], 0)
export const signatureKey = (type: Signature): string => `${type.parameters.join(',')}>${type.results.join(',')}`

/** A type whose values can all be put in memory; a reference cannot, so such a function has no signature here. */
export function isScalar (type: FunctionType): type is Signature {
  const scalar = (kind: ValueKind): boolean => kind !== 'ref'
  return type.parameters.every(scalar) && type.results.every(scalar)
}

export interface Link {
  readonly wasm: typeof WebAssembly
  readonly memory: WebAssembly.Memory
  readonly table: WebAssembly.Table
}

const isShared = (memory: WebAssembly.Memory): boolean =>
  Object.prototype.toString.call(memory.buffer) === '[object SharedArrayBuffer]'

function instantiate (link: Link, bytes: Uint8Array, env: Record<string, object>): WebAssembly.Exports {
  const module = new link.wasm.Module(bytes as unknown as ArrayBuffer)
  return new link.wasm.Instance(module, { env: env as WebAssembly.ModuleImports }).exports
}

/** Answers the index of the first of `types` the function in a slot has, or -1. The slot must be in range and not empty. */
export function makeProbe (link: Link, types: readonly Signature[]): (slot: number) => number {
  const code: number[] = []
  types.forEach((_, index) => {
    code.push(Op.LOCAL_GET, 0, Op.TABLE_GET, 0, Op.GC, Op.REF_TEST, ...signedLeb(index),
      Op.IF, Op.VOID, Op.I32_CONST, ...signedLeb(index), Op.RETURN, Op.END)
  })
  code.push(Op.I32_CONST, ...signedLeb(-1))
  const own: Signature = { parameters: ['i32'], results: ['i32'] }
  const bytes = writeModule({
    types: [...types, own].map((type) => functionType(type.parameters, type.results)),
    imports: [imports.table('env', 'table')],
    body: { type: types.length, locals: [], code },
    exportName: 'probe'
  })
  return instantiate(link, bytes, { table: link.table }).probe as (slot: number) => number
}

/** `call(slot, values, results)`: the values packed one after another with no padding, and so the results. */
export function makeCaller (link: Link, type: Signature): (slot: number, values: number, results: number) => void {
  const code: number[] = []
  let at = 0
  for (const kind of type.parameters) {
    code.push(Op.LOCAL_GET, 1, ...load(kind, at))
    at += SIZE[kind]
  }
  code.push(Op.LOCAL_GET, 0, Op.CALL_INDIRECT, 0, 0)
  for (let index = type.results.length - 1; index >= 0; index--) code.push(Op.LOCAL_SET, ...unsignedLeb(3 + index))
  at = 0
  type.results.forEach((kind, index) => {
    code.push(Op.LOCAL_GET, 2, Op.LOCAL_GET, ...unsignedLeb(3 + index), ...store(kind, at))
    at += SIZE[kind]
  })
  const own: Signature = { parameters: ['i32', 'i32', 'i32'], results: [] }
  const bytes = writeModule({
    types: [type, own].map((each) => functionType(each.parameters, each.results)),
    imports: [imports.table('env', 'table'), imports.memory('env', 'memory', isShared(link.memory))],
    body: { type: 1, locals: type.results, code },
    exportName: 'call'
  })
  return instantiate(link, bytes, { table: link.table, memory: link.memory }).call as (slot: number, values: number, results: number) => void
}

/** The arguments of `call_dynamic`. */
export type CallArguments = [slot: number, values: number, valuesLength: number, results: number, resultsLength: number, strict: number]

/** What `callThrough` runs before and after the call, and what the first of them leaves for it. */
export interface CallParts {
  /** The number in `callers` of what makes the call, or -1 less the errno of one that is not made. */
  readonly prepare: Function
  /** `(caller, resultsAt, results, resultsLength, strict, before)`: the errno, once the call has returned. */
  readonly finish: Function
  readonly callers: WebAssembly.Table
  readonly valuesAt: WebAssembly.Global
  readonly resultsAt: WebAssembly.Global
  readonly before: WebAssembly.Global
}

/**
 * `call_dynamic` as a function of WebAssembly: no JavaScript stands on the stack while the callee runs, so it may switch contexts or call
 * on as deep as any other, and the call needs no stack of the engine's own, of which a page has only so many to give.
 */
export function callThrough (wasm: typeof WebAssembly, parts: CallParts): Function {
  throughModule ??= new wasm.Module(throughBytes() as unknown as ArrayBuffer)
  return new wasm.Instance(throughModule, { env: parts as unknown as WebAssembly.ModuleImports }).exports.call as Function
}

let throughModule: WebAssembly.Module | undefined

function throughBytes (): Uint8Array {
  const [caller, valuesAt, resultsAt, before] = [6, 7, 8, 9]
  const six = Array<'i32'>(6).fill('i32')
  const get = (...indices: number[]): number[] => indices.flatMap((index) => [Op.LOCAL_GET, index])
  const code = [
    ...get(0, 1, 2, 3, 4, 5), Op.CALL, 0, Op.LOCAL_TEE, caller, Op.I32_CONST, 0, Op.I32_LT_S,
    Op.IF, Op.VOID, Op.I32_CONST, ...signedLeb(-1), ...get(caller), Op.I32_SUB, Op.RETURN, Op.END,
    // Read before anything else runs: the callee may make such a call too.
    Op.GLOBAL_GET, 0, Op.LOCAL_SET, valuesAt, Op.GLOBAL_GET, 1, Op.LOCAL_SET, resultsAt, Op.GLOBAL_GET, 2, Op.LOCAL_SET, before,
    ...get(0, valuesAt, resultsAt, caller), Op.CALL_INDIRECT, 1, 0,
    ...get(caller, resultsAt, 3, 4, 5, before), Op.CALL, 1
  ]
  return writeModule({
    types: [functionType(six, ['i32']), functionType(['i32', 'i32', 'i32'], [])],
    imports: [
      imports.function('env', 'prepare', 0), imports.function('env', 'finish', 0), imports.table('env', 'callers'),
      imports.global('env', 'valuesAt', 'i32', true), imports.global('env', 'resultsAt', 'i32', true), imports.global('env', 'before', 'i32', true)
    ],
    body: { type: 0, locals: ['i32', 'i32', 'i32', 'i32'], code },
    exportName: 'call',
    importedFunctions: 2
  })
}

export interface Closure {
  /** The table slot of `void backing(uint8_t *values, uint8_t *results, void *environment)`. */
  readonly backing: number
  readonly environment: number
}

/** A function of `type` that puts its arguments in memory below the stack pointer, calls the backing function, and returns what it left. */
export function closureModule (link: Link, type: Signature): Uint8Array {
  const round = (bytes: number): number => Math.ceil(bytes / 16) * 16
  const valuesSize = round(byteLength(type.parameters))
  const resultsSize = round(byteLength(type.results))
  const count = type.parameters.length
  const [original, values, results] = [count, count + 1, count + 2]
  const local = (op: number, index: number): number[] => [op, ...unsignedLeb(index)]
  const code: number[] = [
    Op.GLOBAL_GET, 0, ...local(Op.LOCAL_TEE, original),
    Op.I32_CONST, ...signedLeb(resultsSize), Op.I32_SUB, ...local(Op.LOCAL_TEE, results),
    Op.I32_CONST, ...signedLeb(valuesSize), Op.I32_SUB, ...local(Op.LOCAL_TEE, values),
    Op.GLOBAL_SET, 0
  ]
  let at = 0
  type.parameters.forEach((kind, index) => {
    code.push(...local(Op.LOCAL_GET, values), ...local(Op.LOCAL_GET, index), ...store(kind, at))
    at += SIZE[kind]
  })
  code.push(...local(Op.LOCAL_GET, values), ...local(Op.LOCAL_GET, results), Op.GLOBAL_GET, 2, Op.GLOBAL_GET, 1, Op.CALL_INDIRECT, 1, 0)
  at = 0
  for (const kind of type.results) {
    code.push(...local(Op.LOCAL_GET, results), ...load(kind, at))
    at += SIZE[kind]
  }
  code.push(...local(Op.LOCAL_GET, original), Op.GLOBAL_SET, 0)
  const backing: Signature = { parameters: ['i32', 'i32', 'i32'], results: [] }
  return writeModule({
    types: [type, backing].map((each) => functionType(each.parameters, each.results)),
    imports: [
      imports.table('env', 'table'), imports.memory('env', 'memory', isShared(link.memory)),
      imports.global('env', 'stack_pointer', 'i32', true), imports.global('env', 'backing', 'i32', false),
      imports.global('env', 'environment', 'i32', false)
    ],
    body: { type: 0, locals: ['i32', 'i32', 'i32'], code },
    exportName: 'call'
  })
}

/** An instance of a closure module: the module is compiled once for each type, and instantiated for each closure. */
export function instantiateClosure (link: Link, module: WebAssembly.Module, stackPointer: WebAssembly.Global, closure: Closure): Function {
  const constant = (value: number): WebAssembly.Global => new link.wasm.Global({ value: 'i32', mutable: false }, value)
  const env = { table: link.table, memory: link.memory, stack_pointer: stackPointer, backing: constant(closure.backing), environment: constant(closure.environment) }
  return new link.wasm.Instance(module, { env: env as unknown as WebAssembly.ModuleImports }).exports.call as Function
}


/**
 * An import that suspends only when it must. A `Suspending` import traps whenever a JavaScript frame is on the stack, such
 * as a signal handler's, even to answer at once; so `ask` is an ordinary import, and `wait`, which is a `Suspending`
 * object, is called only when `ask` answers -1. An exported WebAssembly function adds no JavaScript frame of its own.
 */
export function guardedImport (wasm: typeof WebAssembly, parameters: readonly ScalarKind[], ask: Function, wait: object): Function {
  const type: Signature = { parameters, results: ['i32'] }
  const passed = parameters.flatMap((_, index) => [Op.LOCAL_GET, ...unsignedLeb(index)])
  const own = parameters.length
  const code = [
    ...passed, Op.CALL, 0, Op.LOCAL_TEE, own, Op.I32_CONST, ...signedLeb(-1), Op.I32_EQ,
    Op.IF, TYPE_CODE.i32, ...passed, Op.CALL, 1, Op.ELSE, Op.LOCAL_GET, own, Op.END
  ]
  const bytes = writeModule({
    types: [functionType(type.parameters, type.results)],
    imports: [imports.function('env', 'ask', 0), imports.function('env', 'wait', 0)],
    body: { type: 0, locals: ['i32'], code },
    exportName: 'call',
    importedFunctions: 2
  })
  const env = { ask, wait } as unknown as WebAssembly.ModuleImports
  return new wasm.Instance(new wasm.Module(bytes as unknown as ArrayBuffer), { env }).exports.call as Function
}

const lateModules = new Map<string, WebAssembly.Module>()

/**
 * A function of `type` that calls what `cell`, a table of one, holds, and calls `late` to fill it while it is empty. Once
 * filled, no JavaScript frame stands in the call, so what it calls may switch contexts.
 */
export function lateBound (wasm: typeof WebAssembly, type: Signature, cell: WebAssembly.Table, late: () => void): Function {
  const env = { cell, late } as unknown as WebAssembly.ModuleImports
  const key = signatureKey(type)
  // A C++ library has thousands of these, of some dozens of types.
  const made = lateModules.get(key)
  if (made !== undefined) return new wasm.Instance(made, { env }).exports.call as Function
  const code = [Op.I32_CONST, 0, Op.TABLE_GET, 0, Op.REF_IS_NULL, Op.IF, Op.VOID, Op.CALL, 0, Op.END,
    ...type.parameters.flatMap((_, index) => [Op.LOCAL_GET, ...unsignedLeb(index)]), Op.I32_CONST, 0, Op.CALL_INDIRECT, 0, 0]
  const bytes = writeModule({
    types: [type, { parameters: [], results: [] }].map((each: Signature) => functionType(each.parameters, each.results)),
    imports: [imports.table('env', 'cell'), imports.function('env', 'late', 1)],
    body: { type: 0, locals: [], code },
    exportName: 'call',
    importedFunctions: 1
  })
  const module = new wasm.Module(bytes as unknown as ArrayBuffer)
  lateModules.set(key, module)
  return new wasm.Instance(module, { env }).exports.call as Function
}
