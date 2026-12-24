// The System V objects of one kind that a family holds: found by key or by identifier, numbered as Linux numbers them
// (a slot, and a count that rises each time the slot is used again, so an old identifier finds nothing).

import { Changes } from '../changes.js'
import { E, refuse } from '../errno.js'
import type { Process } from '../types.js'
import { may, ownedBy, type Owned } from './permissions.js'

const IPC_CREAT = 0o1000
const IPC_EXCL = 0o2000
/** Linux's `IPCMNI`: what one identifier's slot counts to. */
const SLOTS = 32768

export const now = (): number => Math.floor(Date.now() / 1000)

export abstract class IpcObject extends Changes {
  readonly perm: Owned
  id = 0
  key = 0
  /** Set by `IPC_RMID`: whoever waits on it answers EIDRM. */
  removed = false
  ctime = now()

  constructor (process: Process, mode: number) {
    super()
    this.perm = ownedBy(process, mode)
  }

  get slot (): number { return this.id % SLOTS }
}

export class IpcTable<T extends IpcObject> {
  readonly #slots: Array<T | undefined> = []
  readonly #uses: number[] = []

  constructor (readonly most: number) {}

  all (): T[] {
    return this.#slots.filter((object): object is T => object !== undefined)
  }

  /** The highest slot in use, which `IPC_INFO` answers. */
  highest (): number {
    for (let slot = this.#slots.length - 1; slot > 0; slot--) if (this.#slots[slot] !== undefined) return slot
    return 0
  }

  find (id: number): T {
    const found = id < 0 ? undefined : this.#slots[id % SLOTS]
    if (found === undefined || found.id !== id) refuse(E.INVAL)
    return found as T
  }

  /** The object in a slot, for `SEM_STAT` and `MSG_STAT`. */
  at (slot: number): T {
    const found = this.#slots[slot]
    if (found === undefined) refuse(E.INVAL)
    return found as T
  }

  /** `semget` and `msgget`: `existing` refuses what the object found cannot answer, `create` makes a new one. */
  get (process: Process, key: number, flags: number, existing: (found: T) => void, create: (mode: number) => T): number {
    const found = key === 0 ? undefined : this.all().find((object) => object.key === key)
    if (found !== undefined) {
      if ((flags & IPC_CREAT) !== 0 && (flags & IPC_EXCL) !== 0) refuse(E.EXIST)
      existing(found)
      // The mode asked for, whichever of the three places it was written in.
      const asked = ((flags >> 6) | (flags >> 3) | flags) & 0o7
      if (!may(process, found.perm, asked)) refuse(E.ACCES)
      return found.id
    }
    if (key !== 0 && (flags & IPC_CREAT) === 0) refuse(E.NOENT)
    let slot = 0
    while (this.#slots[slot] !== undefined) slot++
    if (slot >= this.most) refuse(E.NOSPC)
    const object = create(flags & 0o777)
    const use = this.#uses[slot] ?? 0
    this.#uses[slot] = (use + 1) % 65536
    object.id = use * SLOTS + slot
    object.key = key
    this.#slots[slot] = object
    return object.id
  }

  remove (object: T): void {
    this.#slots[object.slot] = undefined
    object.removed = true
    object.changed()
  }
}
