// The one way a kernel object says that its state changed: what `Waitable` asks for, and what a waiting call listens to.

import type { Waitable } from './types.js'

export class Changes implements Waitable {
  readonly #listeners = new Set<() => void>()

  onChange (listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  get hasListeners (): boolean { return this.#listeners.size > 0 }

  /** Calls every listener there is now; one added while doing so hears the next change. */
  changed (): void {
    for (const listener of [...this.#listeners]) listener()
  }
}
