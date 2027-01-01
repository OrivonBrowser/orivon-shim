// A thread learns that another grew the shared memory only when its engine next gets to it, and until then its atomic
// and bulk memory instructions trap "out of bounds" on the new part. The pointer can reach it at once, through a lock or
// a queue. So each such instruction is turned into a call of a small function appended to the module, which first brings
// the thread's size up to date: `memory.grow 0` when the address is past the size the thread knows, and then the
// instruction. No index changes, and what names a place in a function by its bytes is moved along (code-metadata.ts).
//
// Plain loads and stores are guarded by the memory's pages themselves on x86. On ARM an engine checks a store against the
// size the thread knows, and where it could not reserve the pages it checks both. They are too many to be turned into
// calls. But a thread that may use a pointer of another's has read something that one wrote, with an atomic instruction. So
// who grows the memory writes its size to a word first (memory-size.ts), and an atomic instruction that reads compares
// that word with the size the thread knows after it, and catches up.
//
// The one for `memory.fill` also leaves the pages it is to clear alone where they are clear, in a fill of ZEROS_FROM bytes or
// more: written, they would be the computer's memory. A C library clears what it hands out again without knowing what was
// used of it, so that half a gigabyte reserved, given back and reserved again would else be half a gigabyte.

import { Moved } from './code-metadata.js'
import { type ModuleInfo, readModuleInfo, Reader } from './module-info.js'
import { AHEAD_WORD, firstPages, LEAST_STEP, MOST_PAGES, MOST_STEP, MOST_WORD, SHARE_SHIFT, SIZE_SECTION, stepsNoMore, TURN_MS, TURN_WORD, wordAt } from './memory-size.js'
import { type Access, type Bulk, BULK, constant, extended, FUNC_TYPE, HEADER_BYTES, importedFunctions, instruction, joined, leb, pastPlain, type MemoryInstruction, PREFIX, ATOMIC_FENCE, I32, importKind, SECTION, type Section, sections, typeCount, blockType, Unknown, Writer } from './wasm-code.js'

/** A fill below this is done as it is: looking first costs a small one more than it can save. */
const ZEROS_FROM = 1 << 20
const NOTIFY = 0
const FIRST_ATOMIC_STORE = 0x17
const FIRST_ATOMIC_CHANGE = 0x1e
/** `memory.size` and `memory.grow`. */
const MEMORY_SIZE = 0x3f
const MEMORY_GROW = 0x40
/** An import of a memory. */
const MEMORY_KIND = 2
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
  /** It may read what another thread wrote: an atomic load, exchange or wait. */
  readonly learns: boolean
}

/** The atomics, and the bulk operations, of memory 0: what another thread's growth can fault. */
function shapeOf (found: MemoryInstruction | undefined): Omit<Shape, 'bytes'> | undefined {
  if (found === undefined || found.kind === 'load' || found.kind === 'store') return undefined
  const { params, results } = found
  if (found.kind === 'atomic') {
    const code = found.op[1] as number
    const learns = code !== NOTIFY && !(code >= FIRST_ATOMIC_STORE && code < FIRST_ATOMIC_CHANGE)
    return found.memory === 0 ? { params, results, offset: found.offset, size: found.size, reach: [[0, -1]], fills: false, learns } : undefined
  }
  const bulk = found as Bulk
  if (bulk.memories.some((memory) => memory !== 0)) return undefined
  return { params, results, offset: 0, size: 0, reach: bulk.code === BULK.COPY ? [[0, 2], [1, 2]] : [[0, 2]], fills: bulk.code === BULK.FILL, learns: false }
}

/** Where a number at `at` ends that is 0, which may be written longer than it needs; undefined for another. */
function zeroEnd (bytes: Uint8Array, at: number): number | undefined {
  while (bytes[at] === 0x80) at++
  return bytes[at] === 0 ? at + 1 : undefined
}

/**
 * Where the next instruction to rewrite may be: the next prefix byte followed by such an opcode, with `sizes` also a
 * `memory.size` or `memory.grow`, or `end`. Most functions hold none, and the engine looks for a byte many times faster than
 * instructions are read. Asked with `at` growing.
 */
