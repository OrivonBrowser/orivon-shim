// The word that says how large a program's memory is, for its threads to compare with the size each remembers
// (memory-bounds.ts says why). It has a page of its own behind the program's first ones, which a rewritten program asks
// for with them and does not see: until the memory grows, `memory.size` answers the size without it.
//
// That size is the program's own. The engine's memory is grown ahead of it, in steps: on Windows and macOS an engine gives
// the whole memory its rights again each time it grows, so that a program which asks for 64 KiB at a time would pay for its
// size squared. What lies between the two is zeros, and nobody's until the word is moved over it.
//
// That holds only while all that grows the memory goes by the word. An engine's own `memory.grow` starts at the engine's end:
// what was ahead would be lost, and what it takes be given out again. So a memory is grown ahead only where a word in it says
// so, which the host sets for a program whose own section says that it goes by the size (`SIZE_SECTION`), and takes back where
// code comes into it that this host cannot read. Everywhere else each growth is the engine's, and the word follows it.

import type { DynamicLinking, ModuleInfo } from './module-info.js'

const PAGE = 65_536
/** The stack of a program that loads libraries, which the host places before its data: what Wasmer gives it. */
export const STACK_SIZE = 8 * 1024 * 1024
const align = (value: number, to: number): number => Math.ceil(value / to) * to

/** Where the host places the data of a program that loads libraries, and where its heap may begin. */
export function dataOf (dynamic: DynamicLinking): { readonly memoryBase: number, readonly heapBase: number } {
  const memoryBase = align(STACK_SIZE, Math.max(2 ** dynamic.memoryAlignment, PAGE))
  return { memoryBase, heapBase: align(memoryBase + dynamic.memorySize, 16) }
}

/** The page for the word: the one after those the program starts with. None in a memory that cannot be so large. */
export function firstPages (info: ModuleInfo): number | undefined {
  const memory = info.imports.find((entry) => entry.kind === 'memory')
  if (memory?.kind !== 'memory' || !memory.limits.shared) return undefined
  const pages = Math.max(memory.limits.minimum, info.dynamic === undefined ? 0 : Math.ceil(dataOf(info.dynamic).heapBase / PAGE))
  return pages + 1 > (memory.limits.maximum ?? 0) ? undefined : pages
}

/**
 * The custom section of a rewritten program that names the page, and then, as a 1, says that its `memory.grow` and `memory.size`
 * go by the word alone. An older host reads the page only, and leaves the memory to grow as it does there.
 */
export const SIZE_SECTION = 'orivon.size'

/** The address of the word in the page `page`. */
export const wordAt = (page: number): number => page * PAGE

/** Beside it, the pages the memory may have for now, 0 where nobody has said (`memory.grow` past it fails as at the memory's own most). */
export const MOST_WORD = 4

/** Beside those, 1 where the memory may be grown ahead, which `memory.grow` looks at each time. */
export const AHEAD_WORD = 8

/** And 1 while a thread has the engine grow ahead: two at once would each add a step. */
export const TURN_WORD = 12
/** After so long that thread is taken to be gone. Two turns at once do no more than a step too many. */
export const TURN_MS = 100

/** The most pages a memory can have. */
export const MOST_PAGES = 65_536
/** A step is an eighth of what the memory has, 1 MiB at the least and 32 MiB at the most. */
export const SHARE_SHIFT = 3
export const LEAST_STEP = 16
export const MOST_STEP = 512

/** The size to grow a memory of `have` pages to where it needs `want` and may have `most`. */
export const stepTo = (have: number, want: number, most: number): number =>
  Math.min(most, Math.max(want, have + Math.min(MOST_STEP, have >> SHARE_SHIFT | LEAST_STEP)))

/** Has the program's own `memory.grow` fail past `pages`; false where the program was not rewritten for it. */
export function boundMemory (memory: WebAssembly.Memory, page: number | undefined, pages: number): boolean {
  if (page === undefined) return false
  Atomics.store(new Int32Array(memory.buffer, wordAt(page) + MOST_WORD, 1), 0, Math.min(Math.floor(pages), MOST_PAGES))
  return true
}

const wordOf = (memory: WebAssembly.Memory, page: number, word = 0): Int32Array => new Int32Array(memory.buffer, wordAt(page) + word, 1)

/** Lets a new memory of the program grow ahead, where the program goes by the word. */
export function stepsAhead (memory: WebAssembly.Memory, { sizePage, goesBySize }: Pick<ModuleInfo, 'sizePage' | 'goesBySize'>): void {
  if (sizePage !== undefined && goesBySize === true) Atomics.store(wordOf(memory, sizePage, AHEAD_WORD), 0, 1)
}

