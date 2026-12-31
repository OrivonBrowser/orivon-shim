// What a realm has lately seen of the site's files: what is at a path, and the names in a folder. An orivon.fs call that
// names a path costs one of the site's calls, so what was just looked at, listed or made is not asked again while nothing
// from outside has reached a program (fresh.ts), no notice of a change has come (fs/notices.ts) and it is under
// LIFE_MS old. A person's own file manager tells nobody, so that life is all that bounds how late its changes are seen.

import type { FileStat } from '../../../../contracts/handles.js'
import type { DirectoryEntry } from '../browser-members.js'
import { onArrival, onKept } from '../../../fs/outside.js'
import { NamesTurn } from '../../names-known.js'
import type { ShippedNames } from '../../shipped-names.js'
import { LIMITS } from '../limits.js'

export const LIFE_MS = 500
/** How long a file's content is good for a program that goes by the clock alone (fresh.ts). Here, since fresh.ts reads this module. */
export const MAX_AGE_MS = 20
/**
 * What may be a link (an empty file) is kept only as long as a file's content is (fresh.ts):
 * to follow a link that has been pointed elsewhere is to read or write another file.
 */
export const LINK_LIFE_MS = MAX_AGE_MS

/** Rises when something from outside the family reaches a program: all that was seen before it is old. */
let outside = 0
/** What threads were told of names (../../names-known.ts) is good while this stands still: whatever is forgotten here, or heard, ends it. */
export const namesTurn = new NamesTurn()
/** Rises with it, and where the store shows that somebody else changes the site's files. */
let told = 0
export function heardOutside (): void { outside++; told++; namesTurn.over() }
export function news (): void { told++; namesTurn.over() }
export const newsSoFar = (): number => told

/** What threads know of the names a site ships (../../shipped-names.ts). */
const shipped = new Set<ShippedNames>()
export function tellShipped (names: ShippedNames): void { shipped.add(names) }
/** What a thread knows not to be there may be there by now. */
export function shippedOver (): void { for (const names of shipped) names.over() }
onKept((path, mode) => { for (const names of shipped) names.ask(path, mode) })
/** Somebody else was at work in the site's files, or may have been: whatever was seen, here or by a thread, is asked again. */
export function othersWere (): void { heardOutside(); shippedOver() }
onArrival(othersWere)
/** What was seen before this moment is old, by the clock of `performance`. */
let oldest = -Infinity
/** The same for what was answered from another memory, which may have known it from before: when that somebody else was at work was noticed. */
let noticed = 0
/**
 * Somebody else changed something at `changedAt`, by the clock that files are dated with: what they changed before it is known to whoever looked since, and what
 * was seen earlier is old.
 */
function othersWereAt (changedAt: number): void {
  noticed = performance.now()
  oldest = Math.max(oldest, Math.min(noticed, noticed - (Date.now() - changedAt) + TICK_MS))
  told++
  namesTurn.over()
  shippedOver()
}
/** A moment, and what had come from outside by then: what the store answers is as old as the question, for it may have been overtaken on its way. */
export interface Asked { readonly at: number, readonly heard: number }
export const askedNow = (): Asked => ({ at: performance.now(), heard: outside })

/** When the family last changed what is at a path, or a name in it, by the clock files are dated with. */
const ours = new Map<string, number>()
const MOST_OURS = 4096
/** The family changed `key`: its date, and that of the folder it is in, tell of nobody else. */
export function weChanged (key: string): void {
  const now = Date.now()
  for (const each of [fold(key), fold(parentKey(key))]) { ours.delete(each); ours.set(each, now) }
  // The oldest come first. Where many are as new as this one, what the family itself wrote is taken for another's, which costs a look and no more.
  for (const [each, at] of ours) { if (ours.size <= MOST_OURS && now - at < 2 * LIFE_MS) break; ours.delete(each) }
}
/** A clock that files are dated by may tick less often than this one. */
const TICK_MS = 5
/** Whether somebody else changed what is at `key` since the oldest of what is still remembered: seen for the first time, that may be the sign a program waited for. */
function strange (key: string, { mtimeMs }: FileStat): boolean {
  const age = Date.now() - mtimeMs
  return age < LIFE_MS + TICK_MS && age > -TICK_MS && (ours.get(fold(key)) ?? -Infinity) + TICK_MS < mtimeMs
}