function candidates (bytes: Uint8Array, end: number, sizes: boolean): (at: number) => number {
  const find = (byte: number, at: number): number => {
    const found = bytes.indexOf(byte, at)
    return found < 0 || found >= end - 1 ? end : found
  }
  /** The next `op` of memory 0, whose number is behind it. */
  const plain = (op: number, at: number): number => {
    let found = find(op, at)
    while (found < end && zeroEnd(bytes, found + 1) === undefined) found = find(op, found + 1)
    return found
  }
  let [atomic, misc] = [-1, -1]
  let [size, grow] = sizes ? [-1, -1] : [end, end]
  return (at) => {
    for (;;) {
      if (atomic < at) atomic = find(PREFIX.ATOMIC, at)
      if (misc < at) misc = find(PREFIX.MISC, at)
      if (size < at) size = plain(MEMORY_SIZE, at)
      if (grow < at) grow = plain(MEMORY_GROW, at)
      const near = Math.min(atomic, misc, size, grow)
      if (near === end || near === size || near === grow) return near
      const next = bytes[near + 1] as number
      // An opcode written longer than it needs is left to the reader.
      if (next >= 0x80 || (near === atomic ? next !== ATOMIC_FENCE && next <= 0x4e : next === BULK.INIT || next === BULK.COPY || next === BULK.FILL)) return near
      at = near + 1
    }
  }
}

/** One number for instructions that do the same: their opcode, alignment and offset, or segment. */
function sameness (found: MemoryInstruction): number {
  if (found.kind === 'bulk') return -1 - (found.code * 2 ** 32 + found.segment)
  return ((found.op[1] as number) * 64 + found.align) * 2 ** 32 + found.offset
}

/** Code in parts, as it is easiest to read. */
type Code = ReadonlyArray<number | Code>

const flat = (code: Code): number[] => (code as readonly unknown[]).flat(Infinity) as number[]

/** The body of a function, with its size before it. */
function bodyOf (code: Code): Uint8Array {
  const body = flat(code)
  return joined([leb(body.length), body])
}

const get = (index: number): number[] => [0x20, index]
const set = (index: number): number[] => [0x21, index]
const number = (value: number): number[] => [0x41, ...constant(value)]

/**
 * Takes the whole pages off the front of a large fill with zeros (address 0, value 1, length 2, and 3 to count with): each
 * is written only where it holds something else. Skipped where the fill is to trap, which it does before it writes anything.
 */
function clearPages (): Code {
  const [BLOCK, LOOP, END, BR, BR_IF, VOID] = [0x02, 0x03, 0x0b, 0x0c, 0x0d, 0x40]
  const [ADD, SUB, AND, SHR_U, LT_U, GE_U] = [0x6a, 0x6b, 0x71, 0x76, 0x49, 0x4f]
  // v128.load, v128.or and v128.any_true.
  const [LOAD, OR, ANY] = [[0xfd, 0, 4], [0xfd, 0x50], [0xfd, 0x53]]
  const [at, value, length, count] = [0, 1, 2, 3]
  const fill = [PREFIX.MISC, BULK.FILL, 0]
  const last = [get(at), get(length), ADD, number(1), SUB]
  const word = (offset: number): Code => [get(count), LOAD, offset]
  return [
    BLOCK, VOID,
    get(value), number(0xff), AND, BR_IF, 0,
    get(length), number(ZEROS_FROM), LT_U, BR_IF, 0,
    last, number(16), SHR_U, 0x3f, 0, GE_U, BR_IF, 0,
    last, get(at), LT_U, BR_IF, 0,
    // Up to the first whole page.
    number(0), get(at), SUB, number(SYSTEM_PAGE - 1), AND, set(count),
    get(at), number(0), get(count), fill,
    get(at), get(count), ADD, set(at), get(length), get(count), SUB, set(length),
    LOOP, VOID,
    get(at), set(count),
    BLOCK, VOID, BLOCK, VOID,
    LOOP, VOID,
    word(0), [16, 32, 48].map((offset) => [word(offset), OR]), ANY, BR_IF, 1,
    get(count), number(64), ADD, set(count),
    get(count), number(SYSTEM_PAGE - 1), AND, BR_IF, 0,
    END, BR, 1, END,
    get(at), number(0), number(SYSTEM_PAGE), fill,
    END,
    get(at), number(SYSTEM_PAGE), ADD, set(at), get(length), number(SYSTEM_PAGE), SUB, set(length),
    get(length), number(SYSTEM_PAGE), GE_U, BR_IF, 0,
    END,
    END
  ]
}

