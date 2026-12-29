// The word that says how large a program's memory is, for its threads to compare with the size each remembers
// (memory-bounds.ts says why). It has a page of its own behind the program's first ones, which a rewritten program asks
// for with them and does not see: until the memory grows, `memory.size` answers the size without it.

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

/** Has the program's own `memory.grow` fail past `pages`; false where the program was not rewritten for it. */
export function boundMemory (memory: WebAssembly.Memory, page: number | undefined, pages: number): boolean {
  if (page === undefined) return false
  Atomics.store(new Int32Array(memory.buffer, wordAt(page) + MOST_WORD, 1), 0, Math.min(Math.floor(pages), 65_536))
  return true
}

/** Tells the other threads that the memory has `pages` now. Another may have grown it further meanwhile, and told so. */
function tell (memory: WebAssembly.Memory, page: number, pages: number): void {
  const word = new Int32Array(memory.buffer, wordAt(page), 1)
  for (let told = Atomics.load(word, 0); told < pages;) {
    const found = Atomics.compareExchange(word, 0, told, pages)
    if (found === told) return
    told = found
  }
}

/** `memory.grow` for the host's own use: what it answers may be passed to another thread, which must know of it. */
export function growMemory (memory: WebAssembly.Memory, pages: number, page: number | undefined): number {
  const before = memory.grow(pages)
  if (page !== undefined) tell(memory, page, before + pages)
  return before
}
