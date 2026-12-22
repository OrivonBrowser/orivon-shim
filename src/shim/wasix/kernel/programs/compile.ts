// A program's bytes compiled, once for each content: a build tool starts the same compiler hundreds of times.

import { PathError } from '../../../wasi/fds.js'
import { MalformedModule, type ModuleInfo, readModuleInfo } from '../../module-info.js'
import { Err } from './errno.js'
import { Recent } from './lru.js'

export interface Compiled {
  readonly module: WebAssembly.Module
  readonly info: ModuleInfo
}

/** A program can write as many distinct modules as it likes, so only the last ones are kept. */
const MOST_KEPT = 32

export class Compiler {
  readonly #kept = new Recent<Promise<Compiled>>(MOST_KEPT)
  readonly #wasm: typeof WebAssembly

  constructor (wasm: typeof WebAssembly) {
    this.#wasm = wasm
  }

  /** Fails with NOEXEC for a module no engine here reads: cut off, or written wrong. */
  async compile (bytes: Uint8Array): Promise<Compiled> {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))
    const key = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
    let compiled = this.#kept.get(key)
    if (compiled === undefined) {
      compiled = this.#compileNew(bytes)
      this.#kept.set(key, compiled)
      compiled.catch(() => { this.#kept.delete(key) })
    }
    return await compiled
  }

  async #compileNew (bytes: Uint8Array): Promise<Compiled> {
    try {
      const info = readModuleInfo(bytes)
      return { info, module: await this.#wasm.compile(bytes as Uint8Array<ArrayBuffer>) }
    } catch (error) {
      if (error instanceof MalformedModule || error instanceof this.#wasm.CompileError) throw new PathError(Err.NOEXEC)
      throw error
    }
  }
}
