// An epoll instance, as Linux's: an interest list over open files, level or edge triggered, itself an open file that
// another epoll or a poll can watch. It listens to every file it watches, so a wait on it hears them all, and hears a
// file added while it waits.

import { Filetype } from '../../../wasi/memory.js'
import { E, fail } from '../errno.js'
import { LOOK, type SharedReads } from '../../shared-reads.js'
import { Place } from '../placed.js'
import { DeviceFile } from '../vfs/devices.js'
import type { OpenFile, Readiness } from '../types.js'
import { IDLE, KernelFile, RIGHT } from './open-file.js'

export const EPOLL = {
  IN: 1, OUT: 2, RDHUP: 4, PRI: 8, ERR: 16, HUP: 32, ET: 64, ONESHOT: 128
} as const

/** Epolls one inside another, at most: Linux's. */
const DEEPEST = 4
/** How many files are watched at least before one more has the closed ones among them looked for. */
const FEWEST_SWEPT = 64

export interface EpollData {
  readonly ptr: number
  readonly fd: number
  readonly data1: number
  readonly data2: bigint
}

export interface EpollReport {
  readonly events: number
  readonly data: EpollData
  readonly file: OpenFile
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
  /** It was ready when last looked at, and keeps its place until it is found not ready. */
  listed: boolean
  reported: { input: number, output: number, state: number }
}

const NOTHING_REPORTED = { input: 0, output: 0, state: 0 }
/** The bits that tell of a change of state rather than of new input or room. */
const STATE = EPOLL.ERR | EPOLL.HUP | EPOLL.RDHUP

export class Epoll extends KernelFile {
  readonly kind = 'epoll' as const
  readonly seeksNowhere = true
  readonly filetype = Filetype.UNKNOWN
  readonly #interests = new Set<Interest>()
  /**
   * The ones a wait looks at, in that order: one just reported goes to the back. A file that tells of every change is among
   * them from a change until it is found not ready, so a wait costs what is ready and not what is watched.
   */
  readonly #due = new Set<Interest>()
  /** Where a thread sees that a wait would find nothing. */
  readonly #place = new Place(() => ({ look: this.#due.size === 0 ? LOOK.IDLE : LOOK.ASK, room: 0 }))
  /** At how many interests the closed ones are next looked for. */
  #sweepAt = FEWEST_SWEPT
  #edge = 0
  /** One subscription for each file, however many descriptors of it are watched: a change is told once. */
  readonly #watched = new Map<OpenFile, { stop: () => void, interests: Interest[] }>()

  constructor () {
    super(RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS)
  }

