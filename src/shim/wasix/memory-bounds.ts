// A thread learns that another grew the shared memory only when its engine next gets to it, and until then its atomic
// and bulk memory instructions trap "out of bounds" on the new part (plain loads and stores are guarded by the pages
// themselves). The pointer can reach it at once, through a lock or a queue. So each such instruction is turned into a
// call of a small function appended to the module, which first brings the thread's size up to date: `memory.grow 0`
// when the address is past the size the thread knows, and then the instruction. Nothing else moves: no index changes.

import { Reader } from './module-info.js'

const SECTION = { TYPE: 1, IMPORT: 2, FUNCTION: 3, CODE: 10 } as const
const FUNC_TYPE = 0x60
const I32 = 0x7f
const I64 = 0x7e
const HEADER_BYTES = 8
const PREFIX = { MISC: 0xfc, SIMD: 0xfd, ATOMIC: 0xfe } as const
const MEMORY_INIT = 8
const MEMORY_COPY = 10
const MEMORY_FILL = 11
const ATOMIC_FENCE = 3

/** Thrown for what this walker does not know: the module is then left as it came. */
class Unknown extends Error {}

/** One rewritten instruction: its bytes, its operands, its result, and how far it reaches from which operand. */
interface Shape {
  readonly bytes: Uint8Array
  readonly params: readonly number[]
  readonly results: readonly number[]
  /** `[address, length]` operand numbers; a length of -1 is `size` bytes at `offset`. */
  readonly reach: ReadonlyArray<readonly [number, number]>
  readonly offset: number
  readonly size: number
}

function leb (value: number): number[] {
  const out: number[] = []
  do {
    const byte = value % 128
    value = Math.floor(value / 128)
    out.push(value > 0 ? byte | 0x80 : byte)
  } while (value > 0)
  return out
}