/** Rises when another realm says that it changed the site's files or links. */
let elsewhere = 0
export function heardChange (): void { elsewhere++; told++; namesTurn.over() }
export const changesHeard = (): number => elsewhere

interface Looked extends Asked { readonly key: string }
interface Stat extends Looked { readonly stat: FileStat | null }
interface Listing extends Looked { readonly names: Set<string>, readonly kinds: Map<string, DirectoryEntry>, /** The names as `fold` has them, each with how many it stands for: a folder of ten thousand is asked about each. */ readonly folded: Map<string, number> }

/** Two names one disk may take for one (macOS, Windows) share a slot, so a change to either drops both. */
const fold = (key: string): string => key.normalize('NFC').toLowerCase()

export const parentKey = (key: string): string => key.lastIndexOf('/') === -1 ? '.' : key.slice(0, key.lastIndexOf('/'))
const nameOf = (key: string): string => key.slice(key.lastIndexOf('/') + 1)

export class Seen {
  readonly #stats = new Map<string, Stat>()
  readonly #lists = new Map<string, Listing>()
  /** The folders seen to be folders, which a name made in one does not undo, though it moves the folder's time. */
  readonly #folders = new Map<string, Looked>()
  /** The bytes of the one small file that is read at each look (remember.ts). */
  readonly #read = new Map<string, Looked & { readonly data: Uint8Array }>()
  /** Whether something was at a path, where that is all the store said of it. */
  readonly #said = new Map<string, boolean>()
  /** The slots of the names in a folder, for each folder above a slot of the maps: a tree is forgotten without looking through all that was seen. */
  readonly #inside = new Map<string, Set<string>>()
  /** How many names went in it since it was empty. */
  #indexed = 0

  /** Set where what it is told may come from another of these, and not from the store. */
  declare above?: unknown

  bytes (key: string): Uint8Array | undefined {
    const held = this.#read.get(fold(key))
    return this.#holds(held, key) ? held!.data.slice() : undefined
  }

