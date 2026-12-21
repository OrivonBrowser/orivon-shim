// A queue that takes from the front in constant time. An array's `shift` moves every entry that is left, so a backlog
// of 200k messages took a quadratic time to deliver (the engine's cost for it grows with the length: 2.9 s for 200k in
// Node 24, longer in Chromium). A leaf module: `node-port.ts` keeps what has reached a port in one.

export class Fifo<T> {
  #items: T[] = []
  #head = 0

  get length (): number { return this.#items.length - this.#head }

  push (value: T): void { this.#items.push(value) }

  /** The oldest entry, taken out, or `undefined` for an empty queue. */
  shift (): T | undefined {
    if (this.#head === this.#items.length) return undefined
    const value = this.#items[this.#head]
    this.#items[this.#head++] = undefined as T
    // Once the front is a hole for more than half the array, the array is cut: each entry is moved once, so a take stays constant on average.
    if (this.#head >= 1024 && this.#head * 2 >= this.#items.length) { this.#items = this.#items.slice(this.#head); this.#head = 0 }
    return value
  }

  /** Everything waiting, oldest first, leaving the queue empty. */
  drain (): T[] {
    const all = this.#items.slice(this.#head)
    this.#items = []
    this.#head = 0
    return all
  }
}
