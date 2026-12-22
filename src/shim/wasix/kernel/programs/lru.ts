// A map that keeps the entries used last: a program chooses the names that are remembered, so how many there are is bounded.

export class Recent<V> {
  readonly #entries = new Map<string, V>()
  readonly #most: number
  readonly #mostWeight: number
  readonly #weights = new Map<string, number>()
  #weight = 0

  constructor (most: number, mostWeight: number = Infinity) {
    this.#most = most
    this.#mostWeight = mostWeight
  }

  get (key: string): V | undefined {
    const value = this.#entries.get(key)
    if (value !== undefined) {
      this.#entries.delete(key)
      this.#entries.set(key, value)
    }
    return value
  }

  /** `weight` counts against the most weight kept; the newest entry stays whatever it weighs. */
  set (key: string, value: V, weight: number = 0): void {
    this.delete(key)
    this.#entries.set(key, value)
    this.#weights.set(key, weight)
    this.#weight += weight
    while (this.#entries.size > this.#most || (this.#weight > this.#mostWeight && this.#entries.size > 1)) {
      this.delete(this.#entries.keys().next().value as string)
    }
  }

  delete (key: string): void {
    this.#entries.delete(key)
    this.#weight -= this.#weights.get(key) ?? 0
    this.#weights.delete(key)
  }
}
