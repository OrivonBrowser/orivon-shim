// A program's bytes compiled, once for each content: a build tool starts the same compiler hundreds of times.

import { PathError } from '../../../wasi/fds.js'
import { followMemoryGrowth } from '../../memory-bounds.js'
import { MalformedModule, type ModuleInfo, readModuleInfo } from '../../module-info.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { Recent } from './lru.js'
import { importOwnMemory } from './own-memory.js'

export interface Compiled {
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
}

/** NOEXEC, saying why no engine here runs these bytes: what the site is told. */
export function notAProgram (reason: string): PathError {
  const refused = new PathError(E.NOEXEC)
  refused.message = reason
  return refused
}

/** A program can write as many distinct modules as it likes, so only the last ones are kept. */
const MOST_KEPT = 32

export class Compiler {
  readonly #kept = new Recent<Promise<Compiled>>(MOST_KEPT, LIMITS.keptModuleBytes)
  /** A served program is the same bytes every time, so it is not hashed again: ten megabytes of it take milliseconds. */
  readonly #known = new WeakMap<Uint8Array, string>()
  readonly #wasm: typeof WebAssembly

  constructor (wasm: typeof WebAssembly) {
    this.#wasm = wasm
  }

  /** Fails with NOEXEC for a module no engine here reads: cut off, written wrong, or using what it lacks. */
  async compile (bytes: Uint8Array): Promise<Compiled> {
    let key = this.#known.get(bytes)
    if (key === undefined) {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
      key = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
      this.#known.set(bytes, key)
    }
    let compiled = this.#kept.get(key)
    if (compiled === undefined) {
      compiled = this.#compileNew(bytes)
      this.#kept.set(key, compiled, bytes.length)
      compiled.catch(() => { this.#kept.delete(key) })
    }
    return await compiled
  }

  async #compileNew (bytes: Uint8Array): Promise<Compiled> {
    try {
      const runnable = followMemoryGrowth(importOwnMemory(bytes))
      const info = readModuleInfo(runnable)
      return { info, module: await this.#wasm.compile(runnable as Uint8Array<ArrayBuffer>) }
    } catch (error) {
      if (error instanceof MalformedModule || error instanceof this.#wasm.CompileError) throw notAProgram(error.message)
      throw error
    }
  }
}