const [IF, END, DROP, VOID, I32_LOAD, I64_CONST] = [0x04, 0x0b, 0x1a, 0x40, 0x28, 0x42]
/** What a wait answers that nobody ended. */
const TIMED_OUT = 2
const CATCH_UP = [0x41, 0, MEMORY_GROW, 0, DROP]
/** `i32.atomic.load`, `.store`, `.rmw.cmpxchg`, `memory.atomic.wait32` and `.notify` of a word. */
const [WORD, STORE, EXCHANGE, WAIT, WAKE] = [0x10, 0x17, 0x48, 0x01, 0x00].map((op) => [PREFIX.ATOMIC, op, 2, 0]) as [number[], number[], number[], number[], number[]]

/**
 * The size the program has (memory-size.ts), and as it knew it: the page of the word is not told while nobody has grown the memory.
 * It is the word where the memory is grown ahead, and the engine's size elsewhere.
 */
function sizeHelper (page: number): Uint8Array {
  const [GT, EQ, TEE, SELECT] = [0x4b, 0x46, 0x22, 0x1b]
  return bodyOf([
    1, 1, I32,
    number(wordAt(page)), WORD, TEE, 0, MEMORY_SIZE, 0, GT, IF, VOID, CATCH_UP, END,
    get(0), number(page), get(0), SELECT,
    number(page), MEMORY_SIZE, 0, TEE, 0, get(0), number(page + 1), EQ, SELECT,
    number(wordAt(page) + AHEAD_WORD), WORD, SELECT, END
  ])
}

/**
 * `memory.grow`, as `growMemory` is for the host: where the memory may be grown ahead, the program's size is moved on over pages the
 * engine has already, and the engine's memory is grown by a step where it has too few. Else each growth is the engine's, and the word
 * follows. It fails past the most the host allows now.
 */
function growHelper (page: number): Uint8Array {
  const [pages, told, want, most, have, to] = [0, 1, 2, 3, 4, 5]
  const [LOOP, BR, BR_IF, RETURN, EQZ, ADD, SUB, EQ, NE, LT, GT, OR, TEE, SELECT] = [0x03, 0x0c, 0x0d, 0x0f, 0x45, 0x6a, 0x6b, 0x46, 0x47, 0x49, 0x4b, 0x72, 0x22, 0x1b]
  const when = [IF, VOID]
  const fail = [when, number(-1), RETURN, END]
  const at = number(wordAt(page))
  const turn = number(wordAt(page) + TURN_WORD)
  const ahead = [number(wordAt(page) + AHEAD_WORD), WORD]
  /** The word `of` bytes on, also in `local`, or `other` where it is 0. */
  const wordOr = (of: number, local: number, other: number): Code => [number(other), number(wordAt(page) + of), WORD, TEE, local, get(local), EQZ, SELECT]
  /** The smaller or the larger of `to` and another, in `to`. */
  const pick = (other: Code, compare: number): Code => [get(to), other, get(to), other, compare, SELECT, set(to)]
  const engine = [number(0), MEMORY_GROW, 0]
  /** Asks the engine for so many pages in all, and goes on where it refuses. */
  const refused = (size: number): Code => [get(size), get(have), SUB, MEMORY_GROW, 0, number(-1), EQ, when]
  return bodyOf([
    1, 5, I32,
    LOOP, VOID,
    wordOr(0, told, page + 1), get(pages), ADD, set(want),
    ahead, EQZ, when, engine, get(pages), ADD, set(want), END,
    // After the word is read: what is answered is a size this thread's engine knows of.
    get(pages), EQZ, when, CATCH_UP, get(want), RETURN, END,
    wordOr(MOST_WORD, most, MOST_PAGES), set(most),
    get(want), get(most), GT, get(pages), number(MOST_PAGES), GT, OR, fail,
    ahead, EQZ, when,
    get(pages), MEMORY_GROW, 0, TEE, have, number(-1), EQ, fail,
    get(have), get(pages), ADD, set(want),
    LOOP, VOID,
    at, WORD, TEE, told, get(want), LT, when, at, get(told), get(want), EXCHANGE, get(told), NE, BR_IF, 1, END,
    END,
    get(have), RETURN,
    END,
    get(want), MEMORY_SIZE, 0, GT, when,
    engine, get(want), LT, when,
    // Another thread is at it: what it does is waited for, and looked at anew.
    turn, number(0), number(1), EXCHANGE, when,
    turn, number(1), I64_CONST, constant(TURN_MS * 1e6), WAIT, number(TIMED_OUT), EQ, when, turn, number(0), STORE, END,
    BR, 3,
    END,
    engine, TEE, have, get(want), LT, when,
    // As `stepTo` has it.
    get(have), number(SHARE_SHIFT), 0x76, number(LEAST_STEP), OR, set(to), pick(number(MOST_STEP), LT),
    get(have), get(to), ADD, set(to), pick(get(want), GT), pick(get(most), LT),
    refused(to), refused(want), END, END,
    END,
    turn, number(0), STORE, turn, number(-1), WAKE, DROP,
    engine, get(want), LT, fail,
    END, END,
    at, get(told), get(want), EXCHANGE, get(told), NE, BR_IF, 0,
    END,
    get(want), get(pages), SUB, END
  ])
}

