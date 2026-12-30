// What each folder lists, remembered, so that a name is only ever taken for the file that is called exactly that. On a disk
// that takes `A` for `a` a call by name cannot tell: the disk answers for the other one.
//
// A folder is listed when something in it is first named, and again once another may have changed its names:
// - another realm of the page, of that name or of a folder above it: seen at the next look, in synchronous code too, by a
//   number the page writes in this realm's memory (../worker/name-clock.ts). What it changed of other names costs nothing;
// - another tab or a forked child: the same, once its message is here;
// - what goes past the shim (the page's own calls of `orivon.fs`, another program): the disk's answer does not fit what was
//   remembered, or the list is `KEEP_MS` old and the folder has another date than just before it was listed. A list whose
//   folder was not asked for its date is made again then: an older folder may have taken the place of the one listed.
//
// A folder that cannot be listed for now, or that may not be, fails the call: the disk would answer for another's file.
//
// Every function that asks the disk is a generator of calls (`Steps`), run at once or awaited by the caller (cased-fs.ts).

import { type NameClock, nameClock } from '../worker/name-clock.js'
import { apartSegment, meetingKey } from './case-names.js'
import { diskSegment, programSegment } from './disk-segment.js'
import { onWindows } from './host-system.js'
import { isLasting } from '../limit-retry.js'
import { hasLongName } from './name-bytes.js'

export type Steps<T> = Generator<() => unknown, T, any>

/** The calls of `orivon.fs` made here, as either of its forms has them. */
export type RawFs = Record<string, (...args: any[]) => unknown>
export type Drive = <T>(steps: Steps<T>) => T | Promise<T>

/** How long a list is taken at its word where nothing says that it is old. */
const KEEP_MS = 2000
/** A folder's date this close before its listing may hide a change after it: the clocks of disks are coarse. */
const COARSE_MS = 1000
const MOST_FOLDERS = 4096
const MOST_NAMES = 200_000

interface List {
  /** The disk's name of each of the program's. */
  readonly names: Map<string, string>
  /** By `meetingKey`, the names the disk may take for one another; those kept apart meet nothing. */
  readonly plain: Map<string, string[]>
  /** By name, the file kept apart that a second one of that name, made by another program, hides. */
  readonly hidden: Map<string, string>
  /** How many changes of other realms' there were when it was asked for: it is good for a name none after that was to. */
  readonly stamp: number
  /** When it was last known to be right. */
  sure: number
  readonly listed: number
  /** The folder's date just before it was listed, where it was asked and this realm has changed nothing since. */
  date?: number | undefined
}

/** A name that came into a folder (`disk`) or left it (`undefined`). */
interface Change { readonly name: string, readonly disk: string | undefined }

/** Where a path of the program's is on the disk. */
export interface Place {
  readonly path: string
  /** The folder its last name is in, and that name: the program's, and the disk's where there is one or it may have it. */
  readonly folder: string
  readonly name: string
  readonly disk: string
  /**
   * `there`: under that name. `absent`: neither it nor a name it would meet. `meets`: only a name the disk may take it for.
   * `nowhere`: a folder above it is not there. `unknown`: its folder could not be listed, and the disk has to say.
   */
  readonly state: 'there' | 'absent' | 'meets' | 'nowhere' | 'unknown'
  /** With `unknown`: the folder that lacks the next name of the path, where one does. */
  readonly lacking?: string | undefined
  readonly hidden?: string | undefined
}

const coded = (code: string, platformCode: string, message: string): Error => Object.assign(new Error(`${platformCode}: ${message}`), { name: 'OrivonError', code, platformCode })
export const notThere = (path: string): Error => coded('notFound', 'ENOENT', `no such file or directory, '${path}'`)
const tooLong = (path: string): Error => coded('internal', 'ENAMETOOLONG', `name too long, '${path}'`)

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code
export const isMissing = (error: unknown): boolean => codeOf(error) === 'notFound'
/** There is no such folder, a file has its name, or it holds more than one blocking call may list: then the disk says what is in it. */
const hasNoList = (error: unknown): boolean => isMissing(error) || (error as { platformCode?: unknown } | null)?.platformCode === 'ENOTDIR' || isLasting(error)

