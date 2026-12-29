// An open file's places in the blocks that the threads of each program with a descriptor of it read by themselves
// (../shared-reads.ts): taken with the program's first descriptor, told of each change, given back with the file.

import type { SharedReads, TakesPosted } from '../shared-reads.js'

export class Place {
  readonly #ids = new Map<SharedReads, number>()

  /** `look` and `room` as `SharedReads.tell` takes them, asked at each change. */
  constructor (private readonly state: () => { readonly look: number, readonly room: number }, private readonly taker?: TakesPosted) {}

  /** Its number there; undefined where there is no room. */
  in (reads: SharedReads): number | undefined {
    let id = this.#ids.get(reads)
    if (id === undefined) {
      id = reads.openPlace(this.taker)
      if (id === undefined) return undefined
      this.#ids.set(reads, id)
      this.tell()
    }
    return id
  }

  /** After whatever may have changed what a thread finds, and before anybody else hears of the change. */
  tell (): void {
    if (this.#ids.size === 0) return
    const { look, room } = this.state()
    for (const [reads, id] of this.#ids) {
      if (reads.over) this.#ids.delete(reads)
      else reads.tell(id, look, room)
    }
  }

  /** How many bytes threads took of what they were offered; with `back` they take no more. */
  taken (back: boolean): number {
    let all = 0
    for (const [reads, id] of this.#ids) all += reads.taken(id, back)
    return all
  }

  close (): void {
    for (const [reads, id] of this.#ids) reads.closePlace(id)
    this.#ids.clear()
  }
}
