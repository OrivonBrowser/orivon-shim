// A process's descriptors. An open file is shared by every descriptor that copies it, here and in children, and is
// released when the last one closes.

import type { Descriptor, DescriptorTable, OpenFile } from './types.js'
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

export class Descriptors implements DescriptorTable {
  readonly #entries = new Map<number, Descriptor>()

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
    if (fd >= LIMITS.descriptors) throw fail(E.MFILE)
    this.#put(fd, file, options.closeOnExec ?? false, options.preopenName)
    return fd
  }

  async set (fd: number, file: OpenFile, options: { readonly closeOnExec?: boolean } = {}): Promise<void> {
    if (fd < 0 || fd >= LIMITS.descriptors) throw fail(E.BADF)
    const old = this.#entries.get(fd)
    this.#put(fd, file, options.closeOnExec ?? false, undefined)
    if (old !== undefined) await drop(old.file)
  }

  #put (fd: number, file: OpenFile, closeOnExec: boolean, preopenName: string | undefined): void {
    retain(file)
    this.#entries.set(fd, { file, closeOnExec, ...(preopenName === undefined ? {} : { preopenName }) })
  }

  async close (fd: number): Promise<void> {
    const entry = this.need(fd)
    this.#entries.delete(fd)
    await drop(entry.file)
  }

  async move (from: number, to: number): Promise<void> {
    const entry = this.need(from)
    if (to < 0 || to >= LIMITS.descriptors) throw fail(E.BADF)
    if (from === to) return
    const old = this.#entries.get(to)
    this.#entries.delete(from)
    this.#entries.set(to, entry)
    if (old !== undefined) await drop(old.file)
  }

  copy (): DescriptorTable {
    const table = new Descriptors()
    for (const [fd, entry] of this.#entries) {
      retain(entry.file)
      table.#entries.set(fd, { ...entry })
    }
    return table
  }

  async closeAll (): Promise<void> {
    await this.#closeWhere(() => true)
  }

  async closeForExec (): Promise<void> {
    await this.#closeWhere((entry) => entry.closeOnExec)
  }

  async #closeWhere (chosen: (entry: Descriptor) => boolean): Promise<void> {
    const released: Array<void | Promise<void>> = []
    for (const [fd, entry] of [...this.#entries]) {
      if (!chosen(entry)) continue
      this.#entries.delete(fd)
      released.push(drop(entry.file))
    }
    await Promise.allSettled(released)
  }

  entries (): Iterable<readonly [number, Descriptor]> {
    return this.#entries.entries()
  }
}
