// Who has a stack where: what finds the ones that share a byte with a new stack without asking every other. Addresses are
// taken a block at a time, and a stack is noted in each block it touches.

export interface Stack { readonly low: number, readonly high: number }

/** Two of the stacks a new thread gets by default. A larger stack is in several blocks, and many small ones are in one. */
const BLOCK = 1 << 18

function * under ({ low, high }: Stack): Iterable<number> {
  for (let block = Math.floor(low / BLOCK); block * BLOCK < high; block++) yield block
}

export class StackPlaces<T extends object> {
  readonly #blocks = new Map<number, Set<T>>()
  readonly #stacks = new Map<T, Stack>()

  /** `owner` has `stack` from now on, and no other. */
  set (owner: T, stack: Stack): void {
    this.delete(owner)
    this.#stacks.set(owner, stack)
    for (const block of under(stack)) {
      let there = this.#blocks.get(block)
      if (there === undefined) this.#blocks.set(block, there = new Set())
      there.add(owner)
    }
  }

  delete (owner: T): void {
    const stack = this.#stacks.get(owner)
    if (stack === undefined) return
    this.#stacks.delete(owner)
    for (const block of under(stack)) {
      const there = this.#blocks.get(block)
      there?.delete(owner)
      if (there?.size === 0) this.#blocks.delete(block)
    }
  }

  /** Each owner of a stack that shares a byte with `stack`, once. */
  on (stack: Stack): Set<T> {
    const found = new Set<T>()
    for (const block of under(stack)) {
      for (const owner of this.#blocks.get(block) ?? []) {
        const { low, high } = this.#stacks.get(owner) as Stack
        if (low < stack.high && stack.low < high) found.add(owner)
      }
    }
    return found
  }
}
