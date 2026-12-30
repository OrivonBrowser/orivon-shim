// A program's bytes compiled, once for each content: a build tool starts the same compiler hundreds of times.

import { PathError } from '../../../wasi/fds.js'
import { MalformedModule } from '../../module-info.js'
import { E } from '../errno.js'
import { LIMITS } from '../limits.js'
import { withOwnBytes } from '../../shared-bytes.js'
import { isNative } from './format.js'
import { Recent } from './lru.js'
import { type Compiled, compileRunnable, digestOf, type Prepared } from './prepare.js'

export type { Compiled }

/** NOEXEC, saying why no engine here runs these bytes: what the site is told. */
export function notAProgram (reason: string): PathError {
  const refused = new PathError(E.NOEXEC)
  refused.message = reason
  return refused
}

/** A developer who serves their computer's own build is told so, not that a section runs past the end. */
function notWasm (bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) return undefined
  const what = isNative(bytes) ? 'this is a program for a computer\'s own processor, not a WebAssembly module' : 'these bytes are not a WebAssembly module'
  return `${what}: build the program from its source with orivon-cc`
}

/** A program can write as many distinct modules as it likes, so only the last ones are kept. */
const MOST_KEPT = 32

export class Compiler {
  readonly #kept = new Recent<Promise<Compiled>>(MOST_KEPT, LIMITS.keptModuleBytes)
  /** A served program is the same bytes every time, so it is not hashed again: ten megabytes of it take milliseconds. */
  readonly #known = new WeakMap<Uint8Array, string>()
  /** By digest, the bytes that a program of the family holds, for as long as one does. */
  readonly #bytes = new Map<string, WeakRef<Uint8Array>>()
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

  /** The digest of bytes that were compiled here. */
  keyOf (bytes: Uint8Array): string | undefined { return this.#known.get(bytes) }

  /** The bytes a program of the family holds that are these: a compiler that starts itself again holds one copy. `bytes` have been compiled here. */
  held (bytes: Uint8Array): Uint8Array {
    const key = this.#known.get(bytes)
    if (key === undefined) return bytes
    const held = this.#bytes.get(key)?.deref()
    if (held !== undefined) return held
    for (const [other, ref] of this.#bytes) if (ref.deref() === undefined) this.#bytes.delete(other)
    this.#bytes.set(key, new WeakRef(bytes))
    return bytes
  }

  /** Takes what was prepared for `bytes`, so that asking for them compiles nothing. */
  adopt (bytes: Uint8Array, { key, module, info, casts, checksLoops }: Prepared): void {
    // What was prepared elsewhere was rewritten for casts and the timers it arms: a family asking otherwise compiles its own.
    if (casts !== this.#casts || this.#checks || (this.#preempt !== undefined && this.#preempt !== checksLoops)) return
    this.#known.set(bytes, key)
    this.#kept.set(key, Promise.resolve({ module, info, checksLoops }), bytes.length)
  }

  async #compileNew (bytes: Uint8Array, shares: boolean): Promise<Compiled> {
    const other = notWasm(bytes)
    if (other !== undefined) throw notAProgram(other)
    try {
      return await withOwnBytes(bytes, async (own) => await compileRunnable(own, this.#wasm, shares, this.#casts, this.#checks, this.#preempt))
    } catch (error) {
      if (error instanceof MalformedModule || error instanceof this.#wasm.CompileError) throw notAProgram(error.message)
      throw error
    }
  }
}
