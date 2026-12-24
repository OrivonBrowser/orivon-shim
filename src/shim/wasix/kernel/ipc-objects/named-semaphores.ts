// POSIX named semaphores: the names, and which process has which open. One that is unlinked lives on for as long as a
// process has it open.

import { LIMITS } from '../limits.js'
import { Changes } from '../changes.js'
import { E, refuse } from '../errno.js'
import type { Process } from '../types.js'
import { need, ownedBy, READ, WRITE, type Owned } from './permissions.js'

const MOST = LIMITS.namedSemaphores
/** `NAME_MAX` less the `sem.` Linux puts before the name. */
const NAME_MOST = 251
export const SEMAPHORE_VALUE_MOST = 0x7fffffff

export class NamedSemaphore extends Changes {
  /** Calls blocked in `sem_wait`. */
  waiting = 0
  holders = 0

  constructor (readonly id: number, public value: number, readonly perm: Owned) {
    super()
  }
}

export class NamedSemaphores {
  readonly #names = new Map<string, NamedSemaphore>()
  readonly #byId = new Map<number, NamedSemaphore>()
  readonly #open = new Map<Process, Set<number>>()
  #next = 1

  open (process: Process, name: string, create: boolean, exclusive: boolean, mode: number, value: number): number {
    if (name.length > NAME_MOST) refuse(E.NAMETOOLONG)
    let found = this.#names.get(name)
    if (found !== undefined) {
      if (create && exclusive) refuse(E.EXIST)
      need(process, found.perm, READ | WRITE)
    } else {
      if (!create) refuse(E.NOENT)
      if (value < 0 || value > SEMAPHORE_VALUE_MOST) refuse(E.INVAL)
      if (this.#byId.size >= MOST) refuse(E.NOSPC)
      found = new NamedSemaphore(this.#next++, value, ownedBy(process, mode & ~process.umask))
      this.#names.set(name, found)
      this.#byId.set(found.id, found)
    }
    this.#hold(process, found)
    return found.id
  }

  get (process: Process, id: number): NamedSemaphore {
    if (this.#open.get(process)?.has(id) !== true) refuse(E.INVAL)
    return this.#byId.get(id) as NamedSemaphore
  }

  close (process: Process, id: number): void {
    const semaphore = this.get(process, id)
    this.#open.get(process)?.delete(id)
    this.#let(semaphore)
  }

  unlink (process: Process, name: string): void {
    const found = this.#names.get(name)
    if (found === undefined) refuse(E.NOENT)
    const semaphore = found as NamedSemaphore
    const { euid } = process.credentials
    if (euid !== 0 && euid !== semaphore.perm.uid) refuse(E.ACCES)
    this.#names.delete(name)
    if (semaphore.holders === 0) this.#byId.delete(semaphore.id)
  }

  forked (parent: Process, child: Process): void {
    for (const id of this.#open.get(parent) ?? []) this.#hold(child, this.#byId.get(id) as NamedSemaphore)
  }

  #hold (process: Process, semaphore: NamedSemaphore): void {
    let own = this.#open.get(process)
    if (own === undefined) {
      this.#open.set(process, own = new Set())
      // At its end and at `exec`, which both close what was open.
      process.cleanups.add(() => {
        for (const id of this.#open.get(process) ?? []) this.#let(this.#byId.get(id) as NamedSemaphore)
        this.#open.delete(process)
      })
    }
    if (!own.has(semaphore.id)) {
      own.add(semaphore.id)
      semaphore.holders++
    }
  }

  #let (semaphore: NamedSemaphore): void {
    semaphore.holders--
    if (semaphore.holders === 0 && ![...this.#names.values()].includes(semaphore)) this.#byId.delete(semaphore.id)
  }
}