/**
 * A program rewritten ahead by an older host, with these two as they are made now, which its section then says: it has an engine's
 * `memory.grow` for each of its own. Only the sizes of its functions are read, so this costs little more than a copy of it. One
 * where either is not found is answered as it came, and its memory is not grown ahead.
 */
export function growAhead (bytes: Uint8Array): Uint8Array {
  const { sizePage: page, goesBySize } = readModuleInfo(bytes)
  const all = sections(bytes)
  const code = all.find((entry) => entry.id === SECTION.CODE)
  if (page === undefined || goesBySize === true || code === undefined) return bytes
  const size = String([1, 1, I32, number(page), MEMORY_SIZE, 0, 0x22, 0, get(0), number(page + 1), 0x46, 0x1b, END])
  /** How each of the older ones told the size. */
  const tell = `,${String([number(wordAt(page)), get(3), get(2), EXCHANGE])},`
  const reader = new Reader(bytes, code.body, code.end)
  const parts: Uint8Array[] = []
  const made = new Set<unknown>()
  let written = code.body
  for (let left = reader.unsigned(); left > 0; left--) {
    const from = reader.at
    const length = reader.unsigned()
    const at = reader.at
    reader.at += length
    // One or three locals, all numbers.
    if (length > MOST_OLD_BYTES || bytes[at] !== 1 || (bytes[at + 1] !== 1 && bytes[at + 1] !== 3) || bytes[at + 2] !== I32) continue
    const body = String(bytes.subarray(at, reader.at))
    const make = body === size ? sizeHelper : body.includes(tell) ? growHelper : undefined
    if (make === undefined) continue
    made.add(make)
    parts.push(bytes.subarray(written, from), make(page))
    written = reader.at
  }
  if (made.size < 2) return bytes
  const body = joined([...parts, bytes.subarray(written, code.end)])
  const said = sizeSection(page)
  return joined([bytes.subarray(0, HEADER_BYTES), ...all.map((entry) => {
    if (entry === code) return joined([[SECTION.CODE, ...leb(body.length)], body])
    return entry.id === SECTION.CUSTOM && new Reader(bytes, entry.body, entry.end).name() === SIZE_SECTION ? said : bytes.subarray(entry.start, entry.end)
  })])
}

/** None of the older ones is longer. */
const MOST_OLD_BYTES = 128

/** Made once: each module a program writes as it runs may hold a fill. */
let clearing: readonly number[] | undefined