export const partsOf = (path: string): string[] => path.split('/').filter((part) => part !== '' && part !== '.')
export const under = (folder: string, name: string): string => folder === '' ? name : `${folder}/${name}`

let clock: NameClock | undefined
/** The realm's cells, as this module first met them. */
const ours = (): NameClock => clock ??= nameClock()

/** Every memory of this realm: one may be over the same files as another. */
const all = new Set<WeakRef<NameLists>>()

function everyList (run: (lists: NameLists) => void): void {
  for (const held of all) {
    const lists = held.deref()
    if (lists === undefined) all.delete(held)
    else run(lists)
  }
}

/** This realm made or removed names in `folder`: every memory of it follows, and the other realms are told. */
export function changedNames (folder: string, changes: readonly Change[]): void {
  everyList((lists) => { for (const change of changes) lists.apply(folder, change) })
  ours().changed(changes.map(({ name, disk }) => under(folder, disk ?? diskSegment(name, onWindows()))), ours().id)
}

/** What was at `path`, as the disk names it, is another tree by now, or none. */
export function forgetEverywhere (path: string): void {
  const folder = partsOf(path).join('/')
  everyList((lists) => { lists.forgetTree(folder) })
}

/** Another program may have changed any name without a word yet, as a synchronous child has whose message waits for the event loop. */
export function doubtNames (): void {
  everyList((lists) => { lists.doubt() })
}

export class NameLists {
  readonly #folders = new Map<string, List>()
  /** The listings on their way, which one more caller waits for, and what changed since each began. */
  readonly #going = new Map<string, Promise<unknown>>()
  readonly #during = new Map<string, Change[][]>()
  readonly #clock: NameClock = ours()
  readonly #windows = onWindows()
  #count = 0
  /** Until when the browser is taken not to list the root of the site's files: one without it, or a site not granted them yet. */
  #rootless = 0

  constructor () { all.add(new WeakRef(this)) }

  apply (folder: string, change: Change): void {
    for (const heard of this.#during.get(folder) ?? []) heard.push(change)
    this.#follow(folder, change)
  }

  #follow (folder: string, change: Change): void {
    const list = this.#folders.get(folder)
    // What becomes of a name with a second file is seen by listing.
    if (list?.hidden.has(change.name) === true) this.#drop(folder)
    else if (list !== undefined) this.#put(list, folder, change)
  }

