// A WASIX program's standard input read from the pipe its parent fills (stdin-pipe.ts). Nothing is taken ahead of the
// program, so what it never reads stays in the pipe for whoever else inherits it, and its parent's `write` answers false
// while the program is behind.

import { told } from '../fs/outside.js'
import { Changes } from '../wasix/kernel/changes.js'
import type { InputSource } from '../wasix/kernel/types.js'
import type { PipeReader } from './stdin-pipe.js'

export class PipeInput extends Changes implements InputSource {
  readonly #pipe: PipeReader
  #watching = false

  constructor (pipe: PipeReader) {
    super()
    this.#pipe = pipe
  }

  get available (): number { return this.#pipe.held }
  get ended (): boolean { return this.#pipe.ended }

  take (max: number): Uint8Array {
    const data = this.#pipe.readNow(max) ?? new Uint8Array(0)
    if (data.length > 0) told()
    return data
  }

  override onChange (listener: () => void): () => void {
    const stop = super.onChange(listener)
    if (!this.#watching) {
      this.#watching = true
      void this.#watch()
    }
    return stop
  }

  /** Says every write and the end, the ones made before anything listened included. */
  async #watch (): Promise<void> {
    for (let seen = 0; ;) {
      await this.#pipe.changed(seen)
      seen = this.#pipe.sequence
      const ended = this.#pipe.ended
      told()
      this.changed()
      if (ended) return
    }
  }
}
