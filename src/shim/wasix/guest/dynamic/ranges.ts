// Runs of places given back, lowest first: memory and table slots that a closed library had, for the next one.

export class Ranges {
  /** First and end of each, apart from each other. */
  #runs: Array<readonly [number, number]>

  constructor (from?: Ranges) { this.#runs = from === undefined ? [] : [...from.#runs] }

  give (first: number, count: number): void {
    if (count <= 0) return
    let [low, high] = [first, first + count]
    const apart: Array<readonly [number, number]> = []
    for (const [from, to] of this.#runs) {
      if (to < low || from > high) apart.push([from, to])
      else { low = Math.min(low, from); high = Math.max(high, to) }
    }
    apart.push([low, high])
    this.#runs = apart.sort(([a], [b]) => a - b)
  }

  /** `count` places from a multiple of `alignment` on, in the smallest run that has them; undefined where none does. */
  take (count: number, alignment = 1): number | undefined {
    if (count <= 0) return undefined
    let best: { readonly at: number, readonly first: number, readonly length: number } | undefined
    this.#runs.forEach(([from, to], at) => {
      const first = Math.ceil(from / alignment) * alignment
      if (first + count <= to && (best === undefined || to - from < best.length)) best = { at, first, length: to - from }
    })
    if (best === undefined) return undefined
    const [from, to] = this.#runs[best.at] as readonly [number, number]
    const { first } = best
    this.#runs.splice(best.at, 1, ...([[from, first], [first + count, to]] as const).filter(([low, high]) => low < high))
    return first
  }

  /** Takes one place that a run may have. */
  claim (place: number): void {
    this.#runs = this.#runs.flatMap(([from, to]) => place < from || place >= to
      ? [[from, to] as const]
      : ([[from, place], [place + 1, to]] as const).filter(([low, high]) => low < high))
  }

  /** At most `most` runs, each its first place and how many. */
  list (most: number): Array<[number, number]> {
    return this.#runs.slice(0, most).map(([from, to]) => [from, to - from])
  }
}
