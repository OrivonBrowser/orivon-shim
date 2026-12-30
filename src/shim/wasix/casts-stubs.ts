// What call-casts.ts writes for each type a module calls through a pointer: at the call site, a look into a cache of which
// table slot holds a function of which type, and the plain `call_indirect` when it says this one; in a function appended
// to the module, one a type, what asks the table entry what it is and calls it as that.

import type { FunctionType, ValueKind } from './module-info.js'
import { constant, joined, leb } from './wasm-code.js'

const CALL = 0x10
const CALL_INDIRECT = 0x11
const RETURN_CALL = 0x12
const RETURN_CALL_INDIRECT = 0x13
const UNREACHABLE = 0x00
const RETURN = 0x0f
const END = 0x0b
const IF = 0x04
const ELSE = 0x05
const VOID = 0x40
const GET = 0x20
const SET = 0x21
const TEE = 0x22
const GLOBAL_GET = 0x23
const TABLE_GET = 0x25
const CONST = 0x41
const GC = 0xfb
const ARRAY_GET = 0x0b
const ARRAY_SET = 0x0e
const REF_TEST = 0x14
const FUNCREF = 0x70
/** A cache entry is the table slot above the number of the type, which has this many bits. */
export const TYPE_BITS = 12

/** Where the module's cache is, and what of it the stubs write. */
export interface Cache {
  readonly array: number
  readonly global: number
  /** Its entries, a power of two; the flags of the lines already printed follow. */
  readonly size: number
  /** The table the guest puts its function in, and that function's type. */
  readonly hookTable: number
  readonly hookType: number
}

export interface Known {
  readonly index: number
  readonly type: FunctionType
}

export const integer = (kind: ValueKind): boolean => kind === 'i32' || kind === 'i64'
/** Whether a value of `from` given as `to` is another number altogether: Linux reads another register. */
export const unlike = (from: ValueKind, to: ValueKind): boolean => from !== to && !(integer(from) && integer(to))

/**
 * What a value of one kind is where another is looked for, as the stack of a 32-bit Linux holds it: the bits, their low half, or zeros above them. The linker of the C library's compiler converts a call by name so
 * too (its libc/orivon/declared/README.md holds the rules): the two agree.
 */
const CONVERSIONS: Readonly<Record<string, readonly number[]>> = {
  'i32>i64': [0xad], 'i64>i32': [0xa7], 'i32>f32': [0xbe], 'i64>f32': [0xa7, 0xbe], 'i32>f64': [0xad, 0xbf], 'i64>f64': [0xbf],
  'f32>i32': [0xbc], 'f64>i32': [0xbd, 0xa7], 'f32>i64': [0xbc, 0xad], 'f64>i64': [0xbd], 'f32>f64': [0xbc, 0xad, 0xbf], 'f64>f32': [0xbd, 0xa7, 0xbe]
}
/** A floating-point result comes back in a register that has no size: it is the same number. */
const RESULTS: Readonly<Record<string, readonly number[]>> = { ...CONVERSIONS, 'f32>f64': [0xbb], 'f64>f32': [0xb6] }
const convert = (from: ValueKind, to: ValueKind, by = CONVERSIONS): readonly number[] => from === to ? [] : by[`${from}>${to}`] as readonly number[]

function zero (kind: ValueKind): number[] {
  if (kind === 'i32') return [CONST, 0]
  if (kind === 'i64') return [0x42, 0]
  if (kind === 'v128') return [0xfd, 0x0c, ...new Array<number>(16).fill(0)]
  return kind === 'f32' ? [0x43, 0, 0, 0, 0] : [0x44, 0, 0, 0, 0, 0, 0, 0, 0]
}

const arguments_ = (count: number): number[] => Array.from({ length: count }, (_, at) => [GET, ...leb(at)]).flat()
export const body = (code: readonly number[]): Uint8Array => joined([leb(code.length), code])
const entry = (cache: Cache, index: number): number[] => [GLOBAL_GET, ...leb(cache.global), GET, ...leb(index), CONST, ...constant(cache.size - 1), 0x71]
/** What the cache holds for this slot and this type: never 0, which an empty entry holds. */
const key = (index: number, ordinal: number): number[] => [GET, ...leb(index), CONST, TYPE_BITS, 0x74, CONST, ...constant(ordinal + 1), 0x72]

export const BYTES: Partial<Record<ValueKind, number>> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c, v128: 0x7b }

/**
 * What stands where `call_indirect` of `wanted` stood, the table index on the stack: the plain call where the cache says
 * the slot holds this type, else the stub `slow`. It is at the site and not in a function, so that the engine still sees
 * which functions this one place calls, and may inline them. `local` is an i32 the body gains, `ordinal` numbers the
 * types that have stubs. The `last` call of a function leaves no frame behind, whichever way it goes: nothing after it is reached.
 */
