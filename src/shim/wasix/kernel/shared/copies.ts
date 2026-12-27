// A file mapped shared by a program without the arena whose C library does not say what it maps, as those built before the
// calls of followed.ts were there. The library then keeps the mapping as a copy in the program's
// own memory, which it writes to the file at `msync` and `munmap` alone, so what the program stored was seen by no read
// before, and was lost with a program that ended without either. Here the kernel knows where the copy is, and writes what
// was stored in it before a read of the file, and when the program ends or runs another.
//
// The library says nothing of its copies, so this follows the calls it makes for one, in this order: it asks for shared
// memory (10020) and is refused; it reads the whole mapping, rounded up to pages, to a page of its memory; it copies the
// descriptor to a number from HELD_FROM on, which it keeps while any mapping of the file is left. It writes a mapping
// back from that descriptor, in `msync` and in `munmap` alike. A library that does it otherwise is not followed, and
// keeps what it had without this.
//
// Memory the library gave back may hold anything by now, and none of that may reach a file: to lose what was stored is
// bad, to write what never was is worse. So a page is written from here only while it is sure to be mapped still:
//  - The library writes a page of a mapping that may be written before it gives the page back, whatever has it do so
//    (`munmap`, a mapping made over it, `mremap`). It makes the same call for `msync`, which cannot be told from those. So what
//    it writes, or tries to, is not looked at again, and what is stored there later reaches the file at `msync` and `munmap`
//    alone.
//  - A mapping made to be read alone is given back without a word: it is not followed.
//  - A second mapping of the file by the same program ends the following of the first: what was stored until then is written.
//  - A read from the descriptor is an `mremap` that grows, after which the copy is elsewhere: the same.

import type { Iovec } from '../../../wasi/memory.js'
import { PAGE } from '../../arena/layout.js'
import type { Call, Kernel, Process, Thread } from '../types.js'
import type { Mappable } from '../vfs/mapped.js'
import type { Positioned } from '../vfs/positioned.js'
import { giveSeen, ownerOf, takeSeen } from './copies-of.js'
import { Copy } from './copy.js'
import { mappingsFor, pagesOf } from './mappings.js'

/** The least number the library copies a mapping's descriptor to. */
const HELD_FROM = 512

/** A mapping the library is making: what it asked for, and what it has read of it. */
interface Making {
  readonly file: Positioned
  readonly fd: number
  readonly offset: number
  readonly length: number
  readonly write: boolean
  address: number
  readonly pieces: Uint8Array[]
  read: number
  done: boolean
}

const told = new WeakSet<Kernel>()

/** The copies in the memory `process` runs in: a vfork child may give back what its parent mapped. */
export const copiesAround = (process: Process): Copies | undefined => ownerOf(process).copies

/** What follows the copies `process` makes; undefined in a vfork child, which leaves its own to its parent and tells nobody. */
export function copiesMadeBy (kernel: Kernel, process: Process): Copies | undefined {
  return ownerOf(process) !== process ? undefined : process.copies ??= new Copies(kernel, process)
}

/** The library writes `length` bytes from `address` to the file: their pages may be given back once it has. */
function unsure (copy: Copy, address: number, length: number): void {
  const from = address - copy.place.address
  copy.leave(Math.floor(from / PAGE) * PAGE, pagesOf(from + length) * PAGE)
}

export class Copies {
  readonly #kernel: Kernel
  readonly #process: Process
  readonly #making = new Map<Thread, Making>()
  /** By the file mapped: its descriptor of the library's, and the copy while it is followed. */
  readonly #files = new Map<Mappable, { held: number | undefined, copy: Copy | undefined }>()

