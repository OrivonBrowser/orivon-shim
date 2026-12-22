// A process's descriptors. An open file is shared by every descriptor that copies it, here and in children, and is
// released when the last one closes.
//
// The numbers of the folders a program starts with stay theirs: the C library keeps a table of them and resolves every
// path against one. A program may put a file of its own there (`exec 3<file`): the number holds that file, paths still
// go to the folder, and closing the file puts the folder back, so no new file is ever given the number.

import type { Descriptor, DescriptorTable, OpenFile, Preopen } from './types.js'
import { Gone } from './call.js'
import { E, fail } from './errno.js'
import { LIMITS } from './limits.js'

const counts = new WeakMap<OpenFile, number>()

function retain (file: OpenFile): void {
  counts.set(file, (counts.get(file) ?? 0) + 1)
}

/** Drops one reference; releases the file when it was the last. */
function drop (file: OpenFile): void | Promise<void> {
  const left = (counts.get(file) ?? 0) - 1
  if (left > 0) { counts.set(file, left); return }
  counts.delete(file)
  return file.release()
}

/** Gives back a file that got no descriptor, unless another descriptor holds it (`/dev/stdin` and its kind). */
function discard (file: OpenFile): void {
  if (counts.has(file)) return
  const released = file.release()
  if (released !== undefined) released.catch((error) => { console.error('orivon WASIX host: a file was not released', error) })
}

export class Descriptors implements DescriptorTable {
  #closed = false
  readonly #entries = new Map<number, Descriptor>()
  readonly #preopens = new Map<number, Preopen>()

  get preopens (): ReadonlyMap<number, Preopen> {
    return this.#preopens
  }

  get (fd: number): Descriptor | undefined {
    return this.#entries.get(fd)
  }

  need (fd: number): Descriptor {
    const found = this.#entries.get(fd)
    if (found === undefined) throw fail(E.BADF)
    return found
  }

  add (file: OpenFile, options: { readonly closeOnExec?: boolean, readonly minimum?: number, readonly preopenName?: string } = {}): number {
    let fd = Math.max(0, options.minimum ?? 0)
    while (this.#entries.has(fd)) fd++
    if (this.#closed || fd >= LIMITS.descriptors) {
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
    if (fd < 0 || fd >= LIMITS.descriptors) throw fail(E.BADF)
    if (this.#closed) {
      discard(file)
      throw new Gone()
    }
    const old = this.#entries.get(fd)
    this.#put(fd, file, options.closeOnExec ?? false)
    if (old !== undefined) await drop(old.file)
  }

  #put (fd: number, file: OpenFile, closeOnExec: boolean): void {
    retain(file)
    // The folder itself, put back on its number, is the program's preopen again.
    const preopen = this.#preopens.get(fd)
    this.#entries.set(fd, { file, closeOnExec, ...(preopen?.file === file ? { preopenName: preopen.name } : {}) })
  }

  /** Frees `fd`, or gives it back to the folder the program started with there. */
  #vacate (fd: number): void {
    this.#entries.delete(fd)
    const preopen = this.#preopens.get(fd)
    if (preopen !== undefined) this.#put(fd, preopen.file, false)
  }

  async close (fd: number): Promise<void> {
    const entry = this.need(fd)
    this.#vacate(fd)
    await drop(entry.file)
  }

  async move (from: number, to: number): Promise<void> {
    const entry = this.need(from)
    if (to < 0 || to >= LIMITS.descriptors) throw fail(E.BADF)
    if (from === to) return
    const old = this.#entries.get(to)
    const { preopenName: _, ...moved } = entry
    this.#vacate(from)
    this.#entries.set(to, moved)
    if (old !== undefined) await drop(old.file)
  }

  copy (): DescriptorTable {
    const table = new Descriptors()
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
    // Forgotten first, so that closing does not put a folder back.
    const folders = [...this.#preopens.values()]
    this.#preopens.clear()
    const released = folders.map(({ file }) => drop(file))
    await Promise.allSettled([...released, this.#closeWhere(() => true)])
  }

  async closeForExec (): Promise<void> {
    await this.#closeWhere((entry) => entry.closeOnExec)
  }

  async #closeWhere (chosen: (entry: Descriptor) => boolean): Promise<void> {
    const released: Array<void | Promise<void>> = []
    for (const [fd, entry] of [...this.#entries]) {
      if (!chosen(entry)) continue
      this.#vacate(fd)
      released.push(drop(entry.file))
    }
    await Promise.allSettled(released)
  }

  entries (): Iterable<readonly [number, Descriptor]> {
    return this.#entries.entries()
  }
}