const isAhead = (memory: WebAssembly.Memory, page: number): boolean => Atomics.load(wordOf(memory, page, AHEAD_WORD), 0) !== 0

/**
 * From here on each growth of this memory is the engine's: code is about to run in it that may hold an engine's own `memory.grow`.
 * What is ahead is given up. The word is moved last, and is another then, so that a thread which began to grow before finds so.
 */
export function stepsNoMore (memory: WebAssembly.Memory, page: number | undefined): void {
  if (page === undefined || !isAhead(memory, page)) return
  Atomics.store(wordOf(memory, page, AHEAD_WORD), 0, 0)
  // Where it has all it may have, no later growth can be.
  try { memory.grow(1) } catch {}
  tell(memory, page, memory.grow(0))
}

/** Has the word say `pages`, unless it says more: another thread may have grown the memory further meanwhile, and told so. */
function tell (memory: WebAssembly.Memory, page: number, pages: number): void {
  const word = wordOf(memory, page)
  for (let told = Atomics.load(word, 0); told < pages;) {
    const found = Atomics.compareExchange(word, 0, told, pages)
    if (found === told) return
    told = found
  }
}

/** The pages the program has: fewer than its memory where that is grown ahead. */
export function pagesHeld (memory: WebAssembly.Memory, page: number | undefined): number {
  // A thread sees another's growth when it next asks.
  const have = memory.grow(0)
  return page === undefined || !isAhead(memory, page) ? have : Math.min(have, Atomics.load(wordOf(memory, page), 0) >>> 0 || page + 1)
}

/** Says so in a copy of a program's memory, which has `pages`; nothing where its first ones are all. No thread grows the copy. */
export function sayPages (memory: WebAssembly.Memory, page: number | undefined, pages: number): void {
  if (page === undefined) return
  if (wordOf(memory, page)[0] !== 0) Atomics.store(wordOf(memory, page), 0, pages)
  Atomics.store(wordOf(memory, page, TURN_WORD), 0, 0)
}

/** The bytes a program has of its memory, without what that was grown ahead. */
export const bytesHeld = ({ rawMemory, program }: { readonly rawMemory: WebAssembly.Memory, readonly program: { readonly info: Pick<ModuleInfo, 'sizePage'> } }): number =>
  pagesHeld(rawMemory, program.info.sizePage) * PAGE

/** Has the engine's memory reach `want` pages, a step ahead of them where there is room, unless another thread is at it: that one is waited for, and false is answered. */
function reach (memory: WebAssembly.Memory, page: number, want: number): boolean {
  const turn = wordOf(memory, page, TURN_WORD)
  if (Atomics.compareExchange(turn, 0, 0, 1) !== 0) {
    if (Atomics.wait(turn, 0, 1, TURN_MS) === 'timed-out') Atomics.store(turn, 0, 0)
    return false
  }
  try {
    const have = memory.grow(0)
    // A step stays below what the host allows for now. What the host itself needs may pass that.
    const most = Math.max(want, Atomics.load(wordOf(memory, page, MOST_WORD), 0) || MOST_PAGES)
    if (want > have) try { memory.grow(stepTo(have, want, most) - have) } catch { memory.grow(want - have) }
  } finally {
    Atomics.store(turn, 0, 0)
    Atomics.notify(turn, 0)
  }
  return true
}

/** `memory.grow` for the host's own use: what it answers may be passed to another thread, which must know of it. */
export function growMemory (memory: WebAssembly.Memory, pages: number, page: number | undefined): number {
  if (page === undefined) return memory.grow(pages)
  for (;;) {
    // Before it is asked whether the memory grows ahead: see `stepsNoMore`.
    const told = Atomics.load(wordOf(memory, page), 0)
    if (!isAhead(memory, page)) {
      const before = memory.grow(pages)
      tell(memory, page, before + pages)
      return before
    }
    const before = told === 0 ? page + 1 : told
    const want = before + pages
    if (want > MOST_PAGES) throw new RangeError(`a memory of ${String(before)} pages cannot grow by ${String(pages)}`)
    if (want > memory.grow(0) && !reach(memory, page, want)) continue
    if (want > memory.grow(0)) throw new RangeError(`the memory could not be grown to ${String(want)} pages`)
    if (Atomics.compareExchange(wordOf(memory, page), 0, told, want) === told) return before
  }
}
