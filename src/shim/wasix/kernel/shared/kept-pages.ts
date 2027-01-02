// Memory of the host's own for what programs unmapped of files that a page's server still holds. All files have their parts in
// one WebAssembly.Memory: an engine reserves gigabytes of addresses for each, so a browser makes only some hundreds of them,
// and a program with windows has as many files.

import { collectNow } from '../../collect.js'

const PAGE = 65_536
/** The last page stays unused, as in every memory here: what ends there ends at address 0 for whoever counts in 32 bits. */
const MOST_PAGES = 65_535
const AHEAD_PAGES = 256

interface Run { at: number, pages: number }

/** Bytes from `address` on, until they are given back. What they held before is still there. */
export interface Kept { readonly memory: WebAssembly.Memory, readonly address: number, readonly length: number }

let memory: WebAssembly.Memory | undefined
/** Free runs below the top, by where they start; none touches another or the top. */
let free: Run[] = []
let top = 0

function make (): WebAssembly.Memory {
  const fresh = (): WebAssembly.Memory => new WebAssembly.Memory({ initial: 0, maximum: MOST_PAGES, shared: true })
  try {
    return fresh()
  } catch {
    // The memories of programs that ended hold their addresses until the engine collects them.
    collectNow()
    return fresh()
  }
}

/** Throws where the browser has no memory left. */
export function takeKept (bytes: number): Kept {
  const pages = Math.max(1, Math.ceil(bytes / PAGE))
  const run = free.find((one) => one.pages >= pages)
  const from = memory ??= make()
  let at = top
  if (run !== undefined) {
    at = run.at
    run.at += pages
    run.pages -= pages
    if (run.pages === 0) free = free.filter((one) => one !== run)
  } else {
    if (top + pages > MOST_PAGES) throw new RangeError('no room left in the memory of unmapped files')
    const have = from.grow(0)
    const need = top + pages - have
    if (need > 0) {
      // Ahead of what is asked, as a program's memory is (memory-size.ts).
      try { from.grow(Math.min(MOST_PAGES - have, Math.max(need, AHEAD_PAGES))) } catch { from.grow(need) }
    }
    top += pages
  }
  return { memory: from, address: at * PAGE, length: pages * PAGE }
}

/** Nobody reads them any more. */
export function giveKept ({ memory: from, address, length }: Kept): void {
  if (from !== memory) return
  const runs = [...free, { at: address / PAGE, pages: length / PAGE }].sort((a, b) => a.at - b.at)
  free = []
  for (const run of runs) {
    const last = free[free.length - 1]
    if (last !== undefined && last.at + last.pages === run.at) last.pages += run.pages
    else free.push(run)
  }
  const last = free[free.length - 1]
  if (last !== undefined && last.at + last.pages === top) {
    top = last.at
    free.pop()
  }
  // A memory never shrinks: with nothing left in it, it goes as a whole.
  if (top === 0) memory = undefined
}