  constructor (kernel: Kernel, process: Process) {
    this.#kernel = kernel
    this.#process = process
    process.cleanups.add(() => {
      if (process.copies === this) process.copies = undefined
      for (const { copy } of this.#files.values()) {
        if (copy === undefined) continue
        // A thread that has yet to stop may still store.
        kernel.whenStopped(process, () => { void mappingsFor(kernel).track(this.#drop(copy)) })
      }
      this.#files.clear()
    })
  }

  async #drop (copy: Copy): Promise<void> {
    giveSeen(this.#kernel, copy)
    await copy.forget(copy.write())
  }

  /** Shared memory of `file` was refused, and the library makes a copy next, or finds one it has. */
  async refused (thread: Thread, fd: number, file: Positioned, offset: number, length: number, write: boolean): Promise<void> {
    const node = file.node as Mappable
    this.#making.delete(thread)
    const known = this.#files.get(node)
    if (known === undefined) {
      this.#files.set(node, { held: undefined, copy: undefined })
      this.#making.set(thread, { file, fd, offset, length: pagesOf(length) * PAGE, write, address: 0, pieces: [], read: 0, done: false })
      return
    }
    const { copy } = known
    known.copy = undefined
    if (copy !== undefined) await this.#drop(copy)
  }

  /** Before a read at a position from `fd`. */
  reading (fd: number): Promise<void> | undefined {
    for (const known of this.#files.values()) {
      const { copy } = known
      if (known.held !== fd || copy === undefined) continue
      known.copy = undefined
      return this.#drop(copy)
    }
    return undefined
  }

  /** A read at a position gave `data`. */
  read (thread: Thread, fd: number, offset: number, iovecs: readonly Iovec[], data: Uint8Array): void {
    const making = this.#making.get(thread)
    if (making === undefined) return
    const iov = iovecs[0]
    const next = iovecs.length === 1 && iov !== undefined && !making.done && fd === making.fd && offset === making.offset + making.read && iov.len === making.length - making.read
    const expected = making.pieces.length === 0 ? iov !== undefined && iov.ptr % PAGE === 0 : iov?.ptr === making.address + making.read
    if (!next || !expected) { this.#making.delete(thread); return }
    if (making.pieces.length === 0) making.address = iov.ptr
    making.pieces.push(data)
    making.read += data.length
    making.done = data.length === 0 || making.read === making.length
  }

  /** `fd` was copied to `copy`, at `least` or the next free number. */
  duplicated (call: Call, fd: number, least: number, copy: number): void {
    const making = this.#making.get(call.thread)
    if (making === undefined) return
    this.#making.delete(call.thread)
    const known = this.#files.get(making.file.node as Mappable)
    if (!making.done || fd !== making.fd || least !== HELD_FROM || known === undefined) return
    known.held = copy
    if (!making.write || !making.file.writable) return
    const seen = takeSeen(this.#kernel, making.read)
    if (seen === undefined) {
      if (!told.has(this.#kernel)) console.warn('orivon WASIX host: more of files is mapped shared than is followed, so what is stored in the last ones reaches them at msync and munmap alone')
      told.add(this.#kernel)
      return
    }
    let at = 0
    for (const piece of making.pieces) { seen.set(piece, at); at += piece.length }
    making.pieces.length = 0
    const { file, address, offset, read } = making
    known.copy = new Copy({ memory: call.memory, address, length: read, offset, file, writer: file, write: true }, seen)
  }

  /** Before a write at a position from `fd`, which may yet fail: the library gives the memory back all the same. */
  writing (thread: Thread, fd: number, iovecs: readonly Iovec[]): void {
    this.#making.delete(thread)
    for (const { held, copy } of this.#files.values()) {
      if (held === fd && copy !== undefined) for (const { ptr, len } of iovecs) unsure(copy, ptr, len)
    }
  }

  /** Before `fd` is closed. */
  closing (fd: number): Promise<void> | undefined {
    for (const [node, { held, copy }] of this.#files) {
      if (held !== fd) continue
      this.#files.delete(node)
      return copy === undefined ? undefined : this.#drop(copy)
    }
    return undefined
  }
}
