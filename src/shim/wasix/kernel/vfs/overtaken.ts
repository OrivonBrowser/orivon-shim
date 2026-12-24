// Which looks a change overtook: an answer that was on its way while a change to what it describes was being made may
// be of either side of it, so it is not remembered (remember.ts).

interface Look { readonly key: string, overtaken: boolean }

/** Whether a change at `changed` can alter what a look at `key` answers: that path, what is inside it, its folder. */
function touches (changed: string, key: string): boolean {
  if (changed === key || key.startsWith(`${changed}/`)) return true
  const slash = changed.lastIndexOf('/')
  return key === (slash === -1 ? '.' : changed.slice(0, slash))
}

export class Overtaken {
  readonly #looks = new Set<Look>()
  readonly #changing = new Set<readonly string[]>()

  /** A look at `key` leaves; `done` says whether what it brings back is still true. */
  look (key: string): { done: () => boolean } {
    const look: Look = { key: key.toLowerCase(), overtaken: false }
    for (const keys of this.#changing) if (keys.some((each) => touches(each, look.key))) look.overtaken = true
    this.#looks.add(look)
    return { done: () => { this.#looks.delete(look); return !look.overtaken } }
  }

  /** A change to `keys` begins; the answer ends it. */
  change (keys: readonly string[]): () => void {
    const folded = keys.map((key) => key.toLowerCase())
    this.#changing.add(folded)
    this.happened(folded)
    return () => {
      this.#changing.delete(folded)
      this.happened(folded)
    }
  }

  /** Anything may have changed: no look on its way is remembered. */
  everything (): void {
    for (const look of this.#looks) look.overtaken = true
  }

  /** Something changed `keys`: the looks on their way may have missed it. */
  happened (keys: readonly string[]): void {
    for (const look of this.#looks) if (keys.some((each) => touches(each.toLowerCase(), look.key))) look.overtaken = true
  }
}
