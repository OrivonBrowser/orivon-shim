// C++ exceptions in a program that also forks. asyncify cannot unwind a function that holds a catch, so such a program
// has none: each call inside a `try` is an import `invoke_<types>(function, arguments...)`, and the throw is a plain
// WebAssembly one. The functions that catch it are made here, in WebAssembly, so no JavaScript frame sits between the
// program's own frames and a stack switch can pass. An unwind of asyncify passes through them like any return, and the
// rewind calls them again.
//
// The program's table and stack pointer exist only once it is instantiated, and its imports are fixed before that. So
// the program is given forwarders that call through a table of their own, filled afterwards.

import type { FunctionType } from '../module-info.js'
import type { Guest, ImportFunction } from './types.js'
import { functionType, imports, Op, signedLeb, TYPE_CODE, unsignedLeb, vector, type ScalarKind } from './wasm-writer.js'

const TRY = 0x06
const CATCH = 0x07
const FUNCREF = 0x70

/** True for an import the compiler writes for a call that something may be caught round. */
export const isInvoke = (module: string, name: string): boolean => module === 'env' && name.startsWith('invoke_')

const name = (text: string): number[] => {
  const bytes = new TextEncoder().encode(text)
  return [...unsignedLeb(bytes.length), ...bytes]
}
const section = (id: number, content: number[]): number[] => [id, ...unsignedLeb(content.length), ...content]
const header = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]
const gets = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, index) => [Op.LOCAL_GET, ...unsignedLeb(from + index)]).flat()
const func = (locals: readonly ScalarKind[], code: number[]): number[] => {
  const body = [...vector(locals.map((kind) => [1, TYPE_CODE[kind]])), ...code, Op.END]
  return [...unsignedLeb(body.length), ...body]
}
const exported = (count: number, offset: number): number[] => vector(Array.from({ length: count }, (_, index) => [...name(`f${index}`), 0x00, ...unsignedLeb(offset + index)]))

interface Invoke {
  readonly outer: FunctionType
  readonly kinds: { readonly parameters: ScalarKind[], readonly results: ScalarKind[] }
}

/** The instructions that leave a zero of each kind: a constant of it, of value zero. */
const ZERO: Readonly<Record<ScalarKind, readonly number[]>> = {
  i32: [Op.I32_CONST, 0], i64: [0x42, 0], f32: [0x43, 0, 0, 0, 0], f64: [0x44, 0, 0, 0, 0, 0, 0, 0, 0], v128: [Op.SIMD, 0x0c, ...new Array<number>(16).fill(0)]
}

/** `(module (table n funcref) (func (export "f0") ... call_indirect 0) ...)`, the table exported as `t`. */
function forwarders (list: readonly Invoke[]): Uint8Array {
  const types = list.map(({ kinds }) => functionType(kinds.parameters, kinds.results))
  const code = list.map(({ kinds }, index) => func([], [...gets(0, kinds.parameters.length), Op.I32_CONST, ...signedLeb(index), Op.CALL_INDIRECT, ...unsignedLeb(index), 0]))
  return new Uint8Array([...header,
    ...section(1, vector(types)),
    ...section(3, vector(list.map((_, index) => unsignedLeb(index)))),
    ...section(4, vector([[FUNCREF, 0x00, ...unsignedLeb(list.length)]])),
    ...section(7, vector([...list.map((_, index) => [...name(`f${index}`), 0x00, ...unsignedLeb(index)]), [...name('t'), 0x01, 0]])),
    ...section(10, vector(code))])
}

/**
 * The functions that catch. Each calls entry `function` of the program's table with the other arguments; a throw of the
 * program's tag is handed to __orivon_threw, the stack pointer goes back to what it was, and the results are zero.
 */
