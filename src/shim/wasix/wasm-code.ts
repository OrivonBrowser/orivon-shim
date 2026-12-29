// A module's code read instruction by instruction, and the pieces to write it again: what the rewriters of
// `memory-bounds.ts` and `arena/` share. Only what touches a memory is told; the rest is skipped.

import { Reader } from './module-info.js'

export const SECTION = { CUSTOM: 0, TYPE: 1, IMPORT: 2, FUNCTION: 3, TABLE: 4, MEMORY: 5, GLOBAL: 6, EXPORT: 7, START: 8, ELEMENT: 9, CODE: 10, DATA: 11, DATA_COUNT: 12, TAG: 13 } as const
export const FUNC_TYPE = 0x60
export const ARRAY_TYPE = 0x5e
export const I32 = 0x7f
export const I64 = 0x7e
export const F32 = 0x7d
export const F64 = 0x7c
export const V128 = 0x7b
export const HEADER_BYTES = 8
export const PREFIX = { GC: 0xfb, MISC: 0xfc, SIMD: 0xfd, ATOMIC: 0xfe } as const
export const BULK = { INIT: 8, COPY: 10, FILL: 11 } as const
export const ATOMIC_FENCE = 3

/** Thrown for what this walker does not know: the module is then left as it came. */
export class Unknown extends Error {}

/** A load, store or atomic: its first operand is the address. */
export interface Access {
  readonly kind: 'load' | 'store' | 'atomic'
  /** The prefix and opcode, as written. */
  readonly op: readonly number[]
  /** What follows the memarg: a SIMD lane's number. */
  readonly tail: readonly number[]
  readonly align: number
  readonly offset: number
  readonly memory: number
  readonly params: readonly number[]
  readonly results: readonly number[]
  /** The bytes it reaches from `address + offset`. */
  readonly size: number
}

/** `memory.init`, `memory.copy` or `memory.fill`. */
export interface Bulk {
  readonly kind: 'bulk'
  readonly code: number
  /** The data segment of an `init`. */
  readonly segment: number
  /** The memory written and, for a copy, the one read. */
  readonly memories: readonly number[]
  readonly params: readonly number[]
  readonly results: readonly number[]
}

export type MemoryInstruction = Access | Bulk

export function leb (value: number): number[] {
  const out: number[] = []
  do {
    const byte = value % 128
    value = Math.floor(value / 128)
    out.push(value > 0 ? byte | 0x80 : byte)
  } while (value > 0)
  return out
}

/** `i32.const`'s operand: signed, so a last byte with bit 6 set needs one more. */
export function constant (value: number): number[] {
  const out: number[] = []
  let rest = value | 0
  for (;;) {
    const byte = rest & 0x7f
    rest >>= 7
    const done = (rest === 0 && (byte & 0x40) === 0) || (rest === -1 && (byte & 0x40) !== 0)
    out.push(done ? byte : byte | 0x80)
    if (done) return out
  }
}

/** The types an atomic of the loads, stores and read-modify-writes works on, in the order the opcodes repeat. */
const WIDTHS: ReadonlyArray<readonly [number, number]> = [[I32, 4], [I64, 8], [I32, 1], [I32, 2], [I64, 1], [I64, 2], [I64, 4]]

function atomicShape (code: number): { params: number[], results: number[], size: number } {
  if (code === 0) return { params: [I32, I32], results: [I32], size: 4 }
  if (code === 1) return { params: [I32, I32, I64], results: [I32], size: 4 }
  if (code === 2) return { params: [I32, I64, I64], results: [I32], size: 8 }
  if (code < 0x10 || code > 0x4e) throw new Unknown()
  const [type, size] = WIDTHS[(code - 0x10) % 7] as readonly [number, number]
  if (code < 0x17) return { params: [I32], results: [type], size }
  if (code < 0x1e) return { params: [I32, type], results: [], size }
  if (code < 0x48) return { params: [I32, type], results: [type], size }
  return { params: [I32, type, type], results: [type], size }
}

interface Memarg { readonly align: number, readonly memory: number, readonly offset: number }

function memarg (reader: Reader): Memarg {
  let align = reader.unsigned()
  let memory = 0
  if ((align & 0x40) !== 0) { align &= ~0x40; memory = reader.unsigned() }
  return { align, memory, offset: reader.unsigned() }
}

export function blockType (reader: Reader): void {
  // Never past the end, where a list that says it is longer than its bytes would be read for ever.
  const first = reader.byte()
  // A heap type follows a reference; anything with the top bit set is the start of a type's index.
  if (first === 0x63 || first === 0x64) reader.unsigned()
  else if ((first & 0x80) !== 0) { reader.at--; reader.unsigned() }
}

function skip (reader: Reader, times: number): void {
  for (let index = 0; index < times; index++) reader.unsigned()
}