  read (key: string, data: Uint8Array): void {
    this.#read.set(this.#slot(key), { ...this.#looked(key), data: data.slice() })
  }
  #holds (entry: Looked | undefined, key: string, life = LIFE_MS): boolean {
    return entry !== undefined && entry.key === key && entry.heard === outside && entry.at >= (this.above ? noticed : oldest) && performance.now() - entry.at < life
  }

  #looked (key: string): Looked {
    return { key, ...askedNow() }
  }

  #room (map: Map<string, unknown>): void {
    if (map.size >= LIMITS.seenPaths) map.clear()
  }

  /** The slot of `key`, for what is about to be kept there. */
  #slot (key: string): string {
    const slot = fold(key)
    // Names that came and went stay in the index: a program that makes and removes files for days would fill it, in one folder too.
    if (this.#indexed >= 4 * LIMITS.seenPaths) this.forgetAll()
    for (let at = slot; at !== '.' && at !== '';) {
      const folder = parentKey(at)
      let names = this.#inside.get(folder)
      if (names?.has(at) === true) break
      if (names === undefined) this.#inside.set(folder, names = new Set())
      names.add(at)
      this.#indexed++
      at = folder
    }
    return slot
  }

  /** What is at `key`: null for nothing, undefined where it has to be asked. */
  stat (key: string): FileStat | null | undefined {
    const held = this.#stats.get(fold(key))
    const empty = held?.stat?.isFile === true && held.stat.size === 0
    if (this.#holds(held, key, empty ? LINK_LIFE_MS : LIFE_MS)) return held!.stat === null ? null : { ...held!.stat! }
    if (key === '.') return undefined
    const folder = this.#lists.get(fold(parentKey(key)))
    if (this.#holds(folder, parentKey(key))) return folder!.folded.has(fold(nameOf(key))) ? undefined : null
    // Nothing is in a folder that is not there.
    for (let above = parentKey(key); above !== '.'; above = parentKey(above)) {
      const missing = this.#stats.get(fold(above))
      if (missing?.stat === null && this.#holds(missing, above)) return null
    }
    return undefined
  }

  /** A name comes into the listing of its folder, or leaves it. */
  #relist (key: string, there: boolean): void {
    const list = this.#lists.get(fold(parentKey(key)))
    if (list === undefined) return
    const name = nameOf(key)
    list.kinds.delete(name)
    if (list.names.has(name) === there) return
    const count = (list.folded.get(fold(name)) ?? 0) + (there ? 1 : -1)
    if (count === 0) list.folded.delete(fold(name))
    else list.folded.set(fold(name), count)
    if (there) list.names.add(name)
    else list.names.delete(name)
  }

  /** Whether `key` was seen to be a folder, whatever its times are by now. */
  isFolder (key: string): boolean {
    return this.#holds(this.#folders.get(fold(key)), key)
  }

  #noteFolder (key: string, is: boolean, asked = askedNow()): void {
    if (!is) { this.#folders.delete(fold(key)); return }
    this.#room(this.#folders)
    this.#folders.set(this.#slot(key), { key, ...asked })
  }

  /**
   * The store answered what was asked for at `asked`. An answer unlike an older one, however old, is a change from outside, by which
   * a program may know that others were made before it: all else is old too, whoever remembers it. The family's own changes leave no older answer.
   */
  answered (key: string, stat: FileStat | null, asked = askedNow()): void {
    const before = this.#stats.get(fold(key))
    const known = before !== undefined && before.key === key
    if (known ? changed(before.stat, stat) : this.saw(key) === (stat === null)) asked = this.#others(asked)
    else if (!known && stat !== null && strange(key, stat)) othersWereAt(stat.mtimeMs)
    this.#room(this.#stats)
    this.#stats.set(this.#slot(key), { key, ...asked, stat: stat === null ? null : { ...stat } })
    this.#noteFolder(key, stat?.isDirectory === true, asked)
  }

  /** The store showed that there is something at `key`, without saying what: a file that was opened, a name that could not be made. */
  met (key: string): void { if (this.saw(key) === false) this.#others() }

  /** What came of a change at `key` says whether anything is there, and no more. */
  noted (key: string, there: boolean): void { this.#said.delete(fold(key)); this.#room(this.#said); this.#said.set(this.#slot(key), there) }

  /** All that was seen is old, and stays to be compared with; but what the store just said, asked for at `asked`, unless other news came meanwhile. */
  #others (asked = askedNow()): Asked {
    const last = asked.heard === outside
    othersWere()
    return last ? { at: asked.at, heard: outside } : asked
  }

  /** Whether anything was at `key` when the store last said, however long ago; undefined where it never did. */
  saw (key: string): boolean | undefined {
    const before = this.#stats.get(fold(key))
    if (before !== undefined && before.key === key) return before.stat !== null
    const folder = this.#lists.get(fold(parentKey(key)))
    return folder !== undefined && folder.key === parentKey(key) ? folder.names.has(nameOf(key)) : this.#said.get(fold(key))
  }

  /** Now, as what a handle's answers are dated by: when it was opened or last written. */
  date (): Asked { return askedNow() }

  /**
   * An open file answered of itself. That is its path's answer only as far back as the file was surely the path's, `since`,
   * and never over what the store has said of the path later.
   */
  fromHandle (key: string, stat: FileStat, since: Asked): void {
    const before = this.#stats.get(fold(key))
    if (since.heard !== outside || performance.now() - since.at >= LIFE_MS || (before !== undefined && before.at > since.at)) {
      // Not kept, and still a sign where it is unlike: told once, for the file may be one that has lost its name.
      if (before !== undefined && before.key === key && changed(before.stat, stat)) { this.#stats.delete(fold(key)); this.#others() }
      return
    }
    this.answered(key, stat)
    const taken = this.#stats.get(fold(key))
    if (taken !== undefined) this.#stats.set(this.#slot(key), { ...taken, ...since })
  }

  names (key: string): string[] | undefined {
    const held = this.#lists.get(fold(key))
    return this.#holds(held, key) ? [...held!.names] : undefined
  }

  /** How long ago what is said here of `key`, or of what is in it, was learnt, in ms. */
  age (key: string): number {
    const now = performance.now()
    const at = fold(key)
    const ages = [this.#lists.get(at), this.#stats.get(at), this.#lists.get(fold(parentKey(key)))].map((held) => held === undefined ? 0 : now - held.at)
    return Math.max(...ages.filter((age) => age < LIFE_MS))
  }

  /** What each name was said to be by the listing that is still held; a name made or removed since has none. */
  kinds (key: string): ReadonlyMap<string, DirectoryEntry> | undefined {
    const held = this.#lists.get(fold(key))
    return this.#holds(held, key) ? held!.kinds : undefined
  }

  listed (key: string, names: readonly string[], kinds?: ReadonlyMap<string, DirectoryEntry>, asked = askedNow()): void {
    this.#room(this.#lists)
    const own = new Set(names)
    const before = this.#lists.get(fold(key))
    const folded = new Map<string, number>()
    let unlike = before !== undefined && (before.names.size !== own.size || names.some((name) => !before.names.has(name)))
    for (const name of own) {
      const slot = fold(name)
      folded.set(slot, (folded.get(slot) ?? 0) + 1)
      // One that was looked for and not there.
      const path = key === '.' ? name : `${key}/${name}`
      const looked = this.#stats.get(key === '.' ? slot : `${fold(key)}/${slot}`)
      unlike ||= looked?.stat === null && looked.key === path
    }
    if (unlike) asked = this.#others(asked)
    this.#lists.set(this.#slot(key), { key, ...asked, names: own, folded, kinds: new Map(kinds) })
  }

  /** `key` was written: its size and time are not known. */
  written (key: string): void {
    namesTurn.over()
    this.#stats.delete(fold(key))
    this.#read.delete(fold(key))
    this.#said.delete(fold(key))
  }

  /** `key` has a name in its folder now, whose time has moved. */
  made (key: string): void {
    this.written(key)
    this.#stats.delete(fold(parentKey(key)))
    this.#relist(key, true)
    this.noted(key, true)
    this.#appeared(key)
    // What was not in it before may be in it now, and in a file it is ENOTDIR.
    const inside = [...this.#inside.get(fold(key)) ?? []]
    for (const slot of inside) {
      this.#stats.delete(slot)
      inside.push(...this.#inside.get(slot) ?? [])
    }
  }

  /** A folder just made holds nothing. */
  madeFolder (key: string): void {
    this.made(key)
    this.#noteFolder(key, true)
    this.listed(key, [])
  }

  /** The name `key` is gone. */
  gone (key: string): void {
    namesTurn.over()
    this.#stats.delete(fold(parentKey(key)))
    this.#relist(key, false)
    this.#lists.delete(fold(key))
    this.#folders.delete(fold(key))
    this.#stats.set(this.#slot(key), { ...this.#looked(key), stat: null })
  }

  /** What `key` lies in is there too, whatever was seen of it. */
  #appeared (key: string): void {
    for (let above = parentKey(key); above !== '.'; above = parentKey(above)) if (this.#stats.get(fold(above))?.stat === null) this.#stats.delete(fold(above))
  }

  /** Forgets `key`, what is inside it, and the folder it is in: a change that failed, or moved a whole tree. */
  forgetTree (key: string): void {
    namesTurn.over()
    const at = fold(key)
    const parent = fold(parentKey(key))
    const maps = [this.#stats, this.#lists, this.#read, this.#folders, this.#said]
    // As it goes, what is inside is added behind.
    const tree = [at]
    for (const slot of tree) {
      for (const map of maps) map.delete(slot)
      // The names at the top are in no folder but the site's root, which holds no `./` before them.
      if (slot !== '.') tree.push(...this.#inside.get(slot) ?? [])
      this.#inside.delete(slot)
    }
    this.#inside.get(parentKey(at))?.delete(at)
    for (const map of maps) if (map !== this.#folders) map.delete(parent)
    this.#appeared(key)
  }

  forgetAll (): void {
    namesTurn.over()
    this.#stats.clear()
    this.#lists.clear()
    this.#folders.clear()
    this.#read.clear()
    this.#said.clear()
    this.#inside.clear()
    this.#indexed = 0
  }
}

function changed (before: FileStat | null, now: FileStat | null): boolean {
  if (before === null || now === null) return before !== now
  return before.size !== now.size || before.mtimeMs !== now.mtimeMs || before.isDirectory !== now.isDirectory
}
