// What a realm has lately seen of the site's files: what is at a path, and the names in a folder. An orivon.fs call that
// names a path costs one of the site's calls, so what was just looked at, listed or made is not asked again while nothing
// from outside has reached a program (fresh.ts), no notice of a change has come (fs/notices.ts) and it is under
// LIFE_MS old. A person's own file manager tells nobody, so that life is all that bounds how late its changes are seen.

import type { FileStat } from '../../../../contracts/handles.js'
import type { DirectoryEntry } from '../browser-members.js'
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
/** Rises with it, and where the store shows that somebody else changes the site's files. */
let told = 0
export function heardOutside (): void { outside++; told++ }
export function news (): void { told++ }
export const newsSoFar = (): number => told

/** Rises when another realm says that it changed the site's files or links. */
let elsewhere = 0
export function heardChange (): void { elsewhere++; told++ }
export const changesHeard = (): number => elsewhere

interface Looked { readonly key: string, readonly at: number, readonly heard: number }
interface Stat extends Looked { readonly stat: FileStat | null }
interface Listing extends Looked { readonly names: Set<string>, readonly kinds: Map<string, DirectoryEntry> }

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

  bytes (key: string): Uint8Array | undefined {
    const held = this.#read.get(fold(key))
    return this.#holds(held, key) ? held!.data.slice() : undefined
  }

  read (key: string, data: Uint8Array): void {
    this.#read.set(fold(key), { ...this.#looked(key), data: data.slice() })
  }
  #holds (entry: Looked | undefined, key: string, life = LIFE_MS): boolean {
    return entry !== undefined && entry.key === key && entry.heard === outside && performance.now() - entry.at < life
  }

  #looked (key: string): Looked {
    return { key, at: performance.now(), heard: outside }
  }

  #room (map: Map<string, unknown>): void {
    if (map.size >= LIMITS.seenPaths) map.clear()
  }

  /** What is at `key`: null for nothing, undefined where it has to be asked. */
  stat (key: string): FileStat | null | undefined {
    const held = this.#stats.get(fold(key))
    const empty = held?.stat?.isFile === true && held.stat.size === 0
    if (this.#holds(held, key, empty ? LINK_LIFE_MS : LIFE_MS)) return held!.stat === null ? null : { ...held!.stat! }
    const folder = this.#lists.get(fold(parentKey(key)))
    if (key === '.' || !this.#holds(folder, parentKey(key))) return undefined
    const name = fold(nameOf(key))
    return [...folder!.names].some((each) => fold(each) === name) ? undefined : null
  }

  /** Whether `key` was seen to be a folder, whatever its times are by now. */
  isFolder (key: string): boolean {
    return this.#holds(this.#folders.get(fold(key)), key)
  }

  #noteFolder (key: string, is: boolean): void {
    if (!is) { this.#folders.delete(fold(key)); return }
    this.#room(this.#folders)
    this.#folders.set(fold(key), this.#looked(key))
  }

  /** The store answered. An answer unlike an older one is a change from outside, which makes all else old too. */
  answered (key: string, stat: FileStat | null): void {
    const before = this.#stats.get(fold(key))
    if (before !== undefined && before.key === key && changed(before.stat, stat)) { this.forgetAll(); news() }
    this.#room(this.#stats)
    this.#stats.set(fold(key), { ...this.#looked(key), stat: stat === null ? null : { ...stat } })
    this.#noteFolder(key, stat?.isDirectory === true)
  }

  /** Now, as what a handle's answers are dated by: when it was opened or last written. */
  date (): { readonly at: number, readonly heard: number } {
    return { at: performance.now(), heard: outside }
  }

  /**
   * An open file answered of itself. That is its path's answer only as far back as the file was surely the path's, `since`,
   * and never over what the store has said of the path later.
   */
  fromHandle (key: string, stat: FileStat, since: { readonly at: number, readonly heard: number }): void {
    const before = this.#stats.get(fold(key))
    if (since.heard !== outside || performance.now() - since.at >= LIFE_MS || (before !== undefined && before.at > since.at)) return
    this.answered(key, stat)
    const taken = this.#stats.get(fold(key))
    if (taken !== undefined) this.#stats.set(fold(key), { ...taken, ...since })
  }

  names (key: string): string[] | undefined {
    const held = this.#lists.get(fold(key))
    return this.#holds(held, key) ? [...held!.names] : undefined
  }

  /** What each name was said to be by the listing that is still held; a name made or removed since has none. */
  kinds (key: string): ReadonlyMap<string, DirectoryEntry> | undefined {
    const held = this.#lists.get(fold(key))
    return this.#holds(held, key) ? held!.kinds : undefined
  }

  listed (key: string, names: readonly string[], kinds?: ReadonlyMap<string, DirectoryEntry>): void {
    this.#room(this.#lists)
    const before = this.#lists.get(fold(key))
    if (before !== undefined && (before.names.size !== names.length || names.some((name) => !before.names.has(name)))) news()
    this.#lists.set(fold(key), { ...this.#looked(key), names: new Set(names), kinds: new Map(kinds) })
  }

  /** `key` was written: its size and time are not known. */
  written (key: string): void {
    this.#stats.delete(fold(key))
    this.#read.delete(fold(key))
  }

  /** `key` has a name in its folder now, whose time has moved. */
  made (key: string): void {
    this.written(key)
    this.#stats.delete(fold(parentKey(key)))
    this.#lists.get(fold(parentKey(key)))?.names.add(nameOf(key))
    this.#lists.get(fold(parentKey(key)))?.kinds.delete(nameOf(key))
  }

  /** A folder just made holds nothing. */
  madeFolder (key: string): void {
    this.made(key)
    this.#noteFolder(key, true)
    this.listed(key, [])
  }

  /** The name `key` is gone. */
  gone (key: string): void {
    this.#stats.delete(fold(parentKey(key)))
    this.#lists.get(fold(parentKey(key)))?.names.delete(nameOf(key))
    this.#lists.get(fold(parentKey(key)))?.kinds.delete(nameOf(key))
    this.#lists.delete(fold(key))
    this.#folders.delete(fold(key))
    this.#stats.set(fold(key), { ...this.#looked(key), stat: null })
  }

  /** Forgets `key`, what is inside it, and the folder it is in: a change that failed, or moved a whole tree. */
  forgetTree (key: string): void {
    const at = fold(key)
    for (const map of [this.#stats, this.#lists, this.#read, this.#folders]) {
      for (const slot of map.keys()) if (slot === at || slot.startsWith(`${at}/`)) map.delete(slot)
      if (map !== this.#folders) map.delete(fold(parentKey(key)))
    }
  }

  forgetAll (): void {
    this.#stats.clear()
    this.#lists.clear()
    this.#folders.clear()
    this.#read.clear()
  }
}

function changed (before: FileStat | null, now: FileStat | null): boolean {
  if (before === null || now === null) return before !== now
  return before.size !== now.size || before.mtimeMs !== now.mtimeMs || before.isDirectory !== now.isDirectory
}