/** Loads 0x28 to 0x35 and stores 0x36 to 0x3e: the value's type and width. */
const PLAIN: ReadonlyArray<readonly [number, number]> = [
  [I32, 4], [I64, 8], [F32, 4], [F64, 8], [I32, 1], [I32, 1], [I32, 2], [I32, 2], [I64, 1], [I64, 1], [I64, 2], [I64, 2], [I64, 4], [I64, 4],
  [I32, 4], [I64, 8], [F32, 4], [F64, 8], [I32, 1], [I32, 2], [I64, 1], [I64, 2], [I64, 4]
]
const FIRST_STORE = 14
/** The widths of SIMD loads 0 to 10, of lane loads and stores 84 to 91, and of the zero loads 92 and 93. */
const VECTOR = [16, 8, 8, 8, 8, 8, 8, 1, 2, 4, 8]
const LANE = [1, 2, 4, 8]

function access (kind: Access['kind'], op: readonly number[], arg: Memarg, params: readonly number[], results: readonly number[], size: number, tail: readonly number[] = []): Access {
  return { kind, op, tail, ...arg, params, results, size }
}

function atomic (reader: Reader): Access | undefined {
  const code = reader.unsigned()
  if (code === ATOMIC_FENCE) { reader.byte(); return undefined }
  const shape = atomicShape(code)
  return access('atomic', [PREFIX.ATOMIC, ...leb(code)], memarg(reader), shape.params, shape.results, shape.size)
}

function misc (reader: Reader): Bulk | undefined {
  const code = reader.unsigned()
  const three = { kind: 'bulk' as const, code, params: [I32, I32, I32], results: [] }
  if (code === BULK.INIT) { const segment = reader.unsigned(); return { ...three, segment, memories: [reader.unsigned()] } }
  if (code === BULK.COPY) return { ...three, segment: 0, memories: [reader.unsigned(), reader.unsigned()] }
  if (code === BULK.FILL) return { ...three, segment: 0, memories: [reader.unsigned()] }
  if (code > 17) throw new Unknown()
  skip(reader, code < 8 ? 0 : code === 12 || code === 14 ? 2 : 1)
  return undefined
}

function vector (reader: Reader): Access | undefined {
  const code = reader.unsigned()
  const op = [PREFIX.SIMD, ...leb(code)]
  if (code <= 10) return access('load', op, memarg(reader), [I32], [V128], VECTOR[code] as number)
  if (code === 11) return access('store', op, memarg(reader), [I32, V128], [], 16)
  if (code === 92 || code === 93) return access('load', op, memarg(reader), [I32], [V128], code === 92 ? 4 : 8)
  if (code >= 84 && code <= 91) {
    const arg = memarg(reader)
    const lane = [reader.byte()]
    const size = LANE[(code - 84) % 4] as number
    return code < 88 ? access('load', op, arg, [I32, V128], [V128], size, lane) : access('store', op, arg, [I32, V128], [], size, lane)
  }
  if (code === 12 || code === 13) reader.at += 16
  else if (code >= 21 && code <= 34) reader.at += 1
  return undefined
}

/**
 * Where the first instruction from `at` on is that is not a plain one: a constant, arithmetic, a local or a global, a
 * call or branch, a plain load or store. Those are most of a program's, and `instruction` takes ten times as long.
 */
export function pastPlain (bytes: Uint8Array, at: number, end: number): number {
  while (at < end) {
    const op = bytes[at] as number
    let numbers = 1
    if ((op >= 0x45 && op <= 0xc4) || op === 0x0b || op === 0x05 || op === 0x1a || op === 0x1b) numbers = 0
    else if (op >= 0x28 && op <= 0x3e) numbers = ((bytes[at + 1] as number) & 0x40) === 0 ? 2 : 3
    else if (!((op >= 0x20 && op <= 0x24) || op === 0x41 || op === 0x42 || op === 0x0c || op === 0x0d || op === 0x10)) return at
    at++
    for (; numbers > 0; numbers--) while (((bytes[at++] as number) & 0x80) !== 0) continue
  }
  return at
}

/** Reads past one instruction, and tells the one that touches a memory. */
export function instruction (reader: Reader): MemoryInstruction | undefined {
  const op = reader.byte()
  if (op === PREFIX.ATOMIC) return atomic(reader)
  if (op === PREFIX.MISC) return misc(reader)
  // What call-casts.ts writes of the GC prefix: array.new_default, .get, .set and .fill, ref.test and ref.cast. Each is
  // followed by one type. No other of the prefix is read.
  if (op === PREFIX.GC) {
    const code = reader.unsigned()
    if (code !== 0x07 && code !== 0x0b && code !== 0x0e && code !== 0x10 && (code < 0x14 || code > 0x17)) throw new Unknown()
    reader.unsigned()
    return undefined
  }
  if (op === PREFIX.SIMD) return vector(reader)
  if (op >= 0x28 && op <= 0x3e) {
    const [type, size] = PLAIN[op - 0x28] as readonly [number, number]
    const arg = memarg(reader)
    return op - 0x28 < FIRST_STORE ? access('load', [op], arg, [I32], [type], size) : access('store', [op], arg, [I32, type], [], size)
  }
  if (op >= 0x45 && op <= 0xc4) return undefined
  if (op >= 0x20 && op <= 0x26) { reader.unsigned(); return undefined }
  switch (op) {
    case 0x00: case 0x01: case 0x05: case 0x0a: case 0x0b: case 0x0f: case 0x19: case 0x1a: case 0x1b:
    case 0xd1: case 0xd3: case 0xd4: return undefined
    case 0x02: case 0x03: case 0x04: case 0x06: blockType(reader); return undefined
    case 0x07: case 0x08: case 0x09: case 0x0c: case 0x0d: case 0x10: case 0x12: case 0x14: case 0x15: case 0x18:
    case 0x3f: case 0x40: case 0x41: case 0x42: case 0xd0: case 0xd2: case 0xd5: case 0xd6: reader.unsigned(); return undefined
    case 0x11: case 0x13: skip(reader, 2); return undefined
    case 0x0e: skip(reader, reader.unsigned() + 1); return undefined
    case 0x1c: { const count = reader.unsigned(); for (let index = 0; index < count; index++) blockType(reader); return undefined }
    case 0x1f: {
      blockType(reader)
      const count = reader.unsigned()
      for (let index = 0; index < count; index++) skip(reader, reader.byte() < 2 ? 2 : 1)
      return undefined
    }
    case 0x43: reader.at += 4; return undefined
    case 0x44: reader.at += 8; return undefined
    default: throw new Unknown()
  }
}

