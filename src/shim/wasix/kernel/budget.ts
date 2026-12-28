// How many bytes the pipes and sockets of one family hold between them. Each has a bound of its own, but a program can
// have hundreds of them, so there is one more over all: past it a writer waits, and is woken when bytes are given back. Each
// keeps a small room of its own past it, so what one holds cannot stop the others.

import { Changes } from './changes.js'
import { LIMITS } from './limits.js'
import type { Kernel } from './types.js'

/** The room under which a release is worth telling the waiting writers about. */
const TIGHT = LIMITS.writePieceBytes

export class Budget extends Changes {
  #used = 0

  constructor (readonly most: number = LIMITS.familyBufferBytes) { super() }

  get used (): number { return this.#used }
  get room (): number { return Math.max(0, this.most - this.#used) }

  /** The room for a pipe or a socket that holds `held` bytes already. */
  roomFor (held: number): number { return Math.max(this.room, LIMITS.ownBufferBytes - held) }

  take (bytes: number): void {
    this.#used += bytes
  }

  give (bytes: number): void {
    if (bytes <= 0) return
    const tight = this.room < TIGHT
    this.#used -= bytes
    if (tight) this.changed()
  }
}

const budgets = new WeakMap<Kernel, Budget>()

export function budgetOf (kernel: Kernel): Budget {
  let budget = budgets.get(kernel)
  if (budget === undefined) {
    budget = new Budget()
    budgets.set(kernel, budget)
  }
  return budget
}
