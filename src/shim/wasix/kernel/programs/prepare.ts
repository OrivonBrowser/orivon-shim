// A program's bytes made ready to run: its memory imported (own-memory.ts), its growth followed (memory-bounds.ts),
// compiled. Whoever starts several kernels of one program prepares it once and hands each the result, so no kernel
// rewrites and compiles the same bytes again and the engine's optimised code outlives them.

import { followMemoryGrowth } from '../../memory-bounds.js'
import { type ModuleInfo, readModuleInfo } from '../../module-info.js'
import { importOwnMemory } from './own-memory.js'

export interface Compiled {
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
}

/** A `Compiled` with what a kernel remembers it by. */
export interface Prepared extends Compiled {
  readonly key: string
}

export async function digestOf (bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function compileRunnable (bytes: Uint8Array, wasm: typeof WebAssembly): Promise<Compiled> {
  const runnable = followMemoryGrowth(importOwnMemory(bytes))
  const info = readModuleInfo(runnable)
  return { info, module: await wasm.compile(runnable as Uint8Array<ArrayBuffer>) }
}

export async function prepareProgram (bytes: Uint8Array, wasm: typeof WebAssembly = WebAssembly): Promise<Prepared> {
  const [key, compiled] = await Promise.all([digestOf(bytes), compileRunnable(bytes, wasm)])
  return { key, ...compiled }
}