/** `i32.const`'s operand: signed, so a last byte with bit 6 set needs one more. */
function constant (value: number): number[] {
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

function memarg (reader: Reader): number {
  const align = reader.unsigned()
  if ((align & 0x40) !== 0) reader.unsigned()
  return reader.unsigned()
}

function blockType (reader: Reader): void {
  const first = reader.bytes[reader.at] as number
  reader.at++
  // A heap type follows a reference; anything with the top bit set is the start of a type's index.
  if (first === 0x63 || first === 0x64) reader.unsigned()
  else if ((first & 0x80) !== 0) { reader.at--; reader.unsigned() }
}

function skip (reader: Reader, times: number): void {
  for (let index = 0; index < times; index++) reader.unsigned()
}

/** Reads past one instruction; answers its shape when it is one to rewrite. */
function instruction (reader: Reader): Omit<Shape, 'bytes'> | undefined {
  const op = reader.byte()
  if (op === PREFIX.ATOMIC) {
    const code = reader.unsigned()
    if (code === ATOMIC_FENCE) { reader.byte(); return undefined }
    const shape = atomicShape(code)
    return { params: shape.params, results: shape.results, size: shape.size, offset: memarg(reader), reach: [[0, -1]] }
  }
  if (op === PREFIX.MISC) {
    const code = reader.unsigned()
    const three = { params: [I32, I32, I32], results: [], size: 0, offset: 0 }
    if (code === MEMORY_INIT) { skip(reader, 2); return { ...three, reach: [[0, 2]] } }
    if (code === MEMORY_COPY) { skip(reader, 2); return { ...three, reach: [[0, 2], [1, 2]] } }
    if (code === MEMORY_FILL) { skip(reader, 1); return { ...three, reach: [[0, 2]] } }
    if (code > 17) throw new Unknown()
    skip(reader, code < 8 ? 0 : code === 12 || code === 14 ? 2 : 1)
    return undefined
  }
  if (op === PREFIX.SIMD) {
    const code = reader.unsigned()
    if (code <= 11 || code === 92 || code === 93) memarg(reader)
    else if (code === 12 || code === 13) reader.at += 16
    else if (code >= 21 && code <= 34) reader.at += 1
    else if (code >= 84 && code <= 91) { memarg(reader); reader.at += 1 }
    return undefined
  }
  if (op >= 0x28 && op <= 0x3e) { memarg(reader); return undefined }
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

/**
 * False where a function holds no instruction to rewrite: nowhere a prefix byte followed by such an opcode. Most hold
 * none, and looking for the pair costs a tenth of reading each instruction.
 */
function mayReach (bytes: Uint8Array, start: number, end: number): boolean {
  for (let at = start; at < end - 1; at++) {
    const op = bytes[at] as number
    if (op !== PREFIX.ATOMIC && op !== PREFIX.MISC) continue
    const next = bytes[at + 1] as number
    // An opcode written longer than it needs is left to the reader.
    if (next >= 0x80) return true
    if (op === PREFIX.ATOMIC ? next !== ATOMIC_FENCE && next <= 0x4e : next === MEMORY_INIT || next === MEMORY_COPY || next === MEMORY_FILL) return true
  }
  return false
}

function joined (parts: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** The function that stands in for one instruction: no locals but its operands. */
function helper ({ bytes, params, reach, offset, size }: Shape): Uint8Array {
  const get = (index: number): number[] => [0x20, index]
  const code: number[] = [0]
  for (const [address, length] of reach) {
    // The page of the last byte reached, against the size in pages this thread knows.
    code.push(...get(address))
    if (length < 0) code.push(0x41, ...constant(offset + size - 1), 0x6a)
    else code.push(...get(length), 0x6a, 0x41, 1, 0x6b)
    code.push(0x41, 16, 0x76, 0x3f, 0, 0x4f, 0x04, 0x40, 0x41, 0, 0x40, 0, 0x1a, 0x0b)
  }
  params.forEach((_, index) => code.push(...get(index)))
  const body = joined([code, bytes, [0x0b]])
  return joined([leb(body.length), body])
}

interface Section {
  readonly id: number
  readonly start: number
  readonly body: number
  readonly end: number
}

function sections (bytes: Uint8Array): Section[] {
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
function extended (bytes: Uint8Array, found: Section, added: ReadonlyArray<Uint8Array | readonly number[]>): Uint8Array {
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  const body = joined([leb(count + added.length), bytes.subarray(reader.at, found.end), ...added])
  return joined([[found.id, ...leb(body.length)], body])
}

/** Plain function types only: anything else would make an entry's number differ from the type's. */
function typeCount (bytes: Uint8Array, found: Section): number {
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  for (let index = 0; index < count; index++) {
    if (reader.byte() !== FUNC_TYPE) throw new Unknown()
    for (let half = 0; half < 2; half++) {
      const values = reader.unsigned()
      for (let value = 0; value < values; value++) blockType(reader)
    }
  }
  return count
}

function importedFunctions (bytes: Uint8Array, found: Section | undefined): number {
  if (found === undefined) return 0
  const reader = new Reader(bytes, found.body, found.end)
  const count = reader.unsigned()
  let functions = 0
  for (let index = 0; index < count; index++) {
    reader.name()
    reader.name()
    const kind = reader.byte()
    if (kind === 0) { functions++; reader.unsigned() } else if (kind === 1) { reader.value(); reader.limits() } else if (kind === 2) reader.limits()
    else if (kind === 3) { reader.value(); reader.byte() } else if (kind === 4) { reader.byte(); reader.unsigned() } else throw new Unknown()
  }
  return functions
}

function rewrite (bytes: Uint8Array): Uint8Array {
  const all = sections(bytes)
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const types = find(SECTION.TYPE)
  const functions = find(SECTION.FUNCTION)
  const code = find(SECTION.CODE)
  if (types === undefined || functions === undefined || code === undefined) return bytes

  const firstType = typeCount(bytes, types)
  const reader = new Reader(bytes, code.body, code.end)
  const count = reader.unsigned()
  const firstHelper = importedFunctions(bytes, find(SECTION.IMPORT)) + count

  const helpers: Shape[] = []
  const numbers = new Map<string, number>()
  const bodies: Uint8Array[] = []
  for (let index = 0; index < count; index++) {
    const sizeAt = reader.at
    const size = reader.unsigned()
    const start = reader.at
    const end = start + size
    if (!mayReach(bytes, start, end)) {
      reader.at = end
      bodies.push(bytes.subarray(sizeAt, end))
      continue
    }
    const body = new Reader(bytes, start, end)
    const locals = body.unsigned()
    for (let local = 0; local < locals; local++) { body.unsigned(); blockType(body) }
    const parts: Array<Uint8Array | number[]> = []
    let copied = start
    while (body.at < end) {
      const at = body.at
      const shape = instruction(body)
      if (shape === undefined) continue
      const instructionBytes = bytes.subarray(at, body.at)
      const key = instructionBytes.join()
      let number = numbers.get(key)
      if (number === undefined) {
        number = helpers.push({ ...shape, bytes: instructionBytes }) - 1
        numbers.set(key, number)
      }
      parts.push(bytes.subarray(copied, at), [0x10, ...leb(firstHelper + number)])
      copied = body.at
    }
    reader.at = end
    if (parts.length === 0) {
      bodies.push(bytes.subarray(sizeAt, end))
      continue
    }
    const changed = joined([...parts, bytes.subarray(copied, end)])
    bodies.push(joined([leb(changed.length), changed]))
  }
  if (helpers.length === 0) return bytes

  const signatures = helpers.map(({ params, results }) => [FUNC_TYPE, params.length, ...params, results.length, ...results])
  const codeBody = joined([leb(count + helpers.length), ...bodies, ...helpers.map(helper)])
  const replaced = new Map<Section, Uint8Array>([
    [types, extended(bytes, types, signatures)],
    [functions, extended(bytes, functions, helpers.map((_, index) => leb(firstType + index)))],
    [code, joined([[SECTION.CODE, ...leb(codeBody.length)], codeBody])]
  ])
  return joined([bytes.subarray(0, HEADER_BYTES), ...all.map((entry) => replaced.get(entry) ?? bytes.subarray(entry.start, entry.end))])
}

/**
 * The bytes to compile for a module whose memory is shared. One this cannot read is answered as it came: the engine
 * says what is wrong with it, and one that is right but new to this walker keeps the engine's own behaviour.
 */
export function followMemoryGrowth (bytes: Uint8Array): Uint8Array {
  try {
    return rewrite(bytes)
  } catch {
    return bytes
  }
}
