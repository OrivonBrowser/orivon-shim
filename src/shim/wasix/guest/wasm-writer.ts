// Writes the bytes of the small WebAssembly modules a guest makes while its program runs (trampoline.ts). Only the
// sections and instructions those modules use.

import type { ValueKind } from '../module-info.js'

export type ScalarKind = Exclude<ValueKind, 'ref'>

export const TYPE_CODE: Readonly<Record<ScalarKind, number>> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, v128: 0x7b }
const FUNCREF = 0x70

export const Op = {
  UNREACHABLE: 0x00, IF: 0x04, ELSE: 0x05, END: 0x0b, RETURN: 0x0f, CALL: 0x10, CALL_INDIRECT: 0x11,
  LOCAL_GET: 0x20, LOCAL_SET: 0x21, LOCAL_TEE: 0x22, GLOBAL_GET: 0x23, GLOBAL_SET: 0x24, TABLE_GET: 0x25,
  REF_IS_NULL: 0xd1,
  I32_CONST: 0x41, I32_EQ: 0x46, I32_LT_S: 0x48, I32_ADD: 0x6a, I32_SUB: 0x6b,
  /** The empty block type. */
  VOID: 0x40,
  GC: 0xfb, REF_TEST: 0x14, SIMD: 0xfd
} as const

const LOAD: Readonly<Record<ScalarKind, readonly number[]>> = { i32: [0x28], i64: [0x29], f32: [0x2a], f64: [0x2b], v128: [Op.SIMD, 0x00] }
const STORE: Readonly<Record<ScalarKind, readonly number[]>> = { i32: [0x36], i64: [0x37], f32: [0x38], f64: [0x39], v128: [Op.SIMD, 0x0b] }

export function unsignedLeb (value: number): number[] {
  const bytes: number[] = []
  let rest = value >>> 0
  do {
    const byte = rest & 0x7f
    rest >>>= 7
    bytes.push(rest === 0 ? byte : byte | 0x80)
  } while (rest !== 0)
  return bytes
}

export function signedLeb (value: number): number[] {
  const bytes: number[] = []
  let rest = value | 0
  for (;;) {
    const byte = rest & 0x7f
    rest >>= 7
    const done = (rest === 0 && (byte & 0x40) === 0) || (rest === -1 && (byte & 0x40) !== 0)
    bytes.push(done ? byte : byte | 0x80)
    if (done) return bytes
  }
}

/** A memory access at `offset` from the address on the stack, with no alignment promised. */
export const load = (kind: ScalarKind, offset: number): number[] => [...LOAD[kind], 0, ...unsignedLeb(offset)]
export const store = (kind: ScalarKind, offset: number): number[] => [...STORE[kind], 0, ...unsignedLeb(offset)]

const name = (text: string): number[] => {
  const bytes = new TextEncoder().encode(text)
  return [...unsignedLeb(bytes.length), ...bytes]
}

export const vector = (items: ReadonlyArray<readonly number[]>): number[] => [...unsignedLeb(items.length), ...items.flat()]

export const functionType = (parameters: readonly ScalarKind[], results: readonly ScalarKind[]): number[] =>
  [0x60, ...vector(parameters.map((kind) => [TYPE_CODE[kind]])), ...vector(results.map((kind) => [TYPE_CODE[kind]]))]

export const imports = {
  function: (module: string, field: string, type: number): number[] => [...name(module), ...name(field), 0x00, ...unsignedLeb(type)],
  table: (module: string, field: string): number[] => [...name(module), ...name(field), 0x01, FUNCREF, 0x00, 0],
  /** A shared memory must be declared shared, with a largest size at least as big as the real one's. */
  memory: (module: string, field: string, shared: boolean): number[] =>
    [...name(module), ...name(field), 0x02, ...(shared ? [0x03, 0, ...unsignedLeb(65536)] : [0x00, 0])],
  global: (module: string, field: string, kind: ScalarKind, mutable: boolean): number[] =>
    [...name(module), ...name(field), 0x03, TYPE_CODE[kind], mutable ? 1 : 0]
}

export interface Body {
  /** Index of the function's type. */
  readonly type: number
  /** Its locals after the parameters, one kind each. */
  readonly locals: readonly ScalarKind[]
  /** Instructions, without the closing `end`. */
  readonly code: readonly number[]
}

/** A module of the given types, imports and functions; the first function is exported as `name`. */
export function writeModule (parts: { types: ReadonlyArray<readonly number[]>, imports: ReadonlyArray<readonly number[]>, body: Body, exportName: string, importedFunctions?: number }): Uint8Array {
  const section = (id: number, content: number[]): number[] => [id, ...unsignedLeb(content.length), ...content]
  const locals = vector(parts.body.locals.map((kind) => [1, TYPE_CODE[kind]]))
  const code = [...locals, ...parts.body.code, Op.END]
  return new Uint8Array([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vector(parts.types)),
    ...(parts.imports.length === 0 ? [] : section(2, vector(parts.imports))),
    ...section(3, vector([unsignedLeb(parts.body.type)])),
    ...section(7, vector([[...name(parts.exportName), 0x00, ...unsignedLeb(parts.importedFunctions ?? 0)]])),
    ...section(10, vector([[...unsignedLeb(code.length), ...code]]))
  ])
}