function catchers (list: readonly Invoke[]): Uint8Array {
  const outer = list.map(({ kinds }) => functionType(kinds.parameters, kinds.results))
  const inner = list.map(({ kinds }) => functionType(kinds.parameters.slice(1), kinds.results))
  // After them: the type of the tag and of __orivon_threw, (i32) -> ().
  const takes = list.length * 2
  const code = list.map(({ kinds }, index) => {
    const count = kinds.parameters.length
    const [result] = kinds.results
    return func(['i32'], [
      Op.GLOBAL_GET, 0, Op.LOCAL_SET, ...unsignedLeb(count),
      TRY, result === undefined ? Op.VOID : TYPE_CODE[result],
      ...gets(1, count), Op.LOCAL_GET, 0, Op.CALL_INDIRECT, ...unsignedLeb(list.length + index), 0,
      CATCH, 0,
      Op.CALL, 0,
      Op.LOCAL_GET, ...unsignedLeb(count), Op.GLOBAL_SET, 0,
      ...result === undefined ? [] : ZERO[result],
      Op.END
    ])
  })
  return new Uint8Array([...header,
    ...section(1, vector([...outer, ...inner, functionType(['i32'], [])])),
    ...section(2, vector([
      imports.table('env', 'table'),
      imports.function('env', 'threw', takes),
      imports.global('env', 'sp', 'i32', true),
      [...name('env'), ...name('tag'), 0x04, 0x00, ...unsignedLeb(takes)]
    ])),
    ...section(3, vector(list.map((_, index) => unsignedLeb(index)))),
    ...section(7, exported(list.length, 1)),
    ...section(10, vector(code))])
}

export interface Invokes {
  /** What an import `name` of type `type` is given, in the program or in a library of it. */
  importOf: (name: string, type?: FunctionType) => ImportFunction
  /** Fills what has been given out, once the program's table, stack pointer and __orivon_threw exist. */
  bind: () => void
}

/** A symbol of the program or of a library it loaded. */
export const symbolOf = (guest: Guest, name: string): unknown =>
  guest.lookup?.(name) ?? (guest.instance as WebAssembly.Instance | undefined)?.exports[name]

export function invokesOf (guest: Guest): Invokes {
  const { wasm } = guest
  const given = new Map<string, ImportFunction>()
  let pending: Array<Invoke & { readonly table: WebAssembly.Table }> = []
  const bind = (): void => {
    if (pending.length === 0) return
    const threw = symbolOf(guest, '__orivon_threw')
    const table = guest.table ?? symbolOf(guest, '__indirect_function_table')
    const sp = guest.stackPointer ?? symbolOf(guest, '__stack_pointer')
    const tag = symbolOf(guest, '__cpp_exception') ?? guest.cppTag
    if (threw === undefined || table === undefined || sp === undefined || tag === undefined) return
    const list = pending
    pending = []
    const module = new wasm.Module(catchers(list) as BufferSource)
    const made = new wasm.Instance(module, { env: { table, sp, threw, tag } as unknown as WebAssembly.ModuleImports }).exports
    list.forEach((invoke, index) => { invoke.table.set(0, made[`f${index}`] as ImportFunction) })
  }
  return {
    bind,
    importOf: (name, type) => {
      let found = given.get(name)
      if (found !== undefined) return found
      const outer = type ?? typeOfImport(guest, name)
      const kinds = { parameters: [...outer.parameters] as ScalarKind[], results: [...outer.results] as ScalarKind[] }
      const made = new wasm.Instance(new wasm.Module(forwarders([{ outer, kinds }]) as BufferSource)).exports
      found = made.f0 as ImportFunction
      given.set(name, found)
      pending.push({ outer, kinds, table: made.t as WebAssembly.Table })
      // A library that arrives later is served at once; the program's own wait until it is instantiated.
      bind()
      return found
    }
  }
}

function typeOfImport (guest: Guest, wanted: string): FunctionType {
  const { info } = guest.run
  const entry = info.imports.find((found) => found.kind === 'function' && isInvoke(found.module, found.name) && found.name === wanted)
  if (entry?.kind !== 'function') throw new Error(`the program imports no env.${wanted}`)
  return info.types[entry.type] as FunctionType
}

/**
 * For a throw that left the program's first function or a thread's: nothing catches it, so the C++ library ends the
 * program as std::terminate does. Answers the call to make, or undefined for any other error.
 */
export function uncaught (guest: Guest, error: unknown): { readonly fn: (...args: number[]) => unknown, readonly args: number[] } | undefined {
  const tag = symbolOf(guest, '__cpp_exception') ?? guest.cppTag
  const fn = symbolOf(guest, '__orivon_uncaught')
  const { Exception } = guest.wasm as unknown as { Exception?: new (...args: never[]) => { is: (tag: unknown) => boolean, getArg: (tag: unknown, index: number) => unknown } }
  if (tag === undefined || typeof fn !== 'function' || Exception === undefined || !(error instanceof Exception) || !error.is(tag)) return undefined
  return { fn: fn as (...args: number[]) => unknown, args: [Number(error.getArg(tag, 0))] }
}
