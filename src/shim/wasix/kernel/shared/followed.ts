// The files a program without the arena maps shared, as its C library tells of them: the library places a mapping in the
// program's own memory and says where, and here the file is read into it, what is stored in it reaches the file, and what
// others write to the file reaches it. The library writes nothing back itself and holds no descriptor.
//
// The calls, made with the library's lock held, so that one program's come one after another:
//  - 10025 (address, length, fd, offset, prot, again): zeroed pages are now a mapping of the file. With `again`, they are
//    one already and the program mapped the same range once more, through this descriptor: it may be writable now.
//  - 10026 (address, length, to, new length, offset): zeroed pages at `to` get what the mapping holds and more of its file
//    behind it, or it grows where it is. The pages it had are given back by a call of their own. An offset of 0 or more puts
//    that part of the file there instead (`remap_file_pages`).
//  - 10027 (address, length): the pages are given back once this answers.
//  - 10028 (address, length): `msync`.
//  - 10029 (address, length, prot): `mprotect`.
//
// What is stored is in the file for every read and before every change by the family, once a second for whoever is not of
// it, and when the program ends, however it does. Another copy of the same bytes gets it at those moments, not at once.

import { Gone } from '../call.js'
import { E } from '../errno.js'
import type { GuestMemory } from '../../../wasi/memory.js'
import type { Call, Kernel, Process } from '../types.js'
import type { Mappable } from '../vfs/mapped.js'
import { Positioned } from '../vfs/positioned.js'
import { giveSeen, ownerOf, takeSeen } from './copies-of.js'
import { Copy, filled, type Place } from './copy.js'
import { mappingsFor, writeBackMs } from './mappings.js'

/** How many times what a pass took goes by, at least, before the next. */
const REST = 20
/** The unit `mprotect` works in. */
const SMALL = 4096
const PROT_WRITE = 2

