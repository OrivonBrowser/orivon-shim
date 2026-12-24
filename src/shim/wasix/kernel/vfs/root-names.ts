// What is at the root of the site's files, for a family of programs: the names the shim keeps marks of
// (wasi/root-marks.ts). A broker that lists the root is asked first and is then the whole answer. What the programs make
// and remove, at any depth, is told to the site's watchers here too.

import { byFamily } from '../../../fs/notices.js'
import { delay } from '../../../wasi/time.js'
import type { WasiFs } from '../../../wasi/context.js'
import type { Effect, FsMethod, Op } from '../../../wasi/effects.js'
import { changed, met, rootListing } from '../../../wasi/root-marks.js'
import { ask } from './host.js'
import { isPickedPath } from '../picked/place.js'

/** Runs one of the preview1 host's effect generators over this file system's own queued calls. */
async function drive<T> (fs: WasiFs, op: Op<T>): Promise<T> {
  let step = byFamily(() => op.next())
  while (step.done !== true) {
    try {
      const answer = await perform(fs, step.value)
      step = byFamily(() => op.next(answer))
    } catch (error) {
      step = byFamily(() => op.throw(error))
    }
  }
  return step.value
}

async function perform (fs: WasiFs, effect: Effect): Promise<unknown> {
  if (effect.kind === 'sleep') return await delay(effect.ms)
  if (effect.kind === 'shim') return await effect.run()
  if (effect.kind !== 'fs' && effect.kind !== 'handle') throw new Error(`unexpected effect ${effect.kind}`)
  const files: Readonly<Record<FsMethod, unknown>> = fs
  const [target, method] = effect.kind === 'fs' ? [fs, files[effect.method]] : [effect.handle, (effect.handle as Readonly<Record<string, unknown>>)[effect.method]]
  return await ask(async () => await (method as (...args: unknown[]) => Promise<unknown>).apply(target, [...effect.args]))
}

export class RootNames {
  readonly #fs: WasiFs
  #listable: boolean | undefined

  constructor (fs: WasiFs) {
    this.#fs = fs
  }

  /** A top-level name that was seen to exist. */
  meet (key: string): void {
    if (!isPickedPath(key)) met(key)
  }

  async made (key: string): Promise<void> {
    if (isPickedPath(key)) return
    await drive(this.#fs, changed(key))
  }

  async gone (key: string): Promise<void> {
    if (isPickedPath(key)) return
    await drive(this.#fs, changed(key, true))
  }

  /** The names to list; one of them may be gone by now, so the caller looks at each. */
  async list (): Promise<string[]> {
    const { listed, names } = await drive(this.#fs, rootListing(this.#listable !== false))
    this.#listable = listed
    return [...names]
  }
}