  placeIn (reads: SharedReads): number | undefined { return this.#place.in(reads) }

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
    // What cannot be polled on Linux: files, folders, and the devices that are always ready, /dev/random apart.
    if (file.kind === 'file' || file.kind === 'directory' || (file instanceof DeviceFile && !file.pollable)) throw fail(E.PERM)
    if (file === this) throw fail(E.INVAL)
    if (file instanceof Epoll && (file.#reaches(this) || file.#depth() >= DEEPEST)) throw fail(E.LOOP)
    if (this.#interests.size >= this.#sweepAt) {
      this.#forgetClosed()
      this.#sweepAt = Math.max(FEWEST_SWEPT, this.#interests.size * 2)
    }
    const before = this.#find(fd, file)
    if (before?.held() === true) throw fail(E.EXIST)
    if (before !== undefined) this.#drop(before)
    const interest: Interest = { fd, file, held, events, data, fresh: true, disabled: false, listed: false, reported: NOTHING_REPORTED }
    const watched = this.#watched.get(file)
    if (watched === undefined) this.#watched.set(file, { stop: file.onChange(() => this.#heard(file)), interests: [interest] })
    else {
      watched.interests.push(interest)
      for (const each of watched.interests) each.listed ||= bitsOf(each, file.readiness()) !== 0
    }
    interest.listed ||= !(file instanceof Epoll) && bitsOf(interest, file.readiness()) !== 0
    this.#interests.add(interest)
    this.#due.add(interest)
    this.#stir()
  }

  modify (fd: number, file: OpenFile, events: number, data: EpollData): void {
    const interest = this.#need(fd, file)
    Object.assign(interest, { events, data, fresh: true, disabled: false, reported: NOTHING_REPORTED })
    this.#due.add(interest)
    this.#stir()
  }

  remove (fd: number, file: OpenFile): void {
    this.#drop(this.#need(fd, file))
    this.#stir()
  }

  /** Each file watched and whether a wait would hear of it now, taking nothing: for a report of a stalled program. */
  describe (): string[] {
    const due = new Set(this.#look(Number.MAX_SAFE_INTEGER, false).map((report) => report.data))
    return [...this.#interests].map(({ fd, file, events, data, disabled }) =>
      `epoll: fd ${fd} ${file.constructor.name} for 0x${events.toString(16)}${disabled ? ', spent' : ''}, has 0x${bitsOf({ events, file }, file.readiness()).toString(16)}${due.has(data) ? ': COULD GO ON' : ''}`)
  }

  /** At most `max` events, taken: an edge or a one-shot interest does not report them again. */
  take (max: number): EpollReport[] {
    const reports = this.#look(max, true)
    this.#place.tell()
    return reports
  }

  override release (): void {
    this.#place.close()
    for (const interest of [...this.#interests]) this.#drop(interest)
  }

  /**
   * Several descriptors of one file, as a socket handed over by SCM_RIGHTS and its first copy: what arrives wakes them all, the one watched last
   * first, as Linux does, and whoever is told first reads it.
   */
  #heard (file: OpenFile): void {
    const interests = this.#watched.get(file)?.interests ?? []
    if (interests.length > 1) {
      const now = file.readiness()
      for (const interest of [...interests].reverse()) {
        if (!interest.listed && bitsOf(interest, now) !== 0) {
          interest.listed = true
          this.#due.delete(interest)
        }
        this.#due.add(interest)
      }
    } else for (const interest of interests) {
      // It waits among the others with nothing to tell: its place is that of its arrival, not of when it was added.
      if (!interest.listed && this.#due.has(interest) && !(file instanceof Epoll) && bitsOf(interest, file.readiness()) !== 0) {
        interest.listed = true
        this.#due.delete(interest)
      }
      this.#due.add(interest)
    }
    this.#stir()
  }

  #stir (): void {
    this.#place.tell()
    this.#edge++
    this.changed()
  }

  #find (fd: number, file: OpenFile): Interest | undefined {
    return this.#watched.get(file)?.interests.find((interest) => interest.fd === fd)
  }

  #need (fd: number, file: OpenFile): Interest {
    const interest = this.#find(fd, file)
    if (interest === undefined || !interest.held()) throw fail(E.NOENT)
    return interest
  }

  #drop (interest: Interest): void {
    if (!this.#interests.delete(interest)) return
    this.#due.delete(interest)
    const watched = this.#watched.get(interest.file)
    if (watched === undefined) return
    watched.interests.splice(watched.interests.indexOf(interest), 1)
    if (watched.interests.length > 0) return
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
    const reports: EpollReport[] = []
    for (const interest of [...this.#due]) {
      // Past the most asked for, a wait still looks for the edges that are no longer true.
      if (reports.length >= max && !(consume && (interest.events & EPOLL.ET) !== 0)) continue
      if (!interest.held()) { this.#drop(interest); continue }
      const { file } = interest
      // Looked at again once it says that it changed.
      const rests = consume && file.tellsAll === true
      if (interest.disabled) {
        if (rests) this.#due.delete(interest)
        continue
      }
      let now = seen.get(file)
      if (now === undefined) {
        now = file instanceof Epoll ? file.#readyWith(seen) : file.readiness()
        seen.set(file, now)
      }
      const events = bitsOf(interest, now)
      if (events === 0) {
        // As Linux, which forgets a file it finds not ready: only what arrives after this is told.
        if (consume) {
          interest.fresh = false
          interest.listed = false
          interest.reported = { input: now.inputEdge, output: now.outputEdge, state: 0 }
        }
        if (rests) this.#due.delete(interest)
        continue
      }
      if (reports.length >= max) continue
      const state = events & STATE
      if ((interest.events & EPOLL.ET) !== 0 && !interest.fresh && !isNew(interest, now, state)) {
        if (rests) this.#due.delete(interest)
        continue
      }
      reports.push({ events, data: interest.data, file })
      if (!consume) continue
      interest.fresh = false
      interest.reported = { input: now.inputEdge, output: now.outputEdge, state }
      interest.listed = (interest.events & EPOLL.ET) === 0
      if ((interest.events & EPOLL.ONESHOT) !== 0) interest.disabled = true
      this.#due.delete(interest)
      this.#due.add(interest)
    }
    return reports
  }
}

/** What Linux would report of a file now: errors and hang-ups whether asked for or not. */
export function bitsOf ({ events, file }: { readonly events: number, readonly file: OpenFile }, now: Readiness): number {
  // A pipe with no reader is an error to its writer and no hang-up; one with no writer and nothing left in it is a
  // hang-up and no input.
  const brokenPipe = file.kind === 'pipe' && now.error === E.PIPE
  const hollow = file.kind === 'pipe' && now.hangup && now.available === 0
  let bits = 0
  if (now.readable && !hollow) bits |= events & EPOLL.IN
  if (now.writable) bits |= events & EPOLL.OUT
  // RDHUP is a socket's: a pipe with no writer left says HUP alone.
  if (now.readClosed === true && file.kind !== 'pipe') bits |= events & EPOLL.RDHUP
  if (now.priority === true) bits |= events & EPOLL.PRI
  if (now.hangup && !brokenPipe) bits |= EPOLL.HUP
  if (now.error !== 0) bits |= EPOLL.ERR
  return bits
}

function isNew (interest: Interest, now: Readiness, state: number): boolean {
  const { reported, events } = interest
  // A second error is news too, though the first was told.
  return (((events & EPOLL.IN) | (state & EPOLL.ERR)) !== 0 && now.inputEdge !== reported.input) ||
    ((events & EPOLL.OUT) !== 0 && now.outputEdge !== reported.output) ||
    (state & ~reported.state) !== 0
}
