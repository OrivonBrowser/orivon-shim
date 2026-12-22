// An epoll instance, as Linux's: an interest list over open files, level or edge triggered, itself an open file that
// another epoll or a poll can watch. It listens to every file it watches, so a wait on it hears them all, and hears a
// file added while it waits.

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import type { OpenFile, Readiness } from '../types.js'
import { IDLE, KernelFile, RIGHT } from './open-file.js'

export const EPOLL = {
  IN: 1, OUT: 2, RDHUP: 4, PRI: 8, ERR: 16, HUP: 32, ET: 64, ONESHOT: 128
} as const

/** Epolls one inside another, at most: Linux's. */
const DEEPEST = 4

export interface EpollData {
  readonly ptr: number
  readonly fd: number
  readonly data1: number
  readonly data2: bigint
}

export interface EpollReport {
  readonly events: number
  readonly data: EpollData
}

interface Interest {
  readonly fd: number
  readonly file: OpenFile
  /** Whether any process still holds the file: Linux forgets it when the last descriptor closes. */
  readonly held: () => boolean
  events: number
  data: EpollData
  /** Nothing has been reported since it was added or changed. */
  fresh: boolean
  disabled: boolean
  reported: { input: number, output: number, state: number }
}

const NOTHING_REPORTED = { input: 0, output: 0, state: 0 }
/** The bits that tell of a change of state rather than of new input or room. */
const STATE = EPOLL.ERR | EPOLL.HUP | EPOLL.RDHUP

export class Epoll extends KernelFile {
  readonly kind = 'epoll' as const
  readonly filetype = Filetype.UNKNOWN
  /** In the order they are next looked at: one just reported goes to the back. */
  readonly #interests = new Set<Interest>()
  #edge = 0
  /** One subscription for each file, however many descriptors of it are watched: a change is told once. */
  readonly #watched = new Map<OpenFile, { stop: () => void, count: number }>()

  constructor () {
    super(RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS)
  }

  readiness (): Readiness {
    return this.#readyWith(new Map())
  }

  #readyWith (seen: Map<OpenFile, Readiness>): Readiness {
    return { ...IDLE, readable: this.#look(1, false, seen).length > 0, inputEdge: this.#edge }
  }

  async read (): Promise<Uint8Array> {
    throw fail(E.INVAL)
  }

  async write (): Promise<number> {
    throw fail(E.INVAL)
  }

  add (fd: number, file: OpenFile, events: number, data: EpollData, held: () => boolean): void {
    if (file.kind === 'file' || file.kind === 'directory') throw fail(E.PERM)
    if (file === this) throw fail(E.INVAL)
    if (file instanceof Epoll && (file.#reaches(this) || file.#depth() >= DEEPEST)) throw fail(E.LOOP)
    this.#forgetClosed()
    if (this.#find(fd, file) !== undefined) throw fail(E.EXIST)
    const interest: Interest = { fd, file, held, events, data, fresh: true, disabled: false, reported: NOTHING_REPORTED }
    const watched = this.#watched.get(file)
    if (watched === undefined) this.#watched.set(file, { stop: file.onChange(() => this.#stir()), count: 1 })
    else watched.count++
    this.#interests.add(interest)
    this.#stir()
  }

  modify (fd: number, file: OpenFile, events: number, data: EpollData): void {
    const interest = this.#need(fd, file)
    Object.assign(interest, { events, data, fresh: true, disabled: false, reported: NOTHING_REPORTED })
    this.#stir()
  }

  remove (fd: number, file: OpenFile): void {
    this.#drop(this.#need(fd, file))
    this.#stir()
  }

  /** At most `max` events, taken: an edge or a one-shot interest does not report them again. */
  take (max: number): EpollReport[] {
    return this.#look(max, true)
  }

  override release (): void {
    for (const interest of [...this.#interests]) this.#drop(interest)
  }

  #stir (): void {
    this.#edge++
    this.changed()
  }

  #find (fd: number, file: OpenFile): Interest | undefined {
    for (const interest of this.#interests) if (interest.fd === fd && interest.file === file) return interest
    return undefined
  }

  #need (fd: number, file: OpenFile): Interest {
    this.#forgetClosed()
    const interest = this.#find(fd, file)
    if (interest === undefined) throw fail(E.NOENT)
    return interest
  }

  #drop (interest: Interest): void {
    if (!this.#interests.delete(interest)) return
    const watched = this.#watched.get(interest.file)
    if (watched === undefined || --watched.count > 0) return
    watched.stop()
    this.#watched.delete(interest.file)
  }

  #forgetClosed (): void {
    for (const interest of [...this.#interests]) if (!interest.held()) this.#drop(interest)
  }

  /** The files watched, each once, so that what walks nested sets costs what there is and not every way through it. */
  #reaches (target: Epoll, seen = new Set<Epoll>()): boolean {
    seen.add(this)
    return [...this.#watched.keys()].some((file) => file === target || (file instanceof Epoll && !seen.has(file) && file.#reaches(target, seen)))
  }

  #depth (known = new Map<Epoll, number>()): number {
    let deepest = known.get(this)
    if (deepest !== undefined) return deepest
    deepest = [...this.#watched.keys()].reduce((most, file) => Math.max(most, file instanceof Epoll ? 1 + file.#depth(known) : 0), 0)
    known.set(this, deepest)
    return deepest
  }

  /** `seen` holds what each file said during this one look, so that no file, a set below among them, is asked twice. */
  #look (max: number, consume: boolean, seen = new Map<OpenFile, Readiness>()): EpollReport[] {
    this.#forgetClosed()
    const reports: EpollReport[] = []
    for (const interest of [...this.#interests]) {
      if (reports.length >= max) break
      if (interest.disabled) continue
      const { file } = interest
      let now = seen.get(file)
      if (now === undefined) {
        now = file instanceof Epoll ? file.#readyWith(seen) : file.readiness()
        seen.set(file, now)
      }
      const events = bitsOf(interest, now)
      if (events === 0) continue
      const state = events & STATE
      if ((interest.events & EPOLL.ET) !== 0 && !interest.fresh && !isNew(interest, now, state)) continue
      reports.push({ events, data: interest.data })
      if (!consume) continue
      interest.fresh = false
      interest.reported = { input: now.inputEdge, output: now.outputEdge, state }
      if ((interest.events & EPOLL.ONESHOT) !== 0) interest.disabled = true
      this.#interests.delete(interest)
      this.#interests.add(interest)
    }
    return reports
  }
}

/** What Linux would report of a file now: errors and hang-ups whether asked for or not. */
function bitsOf ({ events, file }: Interest, now: Readiness): number {
  // A pipe with no reader is an error to its writer and no hang-up; one with no writer and nothing left in it is a
  // hang-up and no input.
  const brokenPipe = file.kind === 'pipe' && now.error === E.PIPE
  const hollow = file.kind === 'pipe' && now.hangup && now.available === 0
  let bits = 0
  if (now.readable && !hollow) bits |= events & EPOLL.IN
  if (now.writable) bits |= events & EPOLL.OUT
  if (now.readClosed === true) bits |= events & EPOLL.RDHUP
  if (now.hangup && !brokenPipe) bits |= EPOLL.HUP
  if (now.error !== 0) bits |= EPOLL.ERR
  return bits
}

function isNew (interest: Interest, now: Readiness, state: number): boolean {
  const { reported, events } = interest
  return ((events & EPOLL.IN) !== 0 && now.inputEdge !== reported.input) ||
    ((events & EPOLL.OUT) !== 0 && now.outputEdge !== reported.output) ||
    (state & ~reported.state) !== 0
}
