// A process's descriptors. An open file is shared by every descriptor that copies it, here and in children, and is
// released when the last one closes.
//
// The folders a program starts with are where its C library resolves every path from. A program starts with them at 3,
// 4 and 5, where a library that scans from 3 finds them. There their numbers stay theirs: a program may put a file of
// its own on one (`exec 3<file`), paths still go to the folder, and closing the file puts the folder back.
// A library that first asks for HIDDEN_FOLDERS has them moved out of the program's sight, to numbers from there on: no
// number below the limit is theirs then, as on Linux. A new program (`exec`, `posix_spawn`) starts at 3, 4 and 5 again.

import type { Descriptor, DescriptorTable, OpenFile, Preopen } from './types.js'
import { Gone } from './call.js'
import { E, fail } from './errno.js'
import { LIMITS } from './limits.js'
import { Positioned } from './vfs/positioned.js'
import type { SharedReads } from '../shared-reads.js'

/** The number a library asks for to have the folders out of sight, and the first of theirs then. */
export const HIDDEN_FOLDERS = 0x7fff0000
const FIRST_FOLDER = 3

const counts = new WeakMap<OpenFile, number>()

const stillHeld = new WeakMap<OpenFile, () => void>()

/** How many descriptors, and holds, keep `file` open. */
export function holdsOf (file: OpenFile): number {
  return counts.get(file) ?? 0
}

/** Runs `run` each time a hold on `file` is given back and others are left; undefined stops it. One listener a file. */
export function onStillHeld (file: OpenFile, run: (() => void) | undefined): void {
  if (run === undefined) stillHeld.delete(file)
  else stillHeld.set(file, run)
}

function retain (file: OpenFile): void {
  counts.set(file, (counts.get(file) ?? 0) + 1)
}

const releasing = new WeakMap<OpenFile, Array<() => void | Promise<void>>>()

/** Runs `run` when the last descriptor of `file` closes, after the calls under way on it and before the file is released:
 * the close is done when what it returns is. */
export function onReleased (file: OpenFile, run: () => void | Promise<void>): void {
  releasing.set(file, [...releasing.get(file) ?? [], run])
}

/** Runs `then` once the calls under way on `file` are done, at once where there are none: as on Linux, a call holds the file it was made on. */
function afterCalls (file: OpenFile, then: () => void | Promise<void>): void | Promise<void> {
  const calls = file.settled?.()
  return calls === undefined ? then() : calls.then(then)
}

/** Drops one reference; releases the file when it was the last. */
function drop (file: OpenFile): void | Promise<void> {
  const left = (counts.get(file) ?? 0) - 1
  if (left > 0) {
    counts.set(file, left)
    stillHeld.get(file)?.()
    return
  }
  counts.delete(file)
  return afterCalls(file, () => letGo(file))
}

function letGo (file: OpenFile): void | Promise<void> {
  const pending = (releasing.get(file) ?? []).map((run) => run()).filter((done) => done !== undefined)
  releasing.delete(file)
  return pending.length === 0 ? file.release() : Promise.all(pending).then(() => file.release())
}

/** Keeps a file alive while it travels between processes with no descriptor of its own; the returned function gives it back. */
export function holdFile (file: OpenFile): () => void | Promise<void> {
  retain(file)
  let held = true
  return () => {
    if (!held) return
    held = false
    return drop(file)
  }
}

/** Gives back a file that got no descriptor, unless another descriptor holds it (`/dev/stdin` and its kind). */
export function discardFile (file: OpenFile): void | Promise<void> {
  if (!counts.has(file)) return letGo(file)
}

function discard (file: OpenFile): void {
  const released = discardFile(file)
  if (released !== undefined) released.catch((error) => { console.error('orivon WASIX host: a file was not released', error) })
}

