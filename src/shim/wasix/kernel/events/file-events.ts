// What the file system tells of the changes made through it, and whoever watches: inotify's watches and `F_NOTIFY`. A
// file or folder that is watched or open has one record here, which follows it when it is renamed and keeps its watches
// while an open file holds it after its name is gone. A path is named by the store it is in and its key there, so that
// every spelling of it is one record.

import { isUnnamed } from '../../../fs/shim-folders.js'
import { onReleased } from '../descriptors.js'
import type { OpenFile } from '../types.js'
import { type Inotify, type Watch } from './inotify.js'
import { EVENTS, IN } from './masks.js'

interface Entry {
  /** Where it is, or was last when its name is gone. */
  path: string
  linked: boolean
  isDirectory: boolean
  readonly watches: Set<Watch>
  opens: number
}

/** A listener of one folder that is no inotify watch. */
export type FolderListener = (mask: number) => void

const parentOf = (path: string): string | undefined => path.lastIndexOf('/') < 0 ? undefined : path.slice(0, path.lastIndexOf('/'))
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
const under = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`)

export class FileEvents {
  readonly #entries = new Map<string, Entry>()
  readonly #open = new Map<OpenFile, { entry: Entry, readonly written: boolean, readonly silent: boolean, /** Opened with no name, which it has kept for the folder's watches: they hear nothing of it. */ readonly nameless: boolean }>()
  readonly #folders = new Map<string, Set<FolderListener>>()
  #watches = 0
  #cookie = 0
  /** Asked when the first watch is made, so that changes made outside the family are heard; returns what stops it. */
  onFirstWatch: (() => (() => void) | undefined) | undefined
  #stopListening: (() => void) | undefined
  /** Hears of each open, for the leases. */
  onOpen: ((file: OpenFile, path: string, written: boolean) => void) | undefined

  /** Set once something has asked to be told of reads (`IN_ACCESS`, `F_NOTIFY`), and what is told of it then: threads that read by themselves tell nobody. */
  readsWatched = false
  onReadsWatched: (() => void) | undefined

  #watchesReads (): void {
    if (this.readsWatched) return
    this.readsWatched = true
    this.onReadsWatched?.()
  }

  /** True while something watches: what would cost a call to the store is asked only then. */
  get watching (): boolean {
    return this.#watches > 0 || this.#folders.size > 0
  }

  #entry (path: string, isDirectory: boolean): Entry {
    let entry = this.#entries.get(path)
    if (entry === undefined) this.#entries.set(path, entry = { path, linked: true, isDirectory, watches: new Set(), opens: 0 })
    entry.isDirectory = isDirectory
    return entry
  }

  #forget (entry: Entry): void {
    if (entry.opens === 0 && entry.watches.size === 0 && this.#entries.get(entry.path) === entry) this.#entries.delete(entry.path)
  }

  // ---- Watches ------------------------------------------------------------------------------------------------------

  watch (instance: Inotify, path: string, isDirectory: boolean, mask: number): { wd: number, added: boolean } | 'exists' {
    if ((mask & IN.ACCESS) !== 0) this.#watchesReads()
    const entry = this.#entry(path, isDirectory)
    for (const watch of entry.watches) {
      if (watch.owner !== instance) continue
      if ((mask & IN.MASK_CREATE) !== 0) return 'exists'
      watch.mask = (mask & IN.MASK_ADD) !== 0 ? (watch.mask | mask) >>> 0 : mask >>> 0
      return { wd: watch.wd, added: false }
    }
    const watch: Watch = {
      owner: instance,
      wd: instance.nextWd(),
      mask: mask >>> 0,
      path: () => entry.path,
      detach: () => {
        if (!entry.watches.delete(watch)) return
        this.#watches--
        this.#forget(entry)
        this.#quiet()
      }
    }
    entry.watches.add(watch)
    instance.watches.set(watch.wd, watch)
    if (this.#watches++ === 0) this.#stopListening ??= this.onFirstWatch?.()
    return { wd: watch.wd, added: true }
  }

  #quiet (): void {
    if (this.#watches > 0) return
    this.#stopListening?.()
    this.#stopListening = undefined
  }

  folder (path: string, listener: FolderListener): () => void {
    this.#watchesReads()
    let listeners = this.#folders.get(path)
    if (listeners === undefined) this.#folders.set(path, listeners = new Set())
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.#folders.delete(path)
    }
  }

  // ---- Telling ------------------------------------------------------------------------------------------------------

  #tell (watch: Watch, mask: number, cookie: number, name: string): void {
    if ((watch.mask & mask & EVENTS) === 0) return
    watch.owner.queue(watch.wd, mask, cookie, name)
    if ((watch.mask & IN.ONESHOT) !== 0) watch.owner.drop(watch)
  }

  /** An event of the folder at `path` about the name in it. */
  #tellFolder (path: string, mask: number, cookie: number, name: string, unlinked = false): void {
    for (const listener of this.#folders.get(path) ?? []) listener(mask)
    for (const watch of [...this.#entries.get(path)?.watches ?? []]) {
      if (unlinked && (watch.mask & IN.EXCL_UNLINK) !== 0) continue
      this.#tell(watch, mask, cookie, name)
    }
  }

  /** An event of a file or folder itself: its folder hears it with the name, then its own watches without. */
  #touch (entry: Entry, mask: number, nameless = false): void {
    const bits = entry.isDirectory ? mask | IN.ISDIR : mask
    const parent = parentOf(entry.path)
    if (parent !== undefined && !nameless) this.#tellFolder(parent, bits, 0, nameOf(entry.path), !entry.linked)
    for (const watch of [...entry.watches]) this.#tell(watch, bits, 0, '')
  }

  #at (path: string, isDirectory: boolean): Entry {
    return this.#entries.get(path) ?? { path, linked: true, isDirectory, watches: new Set(), opens: 0 }
  }

  /** ACCESS, MODIFY or ATTRIB of what is at `path`. */
  happened (path: string, isDirectory: boolean, mask: number): void {
    if (this.watching) this.#touch(this.#at(path, isDirectory), mask)
  }

  /** ATTRIB of the file alone: its folder does not hear of a new link count. */
  linked (path: string): void {
    for (const watch of [...this.#entries.get(path)?.watches ?? []]) this.#tell(watch, IN.ATTRIB, 0, '')
  }

  created (path: string, isDirectory: boolean): void {
    if (isUnnamed(path)) return
    const parent = parentOf(path)
    if (this.watching && parent !== undefined) this.#tellFolder(parent, isDirectory ? IN.CREATE | IN.ISDIR : IN.CREATE, 0, nameOf(path))
  }

  #gone (entry: Entry): void {
    for (const watch of [...entry.watches]) {
      this.#tell(watch, IN.DELETE_SELF, 0, '')
      watch.owner.drop(watch)
    }
  }

  /** The name at `path` is gone. `linksLeft`: the file has other names still. */
  removed (path: string, isDirectory: boolean, linksLeft = false): void {
    const entry = this.#entries.get(path)
    const bit = isDirectory ? IN.ISDIR : 0
    const parent = parentOf(path)
    if (entry !== undefined && !isDirectory) for (const watch of [...entry.watches]) this.#tell(watch, IN.ATTRIB, 0, '')
    if (entry !== undefined && !linksLeft) {
      this.#entries.delete(path)
      entry.linked = false
    }
    // What nothing holds open is gone before its folder is told, as Linux orders them.
    if (entry !== undefined && !linksLeft && (isDirectory || entry.opens === 0)) this.#gone(entry)
    if (parent !== undefined && !isUnnamed(path)) this.#tellFolder(parent, IN.DELETE | bit, 0, nameOf(path))
  }

  /** `from` is now `to`; `replaced` when there was something at `to`. */
  moved (from: string, to: string, isDirectory: boolean, replaced: boolean): void {
    const entry = this.#entries.get(from)
    const target = this.#entries.get(to)
    const bit = isDirectory ? IN.ISDIR : 0
    const cookie = ++this.#cookie
    // A file that had no name until now is a new one to its folder.
    const fromParent = isUnnamed(from) ? undefined : parentOf(from)
    const toParent = parentOf(to)
    if (fromParent !== undefined) this.#tellFolder(fromParent, IN.MOVED_FROM | bit, cookie, nameOf(from))
    if (toParent !== undefined) this.#tellFolder(toParent, (isUnnamed(from) ? IN.CREATE : IN.MOVED_TO) | bit, isUnnamed(from) ? 0 : cookie, nameOf(to))
    if (replaced && target !== undefined) {
      this.#entries.delete(to)
      target.linked = false
      if (!target.isDirectory) for (const watch of [...target.watches]) this.#tell(watch, IN.ATTRIB, 0, '')
      if (target.isDirectory || target.opens === 0) this.#gone(target)
    }
    for (const [path, inside] of [...this.#entries]) {
      if (!under(path, from)) continue
      this.#entries.delete(path)
      inside.path = `${to}${path.slice(from.length)}`
      this.#entries.set(inside.path, inside)
    }
    if (entry !== undefined && !isUnnamed(from)) for (const watch of [...entry.watches]) this.#tell(watch, IN.MOVE_SELF, 0, '')
  }

  // ---- Open files ---------------------------------------------------------------------------------------------------

  /** `file` was opened at `path`; what it reads, writes and its close are told of from here on. `silent`: no program opened it, and neither that nor its close is told. */
  opened (file: OpenFile, path: string, isDirectory: boolean, written: boolean, silent = false): void {
    if (this.#open.has(file)) return
    const entry = this.#entry(path, isDirectory)
    entry.opens++
    this.#open.set(file, { entry, written, silent, nameless: isUnnamed(path) })
    onReleased(file, () => { this.#closed(file) })
    this.onOpen?.(file, entry.path, written)
    if (this.watching && !silent) this.#touch(entry, IN.OPEN, isUnnamed(path))
  }

  /** The other open files of what `file` is open on. */
  openOn (file: OpenFile): Array<{ readonly written: boolean }> {
    const own = this.#open.get(file)
    return own === undefined ? [] : [...this.#open].flatMap(([other, open]) => other !== file && open.entry === own.entry ? [open] : [])
  }

  /** Whether the file whose record is `node` is open to be written. */
  writes (node: object): boolean {
    for (const [file, { written }] of this.#open) if (written && (file as OpenFile & { readonly node?: object }).node === node) return true
    return false
  }

  /** ACCESS or MODIFY through an open file. */
  used (file: OpenFile, mask: number): void {
    if (!this.watching) return
    const open = this.#open.get(file)
    if (open !== undefined) this.#touch(open.entry, mask, open.nameless)
  }

  /** Answers where what `file` is open on is now, renames followed; undefined where it was not told of. */
  follow (file: OpenFile): (() => string) | undefined {
    const entry = this.#open.get(file)?.entry
    return entry === undefined ? undefined : () => entry.path
  }

  pathOf (file: OpenFile): string | undefined {
    return this.#open.get(file)?.entry.path
  }

  #closed (file: OpenFile): void {
    const open = this.#open.get(file)
    if (open === undefined) return
    this.#open.delete(file)
    const { entry, written, silent, nameless } = open
    if (this.watching && !silent) this.#touch(entry, written ? IN.CLOSE_WRITE : IN.CLOSE_NOWRITE, nameless)
    entry.opens--
    if (!entry.linked && entry.opens === 0) this.#gone(entry)
    this.#forget(entry)
  }

  /**
   * A change another part of the site made: `rename` is a name that came or went, `change` new content, `attrib` a mode, a date or an attribute. `there` is what
   * is at the path now. A writer outside is not seen to open and close, so new content is told as written and closed.
   */
  outside (path: string, kind: 'rename' | 'change' | 'attrib', there: { readonly isDirectory: boolean } | undefined): void {
    if (there === undefined) {
      if (kind === 'rename') this.removed(path, this.#entries.get(path)?.isDirectory === true)
      return
    }
    if (kind === 'rename') this.created(path, there.isDirectory)
    else if (kind === 'attrib') this.happened(path, there.isDirectory, IN.ATTRIB)
    else if (!there.isDirectory) {
      this.happened(path, false, IN.MODIFY)
      this.happened(path, false, IN.CLOSE_WRITE)
    }
  }
}