export function site (cache: Cache, wanted: Known, ordinal: number, slow: number, local: number, last = false): number[] {
  const given = [GET, ...leb(local)]
  const [call, callIndirect] = last ? [RETURN_CALL, RETURN_CALL_INDIRECT] : [CALL, CALL_INDIRECT]
  if (ordinal + 1 >= 1 << TYPE_BITS) return [call, ...leb(slow)]
  return [SET, ...leb(local),
    ...entry(cache, local), GC, ARRAY_GET, ...leb(cache.array), ...key(local, ordinal), 0x46,
    // A block of the type's own: it takes the arguments already on the stack.
    IF, ...constant(wanted.index), ...given, callIndirect, ...leb(wanted.index), 0,
    ELSE, ...given, call, ...leb(slow), END, ...last ? [UNREACHABLE] : []]
}

/**
 * The one function of type `hookType` that prints the line numbered by its parameter, the first time this thread asks for
 * it: written once, as a module of many types has tens of thousands of branches that ask.
 */
export function sayBody (cache: Cache): Uint8Array {
  const flag = [GLOBAL_GET, ...leb(cache.global), GET, 0, CONST, ...constant(cache.size), 0x6a]
  return body([0, ...flag, GC, ARRAY_GET, ...leb(cache.array), 0x45, IF, VOID,
    CONST, 0, TABLE_GET, ...leb(cache.hookTable), 0xd1, 0x45, IF, VOID,
    ...flag, CONST, 1, GC, ARRAY_SET, ...leb(cache.array),
    GET, 0, CONST, 0, CALL_INDIRECT, ...leb(cache.hookType), ...leb(cache.hookTable),
    END, END, END])
}

/** Calls `callee`, which has the type `has`, with the parameters of `wants` in the locals from 0, and leaves what `wants` returns. */
export function converted (wants: FunctionType, has: FunctionType, callee: readonly number[]): number[] {
  const code: number[] = []
  has.parameters.forEach((kind, at) => {
    const from = wants.parameters[at]
    code.push(...from === undefined ? zero(kind) : [GET, ...leb(at), ...convert(from, kind)])
  })
  code.push(...callee)
  const result = wants.results[0]
  const answer = has.results[0]
  if (result === undefined) code.push(...answer === undefined ? [] : [0x1a])
  else code.push(...answer === undefined ? zero(result) : convert(answer, result, RESULTS))
  return code
}

/** The function in the slot of table 0 that the local `index` names: null where it holds none, or the table is not that long. */
export const held = (index: number): number[] => [GET, ...leb(index), 0xfc, 0x10, 0, 0x49, IF, FUNCREF,
  GET, ...leb(index), TABLE_GET, 0, ELSE, 0xd0, FUNCREF, END]

/** Where a call no branch foresaw is sent: `resolve` names the slot of `table` that holds what makes it, or -1. */
export interface Late {
  readonly resolve: number
  readonly table: number
}

/**
 * `said` gives the number of the line to print for a callee whose values are not the caller's kind of number, and `say`
 * the function that prints it.
 */
export function slowStub (cache: Cache, wanted: Known, ordinal: number, say: number, late: Late & { readonly number: number }, others: ReadonlyArray<Known & { readonly said: number | undefined }>): Uint8Array {
  const index = wanted.type.parameters.length
  const found = index + 1
  const given = arguments_(index)
  const slot = found + 1
  const call = (type: number): number[] => [GET, ...leb(index), CALL_INDIRECT, ...leb(type), 0]
  const is = (type: number): number[] => [GET, ...leb(found), GC, REF_TEST, ...constant(type)]
  const code: number[] = [2, 1, FUNCREF, 1, 0x7f, ...held(index), TEE, ...leb(found), 0xd1, IF, VOID,
    // Another thread may have filled the slot, which the host finds out; one that nobody did traps as it would have.
    GET, ...leb(index), CONST, ...constant(late.number), CALL, ...leb(late.resolve), 0x1a,
    GET, ...leb(index), TABLE_GET, 0, SET, ...leb(found), END]
  code.push(...is(wanted.index), IF, VOID)
  if (ordinal + 1 < 1 << TYPE_BITS) code.push(...entry(cache, index), ...key(index, ordinal), GC, ARRAY_SET, ...leb(cache.array))
  code.push(...given, ...call(wanted.index), RETURN, END)
  for (const other of others) {
    code.push(...is(other.index), IF, VOID)
    if (other.said !== undefined) code.push(CONST, ...constant(other.said), CALL, ...leb(say))
    code.push(...converted(wanted.type, other.type, call(other.index)), RETURN, END)
  }
  // None of the branches: the host makes the one that fits and keeps it. With none that can, the call as it was traps.
  code.push(GET, ...leb(index), CONST, ...constant(late.number), CALL, ...leb(late.resolve), TEE, ...leb(slot), CONST, 0x7f, 0x47, IF, VOID,
    ...given, GET, ...leb(slot), CALL_INDIRECT, ...leb(wanted.index), ...leb(late.table), RETURN, END)
  code.push(...given, ...call(wanted.index), END)
  return body(code)
}
