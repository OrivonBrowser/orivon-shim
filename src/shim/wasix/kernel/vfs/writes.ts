// The writes under way on one file of the site, and holding new ones off while one step must see the file still.

export class Writes {
  #under = 0
  #held: Promise<void> | undefined
  #idle: Array<() => void> = []

  get busy (): boolean { return this.#under > 0 }
  /** What a write waits for before it begins; undefined, as ever but during such a step, where it need not. */
  get held (): Promise<void> | undefined { return this.#held }

  begin (): void { this.#under++ }

  end (): void {
    if (--this.#under > 0) return
    for (const run of this.#idle.splice(0)) run()
  }

  /** Waits until no write is under way. */
  async drained (): Promise<void> {
    while (this.#under > 0) await new Promise<void>((resolve) => { this.#idle.push(resolve) })
  }

  /** Holds new writes off until the function answered is called. */
  async hold (): Promise<() => void> {
    while (this.#held !== undefined) await this.#held
    let free!: () => void
    this.#held = new Promise<void>((resolve) => { free = resolve })
    return () => {
      this.#held = undefined
      free()
    }
  }
}