/** The function that stands in for one instruction: no locals but its operands, and one to clear pages with. */
function helper ({ bytes, params, reach, offset, size, fills, learns }: Shape, page: number | undefined): Uint8Array {
  const code: number[] = fills ? [1, 1, 0x7f] : [0]
  for (const [address, length] of reach) {
    // The page of the last byte reached, against the size in pages this thread knows.
    code.push(...get(address))
    if (length < 0) code.push(0x41, ...constant(offset + size - 1), 0x6a)
    else code.push(...get(length), 0x6a, 0x41, 1, 0x6b)
    code.push(0x41, 16, 0x76, 0x3f, 0, 0x4f, 0x04, 0x40, 0x41, 0, 0x40, 0, 0x1a, 0x0b)
  }
  if (fills) code.push(...clearing ??= flat(clearPages()))
  params.forEach((_, index) => code.push(...get(index)))
  const after = learns && page !== undefined ? [...number(wordAt(page)), I32_LOAD, 2, 0, MEMORY_SIZE, 0, 0x4b, IF, VOID, ...CATCH_UP, END] : []
  const body = joined([code, bytes, after, [END]])
  return joined([leb(body.length), body])
}

/** What is appended to a module in place of its instructions. */
interface Helper { readonly params: readonly number[], readonly results: readonly number[], readonly body: Uint8Array }

/** `learns` tells whether an instruction of it may read what another thread wrote. */
interface Rewritten { readonly bytes: Uint8Array, readonly learns: boolean }

/** `sizes`: its `memory.size` and `memory.grow` too, which a program that was given the page before has in its own two functions only. */
function rewrite (bytes: Uint8Array, page: number | undefined, sizes = page !== undefined): Rewritten {
  const same = { bytes, learns: false }
  const all = sections(bytes)
  const find = (id: number): Section | undefined => all.find((entry) => entry.id === id)
  const types = find(SECTION.TYPE)
  const functions = find(SECTION.FUNCTION)
  const code = find(SECTION.CODE)
  if (types === undefined || functions === undefined || code === undefined) return same
  const reader = new Reader(bytes, code.body, code.end)
  const count = reader.unsigned()
  const next = candidates(bytes, code.end, sizes)
  // A module that code makes while it runs is small and mostly has none: nothing more of it is read.
  if (next(reader.at) === code.end) return same

  const firstType = typeCount(bytes, types)
  const imported = importedFunctions(bytes, find(SECTION.IMPORT))
  const firstHelper = imported + count
  const moved = new Moved()
  const helpers: Helper[] = []
  const numbers = new Map<number | string, number>()
  let learns = false
  const helperFor = (key: number | string, make: () => Helper): number => {
    let at = numbers.get(key)
    if (at === undefined) numbers.set(key, at = helpers.push(make()) - 1)
    return at
  }
  /** The helper for the instruction that starts at `at`, past which it reads. */
  const standIn = (body: Reader, at: number): number | undefined => {
    const op = bytes[at]
    const past = sizes && (op === MEMORY_SIZE || op === MEMORY_GROW) ? zeroEnd(bytes, at + 1) : undefined
    if (page !== undefined && past !== undefined) {
      body.at = past
      return op === MEMORY_SIZE
        ? helperFor('size', () => ({ params: [], results: [I32], body: sizeHelper(page) }))
        : helperFor('grow', () => ({ params: [I32], results: [I32], body: growHelper(page) }))
    }
    const found = instruction(body)
    const shape = shapeOf(found)
    if (shape === undefined) return undefined
    if (shape.learns) learns = true
    return helperFor(sameness(found as MemoryInstruction), () => ({ params: shape.params, results: shape.results, body: helper({ ...shape, bytes: bytes.subarray(at, body.at) }, page) }))
  }
  const out = new Writer(code.end - code.body + 1024)
  /** Whatever is before this is written: functions with nothing to rewrite are copied together. */
  let written = reader.at
  for (let index = 0; index < count; index++) {
    const sizeAt = reader.at
    const size = reader.unsigned()
    const start = reader.at
    const end = start + size
    if (end > code.end) return same
    reader.at = end
    if (next(start) >= end) continue
    const body = new Reader(bytes, start, end)
    const locals = body.unsigned()
    for (let local = 0; local < locals; local++) { body.unsigned(); blockType(body) }
    let from = -1
    let by = 0
    while (next(body.at) < end) {
      const at = body.at = pastPlain(bytes, body.at, end)
      if (at >= end) break
      const helperAt = standIn(body, at)
      if (helperAt === undefined) continue
      if (from < 0) {
        out.copy(bytes, written, sizeAt)
        written = start
        from = out.size()
      }
      out.copy(bytes, written, at)
      written = body.at
      const before = out.at
      out.byte(0x10)
      out.number(firstHelper + helperAt)
      by += out.at - before - (body.at - at)
      moved.note(imported + index, body.at - start, by)
    }
    if (from < 0) continue
    out.copy(bytes, written, end)
    written = end
    out.sized(from)
  }
  if (helpers.length === 0) return same
  out.copy(bytes, written, reader.at)

  const signatures = helpers.map(({ params, results }) => [FUNC_TYPE, params.length, ...params, results.length, ...results])
  const codeBody = joined([leb(count + helpers.length), out.written(), ...helpers.map(({ body }) => body)])
  const replaced = new Map<Section, Uint8Array>([
    [types, extended(bytes, types, signatures)],
    [functions, extended(bytes, functions, helpers.map((_, index) => leb(firstType + index)))],
    [code, joined([[SECTION.CODE, ...leb(codeBody.length)], codeBody])]
  ])
  return { learns, bytes: joined([bytes.subarray(0, HEADER_BYTES), ...all.map((entry) => replaced.get(entry) ?? moved.section(bytes, entry))]) }
}

