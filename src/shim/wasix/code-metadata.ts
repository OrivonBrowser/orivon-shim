// The custom sections named `metadata.code.*` (branch hints first among them) say something of an instruction by its place:
// the function's number and the bytes from the start of its body. A rewriter that moves instructions moves these with them,
// or leaves the sections out: a hint at the wrong place is no error, and may be taken for one of another branch.

import { Reader } from './module-info.js'
import { SECTION, type Section, Writer } from './wasm-code.js'

const PREFIX = 'metadata.code.'

/** Whether a section names instructions by their place. */
export function namesPlaces (bytes: Uint8Array, section: Section): boolean {
  if (section.id !== SECTION.CUSTOM) return false
  const reader = new Reader(bytes, section.body, section.end)
  const from = reader.skipName()
  return reader.at - from >= PREFIX.length && String.fromCharCode(...bytes.subarray(from, from + PREFIX.length)) === PREFIX
}

/** For a rewriter that says nothing of what it moved: the sections without those that name places. */
export function withoutPlaces (bytes: Uint8Array, all: readonly Section[]): Section[] {
  return all.filter((section) => !namesPlaces(bytes, section))
}

/** What a rewriter moved in each function, by the function's number, imported ones first. */
export class Moved {
  /** For each function `[from, by, from, by, ...]`: what was at `from` or after it, up to the next, is `by` bytes further on. */
  readonly #functions = new Map<number, number[]>()

  /** What was `from` bytes or more into function `number` now begins `by` further on. Called with `from` growing. */
  note (number: number, from: number, by: number): void {
    const steps = this.#functions.get(number)
    if (steps === undefined) this.#functions.set(number, [from, by])
    else steps.push(from, by)
  }

  #place (number: number, place: number): number {
    const steps = this.#functions.get(number)
    if (steps === undefined) return place
    let by = 0
    for (let index = 0; index < steps.length && (steps[index] as number) <= place; index += 2) by = steps[index + 1] as number
    return place + by
  }

  /** The bytes of a section of a module rewritten so: as they were, but for one that names places. Nothing for one that cannot be read. */
  section (bytes: Uint8Array, section: Section): Uint8Array {
    const whole = bytes.subarray(section.start, section.end)
    if (this.#functions.size === 0 || !namesPlaces(bytes, section)) return whole
    try {
      const reader = new Reader(bytes, section.body, section.end)
      reader.skipName()
      const out = new Writer(2 * (section.end - section.start))
      out.byte(SECTION.CUSTOM)
      const from = out.size()
      const functions = reader.unsigned()
      out.copy(bytes, section.body, reader.at)
      for (let left = functions; left > 0; left--) {
        const at = reader.at
        const number = reader.unsigned()
        const places = reader.unsigned()
        out.copy(bytes, at, reader.at)
        for (let each = places; each > 0; each--) {
          out.number(this.#place(number, reader.unsigned()))
          const said = reader.at
          reader.skipName()
          out.copy(bytes, said, reader.at)
        }
      }
      out.sized(from)
      return out.written()
    } catch {
      return new Uint8Array(0)
    }
  }
}