export function joined (parts: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** Fewer bytes than this are copied faster one by one. */
const SHORT = 32
/** A number of 32 bits written in this many bytes is right for every value. */
const SIZE_BYTES = 5

/** What is written goes in one buffer: an array for each piece, joined after, takes longer than the engine does over a small module. */
export class Writer {
  #bytes: Uint8Array
  at = 0

  constructor (room: number) { this.#bytes = new Uint8Array(room) }

  #room (more: number): void {
    if (this.at + more <= this.#bytes.length) return
    const larger = new Uint8Array(2 * (this.at + more))
    larger.set(this.written())
    this.#bytes = larger
  }

  written (): Uint8Array { return this.#bytes.subarray(0, this.at) }

  copy (from: Uint8Array, start: number, end: number): void {
    this.#room(end - start)
    if (end - start < SHORT) for (let at = start; at < end; at++) this.#bytes[this.at++] = from[at] as number
    else { this.#bytes.set(from.subarray(start, end), this.at); this.at += end - start }
  }

  byte (value: number): void {
    this.#room(1)
    this.#bytes[this.at++] = value
  }

  number (value: number): void {
    for (; value >= 0x80; value >>>= 7) this.byte(value & 0x7f | 0x80)
    this.byte(value)
  }

  /** Leaves room for a size that is known when what it counts is written, and answers where. */
  size (): number {
    this.#room(SIZE_BYTES)
    this.at += SIZE_BYTES
    return this.at
  }

  /** Writes the size of all since `from`, in as many bytes as were left for it. */
  sized (from: number): void {
    let value = this.at - from
    for (let byte = SIZE_BYTES; byte > 0; byte--, value >>>= 7) this.#bytes[from - byte] = value & 0x7f | (byte > 1 ? 0x80 : 0)
  }
}

export interface Section {
  readonly id: number
  readonly start: number
  readonly body: number
  readonly end: number
}

export function sections (bytes: Uint8Array): Section[] {
  const found: Section[] = []
  const file = new Reader(bytes, HEADER_BYTES, bytes.length)
  while (file.at < file.end) {
    const start = file.at
    const id = file.byte()
    const size = file.unsigned()
    const body = file.at
    if (body + size > bytes.length) throw new Unknown()
    found.push({ id, start, body, end: body + size })
    file.at = body + size
  }
  return found
}

/** A section whose entries are counted, with `added` after the ones it had. */
export function extended (bytes: Uint8Array, found: Section, added: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array {
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  const body = joined([leb(count + added.length), bytes.subarray(reader.at, found.end), ...added])
  return joined([[found.id, ...leb(body.length)], body])
}

/** Function types, and the array type that call-casts.ts adds: anything else may make an entry's number differ from the type's. */
export function typeCount (bytes: Uint8Array, found: Section): number {
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  for (let index = 0; index < count; index++) {
    const form = reader.byte()
    if (form === ARRAY_TYPE) { blockType(reader); reader.byte(); continue }
    if (form !== FUNC_TYPE) throw new Unknown()
    for (let half = 0; half < 2; half++) {
      const values = reader.unsigned()
      for (let value = 0; value < values; value++) blockType(reader)
    }
  }
  return count
}

export function importedFunctions (bytes: Uint8Array, found: Section | undefined): number {
  if (found === undefined) return 0
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  let functions = 0
  for (let index = 0; index < count; index++) {
    reader.skipName()
    reader.skipName()
    if (importKind(reader) === 0) functions++
  }
  return functions
}

/** Reads past what an import is, and tells its kind. */
export function importKind (reader: Reader): number {
  const kind = reader.byte()
  if (kind === 0) reader.unsigned()
  else if (kind === 1) { reader.value(); reader.limits() } else if (kind === 2) reader.limits()
  else if (kind === 3) { reader.value(); reader.byte() } else if (kind === 4) { reader.byte(); reader.unsigned() } else throw new Unknown()
  return kind
}

