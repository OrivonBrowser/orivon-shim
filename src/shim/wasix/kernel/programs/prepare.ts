// A program's bytes made ready to run: its memory imported (own-memory.ts), its growth followed (memory-bounds.ts),
// compiled. Whoever starts several kernels of one program prepares it once and hands each the result, so no kernel
// rewrites and compiles the same bytes again and the engine's optimised code outlives them. A program published with that
// rewriting done and marked (runnable.ts) is compiled as it is.

import { movesAtFirstThread, sharesMemory } from '../../arena/marked.js'
import { addNullChecks } from '../../arena/null-checks.js'
import { addArena } from '../../arena/rewrite.js'
import { allowCallCasts, engineHasCasts } from '../../call-casts.js'
import { placedFunctions } from '../../casts-table.js'
import { catchesAll } from '../../catch-all.js'
import { exportByTable } from '../../export-table.js'
import { followOwnGrowth, growAhead } from '../../memory-bounds.js'
import { type ModuleInfo, readModuleInfo } from '../../module-info.js'
import { addPreemptionChecks } from '../../preempt-checks.js'
import { armsTimers } from '../../preempt-marked.js'
import { withOwnBytes } from '../../shared-bytes.js'
import { importOwnMemory } from './own-memory.js'
import { isRunnable, marked } from './runnable.js'

export interface Compiled {
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
  /** Whether its loops look for signals (preempt-checks.ts). */
  readonly checksLoops: boolean
}

/** A `Compiled` with what a kernel remembers it by, and whether it was asked to allow casts. */
export interface Prepared extends Compiled {
  readonly key: string
  readonly casts: boolean
}

export async function digestOf (bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function rewritten (bytes: Uint8Array, shares: boolean, checks: boolean): Uint8Array {
  let own = importOwnMemory(growAhead(bytes))
  if (checks) own = addNullChecks(own)
  return followOwnGrowth(shares || sharesMemory(own, readModuleInfo(own)) ? addArena(own) : own)
}

/**
 * The bytes to publish in place of `bytes`: rewritten once here, calls of another type allowed too, and compiled as they are
 * by every start. A program that would take the arena at its first thread has it in these bytes. Bytes that are that
 * already stay as they are, but for the two functions an older host gave them to grow their memory by (memory-bounds.ts). An engine without WebAssembly GC compiles none that has such calls.
 */
export function runnable (bytes: Uint8Array): Uint8Array {
  return isRunnable(bytes) ? growAhead(bytes) : marked(allowCallCasts(rewritten(bytes, movesAtFirstThread(readModuleInfo(bytes)), false)))
}

/**
 * `shares` gives the program the arena, as its own export `__orivon_shared` does; `casts` lets its calls allow another
 * type; `checks` makes a read or write near address 0 the signal it is on Linux; `preempt` makes loops look for
 * signals, where unsaid for a program that arms timers.
 */
export async function compileRunnable (bytes: Uint8Array, wasm: typeof WebAssembly, shares = false, casts = false, checks = false, preempt?: boolean): Promise<Compiled> {
  const asMarked = !shares && !checks && isRunnable(bytes)
  const plain = asMarked ? growAhead(bytes) : rewritten(bytes, shares, checks)
  // What it adds reaches no memory, so it comes after what rewrites memory accesses, marked bytes' among them.
  let ready = casts && engineHasCasts(wasm) ? allowCallCasts(plain) : plain
  // Last: what it adds reads the thread's own word, which no other rewriter is to check or redirect.
  const checksLoops = preempt ?? armsTimers(ready, readModuleInfo(ready))
  if (checksLoops) ready = addPreemptionChecks(ready)
  const compiled = async (made: Uint8Array, checksLoops: boolean): Promise<Compiled> => {
    const read = readModuleInfo(made)
    const info = { ...read, table: placedFunctions(made, read), catchesAll: catchesAll(made, read) }
    return { checksLoops, info: casts ? info : { ...info, castsRefused: true }, module: await wasm.compile(exportByTable(made, read) as Uint8Array<ArrayBuffer>) }
  }
  try {
    return await compiled(ready, checksLoops)
  } catch (error) {
    if (ready === plain || !(error instanceof wasm.CompileError)) throw error
    const without = await compiled(plain, false)
    console.warn(`orivon WASIX host: the program did not compile with calls of another type allowed and loops checked, so it runs without both: ${error.message}`)
    return without
  }
}

/** `preempt` is what the start's environment says (preempt-checks.ts asksForPreemption): a kernel that is asked otherwise compiles the program anew. */
export async function prepareProgram (bytes: Uint8Array, wasm: typeof WebAssembly = WebAssembly, preempt?: boolean): Promise<Prepared> {
  // As a spawn asks for it unless its environment says otherwise (call-casts.ts asksForCasts).
  const [key, compiled] = await withOwnBytes(bytes, async (own) => await Promise.all([digestOf(own), compileRunnable(own, wasm, false, true, false, preempt)]))
  return { key, casts: true, ...compiled }
}
