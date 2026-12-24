// A thread learns that another grew the shared memory only when its engine next gets to it, and until then its atomic
// and bulk memory instructions trap "out of bounds" on the new part (plain loads and stores are guarded by the pages
// themselves). The pointer can reach it at once, through a lock or a queue. So each such instruction is turned into a
// call of a small function appended to the module, which first brings the thread's size up to date: `memory.grow 0`
// when the address is past the size the thread knows, and then the instruction. Nothing else moves: no index changes.

import { Reader } from './module-info.js'
import { type Access, type Bulk, BULK, constant, extended, FUNC_TYPE, HEADER_BYTES, importedFunctions, instruction, joined, leb, type MemoryInstruction, PREFIX, ATOMIC_FENCE, SECTION, type Section, sections, typeCount, blockType } from './wasm-code.js'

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

/** The atomics, and the bulk operations, of memory 0: what another thread's growth can fault. */
function shapeOf (found: MemoryInstruction | undefined): Omit<Shape, 'bytes'> | undefined {
  if (found === undefined || found.kind === 'load' || found.kind === 'store') return undefined
  const { params, results } = found
  if (found.kind === 'atomic') return (found as Access).memory === 0 ? { params, results, offset: found.offset, size: found.size, reach: [[0, -1]] } : undefined
  const bulk = found as Bulk
  if (bulk.memories.some((memory) => memory !== 0)) return undefined
  return { params, results, offset: 0, size: 0, reach: bulk.code === BULK.COPY ? [[0, 2], [1, 2]] : [[0, 2]] }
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
    if (op === PREFIX.ATOMIC ? next !== ATOMIC_FENCE && next <= 0x4e : next === BULK.INIT || next === BULK.COPY || next === BULK.FILL) return true
  }
  return false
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
      const shape = shapeOf(instruction(body))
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
