// A program's bytes compiled, once for each content: a build tool starts the same compiler hundreds of times.

import { PathError } from '../../../wasi/fds.js'
import { MalformedModule } from '../../module-info.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { withOwnBytes } from '../../shared-bytes.js'
import { Recent } from './lru.js'
import { type Compiled, compileRunnable, digestOf, type Prepared } from './prepare.js'

export type { Compiled }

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

  readonly #casts: boolean

  readonly #checks: boolean

  readonly #preempt: boolean | undefined

  constructor (wasm: typeof WebAssembly, casts = false, checks = false, preempt?: boolean) {
    this.#wasm = wasm
    this.#casts = casts
    this.#checks = checks
    this.#preempt = preempt
  }

  /** Fails with NOEXEC for a module no engine here reads: cut off, written wrong, or using what it lacks. */
  async compile (bytes: Uint8Array, shares = false): Promise<Compiled> {
    let key = this.#known.get(bytes)
    if (key === undefined) {
      key = await withOwnBytes(bytes, digestOf)
      this.#known.set(bytes, key)
    }
    const kept = shares ? `${key} shares` : key
    let compiled = this.#kept.get(kept)
    if (compiled === undefined) {
      compiled = this.#compileNew(bytes, shares)
      this.#kept.set(kept, compiled, bytes.length)
      compiled.catch(() => { this.#kept.delete(kept) })
    }
    return await compiled
  }

  /** Takes what was prepared for `bytes`, so that asking for them compiles nothing. */
  adopt (bytes: Uint8Array, { key, module, info, casts, checksLoops }: Prepared): void {
    // What was prepared elsewhere was rewritten for casts and the timers it arms: a family asking otherwise compiles its own.
    if (casts !== this.#casts || this.#checks || (this.#preempt !== undefined && this.#preempt !== checksLoops)) return
    this.#known.set(bytes, key)
    this.#kept.set(key, Promise.resolve({ module, info, checksLoops }), bytes.length)
  }

  async #compileNew (bytes: Uint8Array, shares: boolean): Promise<Compiled> {
    try {
      return await withOwnBytes(bytes, async (own) => await compileRunnable(own, this.#wasm, shares, this.#casts, this.#checks, this.#preempt))
    } catch (error) {
      if (error instanceof MalformedModule || error instanceof this.#wasm.CompileError) throw notAProgram(error.message)
      throw error
    }
  }
}