  #put (list: List, folder: string, { name, disk }: Change): void {
    const before = list.names.get(name)
    list.date = undefined
    if (before !== undefined && before !== disk) {
      list.names.delete(name)
      this.#count--
      const key = meetingKey(before)
      const left = list.plain.get(key)?.filter((each) => each !== before)
      if (left === undefined || left.length === 0) list.plain.delete(key)
      else list.plain.set(key, left)
    }
    if (disk === undefined) {
      if (before !== undefined) this.forgetTree(under(folder, before))
      return
    }
    if (before === disk) return
    list.names.set(name, disk)
    this.#count++
    this.#meet(list, name, disk)
  }

  #meet (list: List, name: string, disk: string): void {
    // One the shim keeps apart is alone in every case.
    if (disk !== name && disk === apartSegment(diskSegment(name, this.#windows))) return
    const key = meetingKey(disk)
    const others = list.plain.get(key)
    if (others === undefined) list.plain.set(key, [disk])
    else if (!others.includes(disk)) others.push(disk)
  }

  /** A folder this realm has just made has nothing in it. */
  made (folder: string, stamp: number): void {
    if (!this.#folders.has(folder)) this.#keep(folder, this.#listOf([], stamp, Date.now()))
  }

  stampNow (): number { return this.#clock.now() }

  #drop (folder: string): void {
    this.#count -= this.#folders.get(folder)?.names.size ?? 0
    this.#folders.delete(folder)
  }

  forget (folder: string): void {
    this.#drop(folder)
    this.#doubtBelow(folder)
  }

  forgetTree (folder: string): void {
    this.#drop(folder)
    const inside = `${folder}/`
    for (const each of this.#folders.keys()) if (folder === '' || each.startsWith(inside)) this.#drop(each)
  }

  doubt (): void { for (const list of this.#folders.values()) list.sure = 0 }

  /** What is in `folder` is looked at again: something past the shim may have changed one of its folders. */
  #doubtBelow (folder: string): void {
    const inside = folder === '' ? '' : `${folder}/`
    for (const [each, list] of this.#folders) if (each !== folder && each.startsWith(inside)) list.sure = 0
  }

  #listOf (names: readonly string[], stamp: number, listed: number): List {
    const list: List = { names: new Map(), plain: new Map(), hidden: new Map(), stamp, sure: listed, listed }
    for (const disk of names) {
      const name = programSegment(disk, this.#windows, true)
      const other = list.names.get(name)
      // Of two of the disk's names for one of the program's, the one kept apart is the longer, and the older.
      const last = other === undefined || disk.length < other.length
      if (last) list.names.set(name, disk)
      if (other !== undefined) list.hidden.set(name, last ? other : disk)
      this.#meet(list, name, disk)
    }
    return list
  }

  /** The largest is outside the bound: one folder past it would else be listed anew at every call, with those above it. */
  #isFull (size: number): boolean {
    if (this.#folders.size >= MOST_FOLDERS) return true
    if (this.#count + size <= MOST_NAMES) return false
    let largest = size
    for (const { names } of this.#folders.values()) largest = Math.max(largest, names.size)
    return this.#count + size - largest > MOST_NAMES
  }

  #keep (folder: string, list: List): void {
    this.#drop(folder)
    if (this.#isFull(list.names.size)) {
      this.#folders.clear()
      this.#count = 0
    }
    this.#count += list.names.size
    this.#folders.set(folder, list)
  }

  /** `folder` as `orivon.fs` lists it, given `args`, with its names remembered. */
  * read (fs: RawFs, folder: string, args: readonly unknown[]): Steps<{ readonly list: List, readonly answer: ReadonlyArray<string | { readonly name: string }> }> {
    const stamp = this.#clock.now()
    const listed = Date.now()
    const heard: Change[] = []
    const during = this.#during.get(folder)
    if (during === undefined) this.#during.set(folder, [heard])
    else during.push(heard)
    try {
      const answer = (yield () => fs['readdir']!(folder === '' ? '.' : folder, ...args)) as ReadonlyArray<string | { readonly name: string }>
      const list = this.#listOf(answer.map((entry) => typeof entry === 'string' ? entry : entry.name), stamp, listed)
      this.#keep(folder, list)
      for (const change of heard) this.#follow(folder, change)
      return { list, answer }
    } finally {
      const left = (this.#during.get(folder) as Change[][]).filter((each) => each !== heard)
      if (left.length === 0) this.#during.delete(folder)
      else this.#during.set(folder, left)
    }
  }

  /** The list of `folder` made after the change `needs` says, or `undefined` where the disk gives none; `again` has it listed whatever is remembered. */
  * #list (fs: RawFs, drive: Drive, folder: string, needs: () => number, again: boolean): Steps<List | undefined> {
    const held = again ? undefined : this.#folders.get(folder)
    let date: number | undefined
    if (held !== undefined && held.stamp >= needs()) {
      const age = Date.now() - held.sure
      if (age >= 0 && age < KEEP_MS) return held
      date = yield * this.#dateOf(fs, folder)
      if (date !== undefined && held.date === date) {
        held.sure = Date.now()
        return held
      }
    }
    try {
      for (let round = 1; ; round++) {
        const going = again || round > 1 ? undefined : this.#going.get(folder)
        const { list } = (yield () => going ?? this.#start(fs, drive, folder)) as { list: List }
        // Changed while it was listed: what came of that is not known.
        if (list.stamp < needs() && round < 3) continue
        if (date !== undefined && date < list.listed - COARSE_MS) list.date = date
        return list
      }
    } catch (error) {
      this.forget(folder)
      if (folder === '' && codeOf(error) === 'denied') this.#rootless = Date.now() + KEEP_MS
      else if (!hasNoList(error)) throw error
      return undefined
    }
  }

  #start (fs: RawFs, drive: Drive, folder: string): unknown {
    const run = drive(this.read(fs, folder, []))
    if (run instanceof Promise) {
      this.#going.set(folder, run)
      const over = (): void => { if (this.#going.get(folder) === run) this.#going.delete(folder) }
      run.then(over, over)
    }
    return run
  }

  * #dateOf (fs: RawFs, folder: string): Steps<number | undefined> {
    try {
      return ((yield () => fs['stat']!(folder === '' ? '.' : folder)) as { mtimeMs: number }).mtimeMs
    } catch {
      // Its listing says what is wrong.
      return undefined
    }
  }

  /**
   * Where `path` is. `sure` lists a folder again before it says that a name meets another there, as a call that makes one
   * needs; `but` is a name on the disk that does not count, the one a rename takes away.
   */
  * place (fs: RawFs, drive: Drive, path: string, sure = false, but?: string): Steps<Place> {
    const parts = partsOf(path)
    const names = path.split('/')
    let folder = ''
    let at = 0
    /** The last change to a name on the way: what is remembered of the folders inside it is of others before that. */
    let moved = 0
    const place = (state: Place['state'], name: string, disk: string, lacking?: string): Place => ({ path: names.join('/'), folder, name, disk, state, lacking })
    for (let nth = 0; nth < parts.length; nth++) {
      const part = parts[nth] as string
      while (names[at] === '' || names[at] === '.') at++
      const last = nth === parts.length - 1
      const plain = diskSegment(part, this.#windows)
      let disk: string | undefined
      const needs = (): number => Math.max(moved, this.#clock.at(under(folder, plain)))
      /** A name at a root that is not listed: the disk has to say. */
      const bare = (): boolean => folder === '' && Date.now() < this.#rootless
      let unlisted = bare()
      if (unlisted) disk = plain
      else {
        let list = yield * this.#list(fs, drive, folder, needs, false)
        for (let again = false; ; again = true) {
          if (list === undefined && (unlisted = bare())) { disk = plain; break }
          disk = list?.names.get(part)
          if (list === undefined || disk !== undefined) break
          if (hasLongName(part)) throw tooLong(path)
          this.fits(plain, path)
          const met = list.plain.get(meetingKey(plain))?.some((each) => !last || under(folder, each) !== but) === true
          if (met && sure && last && !again) { list = yield * this.#list(fs, drive, folder, needs, true); continue }
          if (met) return place(last ? 'meets' : 'nowhere', part, plain)
          if (!last) break
          names[at] = plain
          return place('absent', part, plain)
        }
        if (disk === undefined) {
          // The disk says it of the rest, whose names are what they would be.
          const lacking = list === undefined ? undefined : folder
          for (let rest = at; rest < names.length; rest++) names[rest] = diskSegment(names[rest] as string, this.#windows)
          return place('unknown', part, plain, lacking)
        }
      }
      names[at++] = disk
      if (last) {
        if (unlisted) return place('unknown', part, disk)
        return { ...place('there', part, disk), hidden: this.#folders.get(folder)?.hidden.get(part) }
      }
      moved = needs()
      folder = under(folder, disk)
    }
    return place('unknown', '', '')
  }

  /** `path` on the disk by what is remembered alone, and by the rule for one name where that says nothing. */
  known (path: string): string {
    let moved = 0
    return partsOf(path).reduce((folder, part) => {
      const list = this.#folders.get(folder)
      const plain = diskSegment(part, this.#windows)
      moved = Math.max(moved, this.#clock.at(under(folder, plain)))
      return under(folder, (list !== undefined && list.stamp >= moved ? list.names.get(part) : undefined) ?? plain)
    }, '')
  }

  /** Throws where Windows, which would find nothing under it, has no room for the name `disk`, as Linux says it of one too long. */
  fits (disk: string, path: string): void {
    if (this.#windows && disk.length > 255) throw tooLong(path)
  }

  /** The program's name of what is listed as `disk` in `list`, or `undefined` for a second name of one it has. */
  shown (list: List, disk: string): string | undefined {
    const name = programSegment(disk, this.#windows, true)
    return list.names.get(name) === disk || !list.names.has(name) ? name : undefined
  }
}