export class Followed {
  readonly #kernel: Kernel
  readonly #process: Process
  #copies: Copy[] = []
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor (kernel: Kernel, process: Process) {
    this.#kernel = kernel
    this.#process = process
    process.cleanups.add(() => {
      clearTimeout(this.#timer)
      if (process.followed === this) process.followed = undefined
      // A thread that has yet to stop may still store.
      for (const copy of this.#copies.splice(0)) kernel.whenStopped(process, () => { void mappingsFor(kernel).track(this.#drop(copy)) })
    })
  }

  async #drop (copy: Copy): Promise<void> {
    giveSeen(this.#kernel, copy)
    await copy.forget(copy.write())
  }

  #tick (delay: number): void {
    if (this.#timer !== undefined || this.#copies.length === 0) return
    this.#timer = setTimeout(() => {
      void (async () => {
        const began = performance.now()
        for (const copy of [...this.#copies]) await copy.flush(0, Infinity, true).catch((error: unknown) => { console.error('orivon WASIX host: a mapped file was not written back', error) })
        this.#timer = undefined
        if (this.#process.followed === this) this.#tick(Math.max(writeBackMs(this.#kernel), REST * (performance.now() - began)))
      })()
    }, delay)
  }

  /** The program ended meanwhile: its cleanup has passed already. */
  get #over (): boolean { return this.#process.status !== undefined || this.#process.followed !== this }

  async #add (place: Place): Promise<void> {
    const copy = new Copy(place, takeSeen(this.#kernel, place.length))
    this.#copies.push(copy)
    try {
      await filled(copy, 0, place.length)
    } catch (error) {
      if (this.#copies.includes(copy)) this.#remove(copy, copy.forget(Promise.resolve()))
      throw error
    }
    if (this.#over) throw new Gone()
    if (place.write) this.#tick(writeBackMs(this.#kernel))
  }

  #remove (copy: Copy, gone: Promise<void>): void {
    giveSeen(this.#kernel, copy)
    this.#copies = this.#copies.filter((one) => one !== copy)
    // Not waited for: closing waits for the calls under way.
    mappingsFor(this.#kernel).track(gone)
  }

  async map (call: Call, address: number, length: number, fd: number, offset: number, prot: number, again: boolean): Promise<number> {
    const { file } = call.fds.need(fd)
    // What has no bytes of its own to share stays the library's.
    if (!(file instanceof Positioned) || file.node === undefined) return -E.NOSYS
    const write = (prot & 2) !== 0
    if (!file.readable || (write && !file.writable)) return -E.ACCES
    // The arena shows the program that part of the file at another address: what is stored at one would not be at the other.
    if (!again && inArenaToo(this.#kernel, this.#process, file.node, offset, length, write)) return -E.NOMEM
    const writer = file.writable ? file : undefined
    if (again) {
      if (writer !== undefined) for (const copy of this.#copies) if (copy.node === file.node && copy.mapped(address, length).length > 0) copy.adopt(writer)
      return write ? await this.protect(address, length, prot) : 0
    }
    await this.#add({ memory: call.memory, address, length, offset, file, writer, write })
    return 0
  }

  async unmap (address: number, length: number): Promise<number> {
    for (const copy of [...this.#copies]) {
      const parts = copy.mapped(address, length)
      if (parts.length === 0) continue
      const { offset } = copy.place
      for (const [from, to] of parts) await copy.write(offset + from, offset + to)
      for (const [from, to] of parts) copy.leave(from, to)
      if (copy.empty && this.#copies.includes(copy)) this.#remove(copy, copy.forget(Promise.resolve()))
    }
    return 0
  }

  async sync (address: number, length: number): Promise<number> {
    for (const copy of [...this.#copies]) {
      const { offset } = copy.place
      for (const [from, to] of copy.mapped(address, length)) await copy.flush(offset + from, offset + to)
    }
    return 0
  }

  async protect (address: number, length: number, prot: number): Promise<number> {
    const write = (prot & 2) !== 0
    const start = Math.floor(address / SMALL) * SMALL
    const end = Math.ceil((address + length) / SMALL) * SMALL
    const found = this.#copies.flatMap((copy) => copy.mapped(start, end - start).map(([from, to]) => ({ copy, from, to })))
    if (write && found.some(({ copy }) => copy.writer === undefined)) return -E.ACCES
    for (const { copy, from, to } of found) {
      const { offset } = copy.place
      // What was stored while it might be is the file's, and what was stored while it might not is nobody's.
      if (!write) await copy.write(offset + from, offset + to)
      else for (const [low, high] of copy.closed(from, to)) await filled(copy, low, high, true)
      copy.allow(from, to, write)
      if (write) this.#tick(writeBackMs(this.#kernel))
    }
    return 0
  }

  async move (call: Call, address: number, length: number, to: number, newLength: number, offset: number): Promise<number> {
    const parts = this.#copies.flatMap((copy) => copy.mapped(address, length).map(([from, end]) => ({ copy, from, end }))).sort((a, b) => a.copy.place.address + a.from - b.copy.place.address - b.from)
    const last = parts[parts.length - 1]
    if (last === undefined) return -E.NOSYS
    for (const { copy, from, end } of parts) await copy.write(copy.place.offset + from, copy.place.offset + end)
    const place = (copy: Copy, at: number, size: number, start: number): Place =>
      ({ memory: call.memory, address: at, length: size, offset: start, file: copy.place.file, writer: copy.writer, write: copy.closed(last.end - SMALL, last.end).length === 0 })
    if (to === address && offset < 0) {
      // It grows where it is: what is new is a copy of its own.
      const { copy, end } = last
      await this.#add(place(copy, address + length, newLength - length, copy.place.offset + end))
      return 0
    }
    if (offset >= 0) {
      // Asked before they go, and the files are held by the old copy until the new one holds them.
      const next = place(last.copy, to, newLength, offset)
      for (const { copy, from, end } of parts) copy.leave(from, end)
      call.memory.bytes(to, newLength).fill(0)
      await this.#add(next)
      for (const copy of [...this.#copies]) if (copy.empty) this.#remove(copy, copy.forget(Promise.resolve()))
    } else {
      const kept = Math.min(length, newLength)
      call.memory.bytes(to, kept).set(call.memory.bytes(address, kept))
      for (const { copy, from, end } of parts) {
        const at = copy.place.address + from - address
        const size = (end === last.end && copy === last.copy ? newLength : Math.min(at + end - from, newLength)) - at
        if (size > 0) await this.#add({ ...place(copy, to + at, size, copy.place.offset + from), write: copy.closed(from, end).length === 0 })
      }
    }
    return 0
  }

  /** Whether the program has this part of the file in its own memory, where that or a new mapping of it may be stored in. */
  shows (node: Mappable, offset: number, length: number, write: boolean): boolean {
    return this.#copies.some((copy) => copy.node === node && copy.mapped(copy.place.address + offset - copy.place.offset, length)
      .some(([from, to]) => write || copy.closed(from, to).reduce((left, [low, high]) => left - (high - low), to - from) > 0))
  }

  /** `fork`: the child's memory has the same copies, of which what is not written yet is the parent's to write. */
  fork (child: Process, memory: GuestMemory): void {
    if (this.#copies.length === 0) return
    const followed = child.followed = new Followed(this.#kernel, child)
    for (const { place, writer, ...copy } of this.#copies.map((one) => ({ place: one.place, writer: one.writer, parts: one.mapped(one.place.address, one.place.length), one }))) {
      for (const [from, to] of copy.parts) {
        const [address, length] = [place.address + from, to - from]
        const seen = takeSeen(this.#kernel, length)
        seen?.set(memory.bytes(address, length))
        followed.#copies.push(new Copy({ memory, address, length, offset: place.offset + from, file: place.file, writer, write: copy.one.closed(from, to).length === 0 }, seen))
      }
    }
    followed.#tick(writeBackMs(this.#kernel))
  }
}

function inArenaToo (kernel: Kernel, process: Process, node: Mappable, offset: number, length: number, write: boolean): boolean {
  if (node.mapped === undefined) return false
  return mappingsFor(kernel).of(process).some(({ address, length: size, region, prot = PROT_WRITE }) => {
    // A region holds itself as its node's mapping.
    if ((region as unknown) !== node.mapped || !(write || (prot & PROT_WRITE) !== 0)) return false
    const from = address - region.address
    return from < offset + length && offset < from + size
  })
}

/** What follows the files mapped in the memory `call` was made from. */
export function followedBy (call: Call): Followed {
  const owner = ownerOf(call.process)
  return owner.followed ??= new Followed(call.kernel, owner)
}
