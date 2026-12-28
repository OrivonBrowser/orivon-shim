// A thread learns that another grew the shared memory only when its engine next gets to it, and until then its atomic
// and bulk memory instructions trap "out of bounds" on the new part (plain loads and stores are guarded by the pages
// themselves). The pointer can reach it at once, through a lock or a queue. So each such instruction is turned into a
// call of a small function appended to the module, which first brings the thread's size up to date: `memory.grow 0`
// when the address is past the size the thread knows, and then the instruction. Nothing else moves: no index changes.
//
// The one for `memory.fill` also leaves the pages it is to clear alone where they are clear, in a fill of ZEROS_FROM bytes or
// more: written, they would be the computer's memory. A C library clears what it hands out again without knowing what was
// used of it, so that half a gigabyte reserved, given back and reserved again would else be half a gigabyte.

import { Reader } from './module-info.js'
import { type Access, type Bulk, BULK, constant, extended, FUNC_TYPE, HEADER_BYTES, importedFunctions, instruction, joined, leb, pastPlain, type MemoryInstruction, PREFIX, ATOMIC_FENCE, SECTION, type Section, sections, typeCount, blockType } from './wasm-code.js'

/** A fill below this is done as it is: looking first costs a small one more than it can save. */
const ZEROS_FROM = 1 << 20
/** The unit an operating system gives memory in. */
const SYSTEM_PAGE = 4096

/** One rewritten instruction: its bytes, its operands, its result, and how far it reaches from which operand. */
interface Shape {
  readonly bytes: Uint8Array
  readonly params: readonly number[]
  readonly results: readonly number[]
  /** `[address, length]` operand numbers; a length of -1 is `size` bytes at `offset`. */
  readonly reach: ReadonlyArray<readonly [number, number]>
  readonly offset: number
  readonly size: number
  readonly fills: boolean
}

/** The atomics, and the bulk operations, of memory 0: what another thread's growth can fault. */
function shapeOf (found: MemoryInstruction | undefined): Omit<Shape, 'bytes'> | undefined {
  if (found === undefined || found.kind === 'load' || found.kind === 'store') return undefined
  const { params, results } = found
  if (found.kind === 'atomic') return (found as Access).memory === 0 ? { params, results, offset: found.offset, size: found.size, reach: [[0, -1]], fills: false } : undefined
  const bulk = found as Bulk
  if (bulk.memories.some((memory) => memory !== 0)) return undefined
  return { params, results, offset: 0, size: 0, reach: bulk.code === BULK.COPY ? [[0, 2], [1, 2]] : [[0, 2]], fills: bulk.code === BULK.FILL }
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

const get = (index: number): number[] => [0x20, index]
const set = (index: number): number[] => [0x21, index]
const number = (value: number): number[] => [0x41, ...constant(value)]

/**
 * Takes the whole pages off the front of a large fill with zeros (address 0, value 1, length 2, and 3 to count with): each
 * is written only where it holds something else. Skipped where the fill is to trap, which it does before it writes anything.
 */
function clearPages (): number[] {
  const [BLOCK, LOOP, END, BR, BR_IF, VOID] = [0x02, 0x03, 0x0b, 0x0c, 0x0d, 0x40]
  const [ADD, SUB, AND, SHR_U, LT_U, GE_U] = [0x6a, 0x6b, 0x71, 0x76, 0x49, 0x4f]
  // v128.load, v128.or and v128.any_true.
  const [LOAD, OR, ANY] = [[0xfd, 0, 4], [0xfd, 0x50], [0xfd, 0x53]]
  const [at, value, length, count] = [0, 1, 2, 3]
  const fill = [PREFIX.MISC, BULK.FILL, 0]
  const last = [...get(at), ...get(length), ADD, ...number(1), SUB]
  const word = (offset: number): number[] => [...get(count), ...LOAD, offset]
  return [
    BLOCK, VOID,
    ...get(value), ...number(0xff), AND, BR_IF, 0,
    ...get(length), ...number(ZEROS_FROM), LT_U, BR_IF, 0,
    ...last, ...number(16), SHR_U, 0x3f, 0, GE_U, BR_IF, 0,
    ...last, ...get(at), LT_U, BR_IF, 0,
    // Up to the first whole page.
    ...number(0), ...get(at), SUB, ...number(SYSTEM_PAGE - 1), AND, ...set(count),
    ...get(at), ...number(0), ...get(count), ...fill,
    ...get(at), ...get(count), ADD, ...set(at), ...get(length), ...get(count), SUB, ...set(length),
    LOOP, VOID,
    ...get(at), ...set(count),
    BLOCK, VOID, BLOCK, VOID,
    LOOP, VOID,
    ...word(0), ...[16, 32, 48].flatMap((offset) => [...word(offset), ...OR]), ...ANY, BR_IF, 1,
    ...get(count), ...number(64), ADD, ...set(count),
    ...get(count), ...number(SYSTEM_PAGE - 1), AND, BR_IF, 0,
    END, BR, 1, END,
    ...get(at), ...number(0), ...number(SYSTEM_PAGE), ...fill,
    END,
    ...get(at), ...number(SYSTEM_PAGE), ADD, ...set(at), ...get(length), ...number(SYSTEM_PAGE), SUB, ...set(length),
    ...get(length), ...number(SYSTEM_PAGE), GE_U, BR_IF, 0,
    END,
    END
  ]
}

/** The function that stands in for one instruction: no locals but its operands, and one to clear pages with. */
function helper ({ bytes, params, reach, offset, size, fills }: Shape): Uint8Array {
  const code: number[] = fills ? [1, 1, 0x7f] : [0]
  for (const [address, length] of reach) {
    // The page of the last byte reached, against the size in pages this thread knows.
    code.push(...get(address))
    if (length < 0) code.push(0x41, ...constant(offset + size - 1), 0x6a)
    else code.push(...get(length), 0x6a, 0x41, 1, 0x6b)
    code.push(0x41, 16, 0x76, 0x3f, 0, 0x4f, 0x04, 0x40, 0x41, 0, 0x40, 0, 0x1a, 0x0b)
  }
  if (fills) code.push(...clearPages())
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
  // A module that code makes while it runs is small and mostly has none: nothing more of it is read.
  if (!mayReach(bytes, code.body, code.end)) return bytes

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
    if (end > code.end) return bytes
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
    for (;;) {
      const at = body.at = pastPlain(bytes, body.at, end)
      if (at >= end) break
      const shape = shapeOf(instruction(body))
      if (shape === undefined) continue
      const instructionBytes = bytes.subarray(at, body.at)
      const key = instructionBytes.join()
      let helperAt = numbers.get(key)
      if (helperAt === undefined) {
        helperAt = helpers.push({ ...shape, bytes: instructionBytes }) - 1
        numbers.set(key, helperAt)
      }
      parts.push(bytes.subarray(copied, at), [0x10, ...leb(firstHelper + helperAt)])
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