/** The section that names the page, of a program that goes by the word in it. */
function sizeSection (page: number): Uint8Array {
  const name = new TextEncoder().encode(SIZE_SECTION)
  const said = [name.length, ...name, ...leb(page), 1]
  return joined([[SECTION.CUSTOM, said.length, ...said]])
}

/** The program with a page more at its start, `page`, and a section that names it. */
function withPage (bytes: Uint8Array, page: number): Uint8Array {
  const imports = sections(bytes).find((entry) => entry.id === SECTION.IMPORT) as Section
  const reader = new Reader(bytes, imports.body, imports.end)
  const count = reader.unsigned()
  for (let index = 0; index < count; index++) {
    reader.skipName()
    reader.skipName()
    if (reader.byte() !== MEMORY_KIND) { reader.at--; importKind(reader); continue }
    const flags = reader.at
    reader.byte()
    reader.unsigned()
    const body = joined([bytes.subarray(imports.body, flags + 1), leb(page + 1), bytes.subarray(reader.at, imports.end)])
    return joined([bytes.subarray(0, imports.start), [SECTION.IMPORT, ...leb(body.length)], body, bytes.subarray(imports.end), sizeSection(page)])
  }
  throw new Unknown()
}

/**
 * The bytes to compile for a module whose memory is shared, one of a program that has its size in `page`. One this cannot
 * read is answered as it came: the engine says what is wrong with it, and one that is right but new to this walker keeps the
 * engine's own behaviour.
 */
export function followMemoryGrowth (bytes: Uint8Array, page?: number): Uint8Array {
  try {
    return rewrite(bytes, page).bytes
  } catch {
    return bytes
  }
}

/**
 * `followMemoryGrowth` for code that is about to run in `memory`, a library or what a program wrote, which grows by steps until then:
 * code this cannot read may grow it by an engine's instruction, so it does no more (memory-size.ts).
 */
export function followIn (memory: WebAssembly.Memory, bytes: Uint8Array, page: number | undefined): Uint8Array {
  try {
    return rewrite(bytes, page).bytes
  } catch {
    stepsNoMore(memory, page)
    return bytes
  }
}

const isLibrary = (info: ModuleInfo): boolean => info.dynamic !== undefined && !info.exports.some(({ name }) => name === '_start')

/**
 * The same for the program itself, which gets the page where it has something to look there for. A library that is rewritten
 * ahead comes here too and gets none: where the page lies is its program's to say, and any other address is that program's data.
 * It learns of the page when it is loaded.
 */
export function followOwnGrowth (bytes: Uint8Array): Uint8Array {
  try {
    const info = readModuleInfo(bytes)
    // One that is rewritten once more, for the arena say, may be running: what lies behind its page is its data.
    if (info.sizePage !== undefined) return rewrite(bytes, info.sizePage, false).bytes
    const page = isLibrary(info) ? undefined : firstPages(info)
    if (page !== undefined) {
      const { bytes: made, learns } = rewrite(bytes, page)
      if (learns || info.dynamic !== undefined) return withPage(made, page)
    }
  } catch {}
  return followMemoryGrowth(bytes)
}
