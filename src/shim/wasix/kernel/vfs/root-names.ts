// What is at the root of the site's files, for a family of programs: the marks (wasi/root-marks.ts) and the names this
// file system has met since it started. A broker that lists the root is asked first and is then the whole answer.

import { delay } from '../../../wasi/time.js'
import type { WasiFs } from '../../../wasi/context.js'
import type { Effect, Op } from '../../../wasi/effects.js'
import { markRoot, rootListing, rootName, unmarkRoot } from '../../../wasi/root-marks.js'
import { ask } from './host.js'

/** Runs one of the preview1 host's effect generators over this file system's own queued calls. */
async function drive<T> (fs: WasiFs, op: Op<T>): Promise<T> {
  let step = op.next()
  while (step.done !== true) {
    try {
      step = op.next(await perform(fs, step.value))
    } catch (error) {
      step = op.throw(error)
    }
  }
  return step.value
}

async function perform (fs: WasiFs, effect: Effect): Promise<unknown> {
  if (effect.kind === 'sleep') return await delay(effect.ms)
  if (effect.kind !== 'fs' && effect.kind !== 'handle') throw new Error(`unexpected effect ${effect.kind}`)
  const target = (effect.kind === 'fs' ? fs : effect.handle) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
  return await ask(async () => await (target[effect.method] as (...args: unknown[]) => Promise<unknown>).apply(target, [...effect.args]))
}

export class RootNames {
  readonly #fs: WasiFs
  readonly #met = new Set<string>()
  #listable: boolean | undefined

  constructor (fs: WasiFs) {
    this.#fs = fs
  }

  /** A top-level name that was seen to exist. */
  meet (key: string): void {
    const name = rootName(key)
    if (name !== undefined) this.#met.add(name)
  }

  async made (key: string): Promise<void> {
    const name = rootName(key)
    if (name === undefined) return
    this.#met.add(name)
    if (this.#listable !== true) await drive(this.#fs, markRoot(name))
  }

  async gone (key: string): Promise<void> {
    const name = rootName(key)
    if (name === undefined) return
    this.#met.delete(name)
    if (this.#listable !== true) await drive(this.#fs, unmarkRoot(name))
  }

  /** The names to list; one of them may be gone by now, so the caller looks at each. */
  async list (): Promise<string[]> {
    const { listed, names } = await drive(this.#fs, rootListing(this.#listable !== false))
    this.#listable = listed
    return listed ? [...names] : [...new Set([...names, ...this.#met])].sort()
  }
}