/** Opens both, or neither: a table with room for one or none leaves nothing behind. */
export async function addBoth (table: DescriptorTable, files: readonly [OpenFile, OpenFile], options: { readonly closeOnExec?: boolean } = {}): Promise<[number, number]> {
  let first: number
  try {
    first = table.add(files[0], options)
  } catch (error) {
    discard(files[1])
    throw error
  }
  try {
    return [first, table.add(files[1], options)]
  } catch (error) {
    await table.close(first)
    throw error
  }
}

export class Descriptors implements DescriptorTable {
  #closed = false
  readonly #entries = new Map<number, Descriptor>()
  /** Every number below it is taken, so that a program with thousands of open files gets the next one at once. */
  #taken = 0
  readonly #preopens = new Map<number, Preopen>()
  onClosed: DescriptorTable['onClosed'] = undefined
  limit: number = LIMITS.descriptors
  reads: SharedReads | undefined

  get preopens (): ReadonlyMap<number, Preopen> {
    return this.#preopens
  }

  get (fd: number): Descriptor | undefined {
    return this.#entries.get(fd) ?? this.#hidden(fd)
  }

  need (fd: number): Descriptor {
    const found = this.get(fd)
    if (found === undefined) throw fail(E.BADF)
    return found
  }

  /** A folder out of sight, which paths name but which is no descriptor: it is not in `entries` and cannot be closed. */
  #hidden (fd: number): Descriptor | undefined {
    if (fd < HIDDEN_FOLDERS) return undefined
    const preopen = this.#preopens.get(fd)
    return preopen === undefined ? undefined : { file: preopen.file, closeOnExec: false, preopenName: preopen.name }
  }

  hideFolders (): void {
    this.#numberFolders(HIDDEN_FOLDERS)
  }

  /** Numbers the folders from `first` on, and gives up or takes the descriptors the old and new numbers are. */
  #numberFolders (first: number): void {
    const folders = [...this.#preopens]
    if (folders.length === 0 || folders[0]![0] === first) return
    this.#preopens.clear()
    folders.forEach(([old, preopen], index) => {
      // A file the program or its parent put on the number stays.
      if (this.#entries.get(old)?.preopenName !== undefined) {
        this.#entries.delete(old)
        this.#taken = Math.min(this.#taken, old)
        void drop(preopen.file)
      }
      const fd = first + index
      this.#preopens.set(fd, preopen)
      if (first < HIDDEN_FOLDERS && !this.#entries.has(fd)) this.#put(fd, preopen.file, false)
    })
  }

  checkRoom (): void {
    let fd = this.#taken
    while (this.#entries.has(fd)) fd++
    if (fd >= this.limit) throw fail(E.MFILE)
  }

  add (file: OpenFile, options: { readonly closeOnExec?: boolean, readonly minimum?: number, readonly preopenName?: string } = {}): number {
    const minimum = Math.max(0, options.minimum ?? 0)
    let fd = Math.max(minimum, this.#taken)
    while (this.#entries.has(fd)) fd++
    if (minimum <= this.#taken) this.#taken = fd
    // As on Linux, no new number reaches the limit: a program may size a table by it.
    if (this.#closed || fd >= this.limit) {
      discard(file)
      throw this.#closed ? new Gone() : fail(E.MFILE)
    }
    if (options.preopenName !== undefined) {
      retain(file)
      this.#preopens.set(fd, { name: options.preopenName, file })
    }
    this.#put(fd, file, options.closeOnExec ?? false)
    return fd
  }

  async set (fd: number, file: OpenFile, options: { readonly closeOnExec?: boolean } = {}): Promise<void> {
    if (fd < 0 || fd >= this.limit) throw fail(E.BADF)
    if (this.#closed) {
      discard(file)
      throw new Gone()
    }
    const old = this.#entries.get(fd)
    this.#put(fd, file, options.closeOnExec ?? false)
    if (old !== undefined) await this.#gone(old)
  }

  /** A descriptor that is no longer in the table. */
  #gone (entry: Descriptor): void | Promise<void> {
    this.onClosed?.(this, entry.file)
    return drop(entry.file)
  }

  #put (fd: number, file: OpenFile, closeOnExec: boolean): void {
    retain(file)
    // The folder itself, put back on its number, is the program's preopen again.
    const preopen = this.#preopens.get(fd)
    // It says close-on-exec, so that a program looking for numbers it would hand a child finds none it did not open;
    // across exec it is put back all the same.
    this.#entries.set(fd, preopen?.file === file ? { file, closeOnExec: true, preopenName: preopen.name } : { file, closeOnExec })
    this.#share(fd, file)
  }

  /** Says what the program's threads may do with `fd` by themselves. */
  #share (fd: number, file: OpenFile): void {
    const { reads } = this
    if (reads === undefined) return
    if (file.placeIn !== undefined) reads.putPlace(fd, file.placeIn(reads))
    else reads.put(fd, reads.ships && file instanceof Positioned ? file.sharedIn(reads) : undefined)
  }

  /** What is in the table is told in `reads`, and what comes into it. */
  tellIn (reads: SharedReads): void {
    this.reads = reads
    for (const [fd, { file, rights }] of this.#entries) if (rights === undefined) this.#share(fd, file)
  }

  /** Frees `fd`, or gives it back to the folder the program started with there. */
  #vacate (fd: number): void {
    this.#entries.delete(fd)
    this.#taken = Math.min(this.#taken, fd)
    this.reads?.put(fd, undefined)
    const preopen = this.#preopens.get(fd)
    if (preopen !== undefined) this.#put(fd, preopen.file, false)
  }

  shareAll (node: object): void {
    if (this.reads === undefined) return
    for (const [fd, { file }] of this.#entries) if (file instanceof Positioned && file.node === node) this.reads.put(fd, file.sharedIn(this.reads))
  }

  close (fd: number): void | Promise<void> {
    const entry = this.#entries.get(fd)
    if (entry === undefined) throw fail(E.BADF)
    this.#vacate(fd)
    return this.#gone(entry)
  }

  async move (from: number, to: number): Promise<void> {
    const entry = this.#entries.get(from)
    if (entry === undefined) throw fail(E.BADF)
    if (to < 0 || to >= this.limit) throw fail(E.BADF)
    if (from === to) return
    const old = this.#entries.get(to)
    const { preopenName: _, ...moved } = entry
    this.#vacate(from)
    this.#entries.set(to, moved)
    if (moved.rights === undefined) this.#share(to, moved.file)
    else this.reads?.put(to, undefined)
    if (old !== undefined) await this.#gone(old)
  }

  copy (): DescriptorTable {
    const table = new Descriptors()
    table.onClosed = this.onClosed
    table.limit = this.limit
    for (const [fd, entry] of this.#entries) {
      retain(entry.file)
      table.#entries.set(fd, { ...entry })
    }
    for (const [fd, preopen] of this.#preopens) {
      retain(preopen.file)
      table.#preopens.set(fd, preopen)
    }
    return table
  }

  async closeAll (): Promise<void> {
    this.#closed = true
    this.reads?.end()
    // Forgotten first, so that closing does not put a folder back.
    const folders = [...this.#preopens.values()]
    this.#preopens.clear()
    const released = folders.map(({ file }) => drop(file))
    await Promise.allSettled([...released, this.#closeWhere(() => true)])
  }

  async closeForExec (): Promise<void> {
    await this.#closeWhere((entry) => entry.closeOnExec)
    // The new program's library may be one that scans from 3.
    this.#numberFolders(FIRST_FOLDER)
  }

  async #closeWhere (chosen: (entry: Descriptor) => boolean): Promise<void> {
    const released: Array<void | Promise<void>> = []
    for (const [fd, entry] of [...this.#entries]) {
      if (!chosen(entry)) continue
      this.#vacate(fd)
      // The program's threads are gone, and a lock it holds covers what they were still writing.
      released.push(afterCalls(entry.file, () => this.#gone(entry)))
    }
    await Promise.allSettled(released)
  }

  entries (): Iterable<readonly [number, Descriptor]> {
    return this.#entries.entries()
  }
}
