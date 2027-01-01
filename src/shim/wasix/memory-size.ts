// The word that says how large a program's memory is, for its threads to compare with the size each remembers
// (memory-bounds.ts says why). It has a page of its own behind the program's first ones, which a rewritten program asks
// for with them and does not see: until the memory grows, `memory.size` answers the size without it.
//
// That size is the program's own. The engine's memory is grown ahead of it, in steps: on Windows and macOS an engine gives
// the whole memory its rights again each time it grows, so that a program which asks for 64 KiB at a time would pay for its
// size squared. What lies between the two is zeros, and nobody's until the word is moved over it.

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

/** The custom section of a rewritten program that names the page. */
export const SIZE_SECTION = 'orivon.size'

/** The address of the word in the page `page`. */
export const wordAt = (page: number): number => page * PAGE

/** Beside it, the pages the memory may have for now, 0 where nobody has said (`memory.grow` past it fails as at the memory's own most). */
export const MOST_WORD = 4

/** The most pages a memory can have. */
export const MOST_PAGES = 65_536
/** A step is an eighth of what the memory has, 1 MiB at the least and 32 MiB at the most. */
export const SHARE_SHIFT = 3
export const LEAST_STEP = 16
export const MOST_STEP = 512

/** The size to grow a memory of `have` pages to where it needs `want` and may have `most`. */
export const stepTo = (have: number, want: number, most: number): number =>
  Math.min(most, Math.max(want, have + Math.min(MOST_STEP, have >> SHARE_SHIFT | LEAST_STEP)))

/** Grows a memory of `have` pages that needs `want`: a step ahead where there is room for that, else to what is needed. It throws where that is refused too. */
export function growTo (memory: WebAssembly.Memory, have: number, want: number, most = MOST_PAGES): void {
  try { memory.grow(stepTo(have, want, most) - have) } catch { memory.grow(want - have) }
}

/** Has the program's own `memory.grow` fail past `pages`; false where the program was not rewritten for it. */
export function boundMemory (memory: WebAssembly.Memory, page: number | undefined, pages: number): boolean {
  if (page === undefined) return false
  Atomics.store(new Int32Array(memory.buffer, wordAt(page) + MOST_WORD, 1), 0, Math.min(Math.floor(pages), MOST_PAGES))
  return true
}

const wordOf = (memory: WebAssembly.Memory, page: number): Int32Array => new Int32Array(memory.buffer, wordAt(page), 1)

/** The pages the program has: fewer than its memory where that was grown ahead. All of them where it was not rewritten to say so. */
export function pagesHeld (memory: WebAssembly.Memory, page: number | undefined): number {
  // A thread sees another's growth when it next asks.
  const have = memory.grow(0)
  return page === undefined ? have : Math.min(have, Atomics.load(wordOf(memory, page), 0) >>> 0 || page + 1)
}

/** Says so in a copy of a program's memory, which has `pages`; nothing where its first ones are all. */
export function sayPages (memory: WebAssembly.Memory, page: number | undefined, pages: number): void {
  if (page !== undefined && wordOf(memory, page)[0] !== 0) Atomics.store(wordOf(memory, page), 0, pages)
}

/** The bytes a program has of its memory, without what that was grown ahead. */
export const bytesHeld = ({ rawMemory, program }: { readonly rawMemory: WebAssembly.Memory, readonly program: { readonly info: Pick<ModuleInfo, 'sizePage'> } }): number =>
  pagesHeld(rawMemory, program.info.sizePage) * PAGE

/** `memory.grow` for the host's own use: what it answers may be passed to another thread, which must know of it. */
export function growMemory (memory: WebAssembly.Memory, pages: number, page: number | undefined): number {
  if (page === undefined) return memory.grow(pages)
  for (;;) {
    const told = Atomics.load(wordOf(memory, page), 0)
    const before = told === 0 ? page + 1 : told
    const want = before + pages
    const have = memory.grow(0)
    if (want > have) {
      try { growTo(memory, have, want) } catch (error) {
        // Refused, unless another thread grew it meanwhile.
        if (memory.grow(0) === have) throw error
        continue
      }
    }
    if (Atomics.compareExchange(wordOf(memory, page), 0, told, want) === told) return before
  }
}
