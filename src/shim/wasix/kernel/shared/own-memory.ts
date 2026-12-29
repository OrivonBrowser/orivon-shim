// A memfd that programs hold in their own memory (`ORIVON_MEMFD_OWN`): the C library maps it into memory of its own and
// says where (host calls 10030 and 10031; 10025 and 10026 from a program linked before them). From then on those bytes are the file's: `read` and `write` go to them, and
// whoever holds the file for the page is told where they lie. Once unmapped, what a page's server holds is kept in
// memory of the host's own and told of the same way. A program with the arena maps a memfd there instead.

import { ARENA } from '../../arena/layout.js'
import { E, fail } from '../errno.js'
import type { Kernel, Process, Waitable } from '../types.js'
import type { MemoryFileNode } from '../vfs/memory.js'
import type { MemoryView } from '../sockets/page-protocol.js'
import { giveKept, takeKept, type Kept } from './kept-pages.js'
import { mappingsFor } from './mappings.js'

const MOST_VIEWS = 4096

/** `process` is undefined for what the host keeps of an unmapped part. */
interface View extends MemoryView { readonly process: Process | undefined }

/** Who holds a file for the page's server: `sent` bytes have gone to it, and `heard(mark)` says whether it has taken that many. */
export interface Holder extends Waitable {
  readonly sent: number
  heard (mark: number): boolean
}

const bytesOf = ({ memory, address }: { memory: WebAssembly.Memory, address: number }, from: number, length: number): Uint8Array => {
  memory.grow(0)
  return new Uint8Array(memory.buffer, address + from, length)
}

/** What a view holds of [offset, end). */
const overlap = (view: MemoryView, offset: number, end: number): readonly [number, number] => [Math.max(offset, view.offset), Math.min(end, view.offset + view.length)]

let saidFull = false

export class OwnViews {
  list: View[] = []
  readonly listeners = new Map<() => void, Holder | undefined>()
  /** Where unmapped parts are kept, each as far into the last of them as it is into the file. The ones before, for a file that grew,
   * and parts mapped again stay too: a server may read there until it gives the file back. */
  #stores: Kept[] = []
  /** A mapping has gone, so part of what the file holds may be in no view. */
  #unmapped = false

  constructor (readonly node: MemoryFileNode) {}

  changed (): void {
    for (const told of this.listeners.keys()) told()
  }

  /** Lays the views over what was read of the file at `offset`. */
  read (into: Uint8Array, offset: number): void {
    for (const view of this.list) {
      const [from, to] = overlap(view, offset, offset + into.length)
      if (from < to) into.set(bytesOf(view, from - view.offset, to - from), from - offset)
    }
  }

  write (data: Uint8Array, offset: number): void {
    for (const view of this.list) {
      const [from, to] = overlap(view, offset, offset + data.length)
      if (from < to) bytesOf(view, from - view.offset, to - from).set(data.subarray(from - offset, to - offset))
    }
  }

  /** What is past the new end reads as zeros from now on, as in the file. */
  resized (size: number): void {
    for (const view of this.list) {
      const from = Math.max(0, size - view.offset)
      if (from < view.length) bytesOf(view, from, view.length - from).fill(0)
    }
    this.list = this.list.filter((view) => view.process !== undefined || view.offset < size)
    this.changed()
  }

  /** Fills the fresh, zeroed memory at `view` with what the file holds there: from the views there are, and from its own buffer where there is none. */
  #fill (view: View): void {
    const end = view.offset + view.length
    // A file never written is zeros, as the memory is: copying them would only make the pages take room.
    let bare: ReadonlyArray<readonly [number, number]> = this.node.written === true ? [[view.offset, Math.min(end, this.node.size)] as const].filter(([low, high]) => low < high) : []
    for (const older of this.list) {
      const [from, to] = overlap(older, view.offset, end)
      if (from >= to) continue
      bare = bare.flatMap(([low, high]) => [[low, Math.min(high, from)] as const, [Math.max(low, to), high] as const]).filter(([low, high]) => low < high)
      const source = bytesOf(older, from - older.offset, to - from)
      const target = bytesOf(view, from - view.offset, to - from)
      // A mapping grown where it was is its own source.
      if (source.buffer !== target.buffer || source.byteOffset !== target.byteOffset) target.set(source)
    }
    for (const [from, to] of bare) bytesOf(view, from - view.offset, to - from).set(this.node.data.subarray(from, to))
  }

  /** The newest mapping is the file's where it overlaps what the process had: the older views keep only the rest. */
  add (view: View): void {
    const end = view.offset + view.length
    this.#fill(view)
    this.list = this.list.flatMap((older) => {
      const [from, to] = overlap(older, view.offset, end)
      if ((older.process !== view.process && older.process !== undefined) || from >= to) return [older]
      return [[older.offset, from], [to, older.offset + older.length]].filter(([low, high]) => (low as number) < (high as number))
        .map(([low, high]) => ({ ...older, address: older.address + (low as number) - older.offset, offset: low as number, length: (high as number) - (low as number) }))
    })
    this.list.push(view)
  }

  /** Takes [address, address + length) of the process out of the views, keeping what it held in the file. */
  remove (process: Process, address: number, length: number): boolean {
    const gone: View[] = []
    const kept: View[] = []
    for (const view of this.list) {
      const from = Math.max(address, view.address)
      const to = Math.min(address + length, view.address + view.length)
      if (view.process !== process || from >= to) { kept.push(view); continue }
      gone.push({ ...view, address: from, offset: view.offset + (from - view.address), length: to - from })
      if (from > view.address) kept.push({ ...view, length: from - view.address })
      const rest = view.address + view.length - to
      if (rest > 0) kept.push({ ...view, address: to, offset: view.offset + (to - view.address), length: rest })
    }
    this.list = kept
    for (const view of gone) this.#keep(view)
    return gone.length > 0
  }

  /** The bytes of a view that is going: to the server's own view where one holds the file, else to the file's buffer. */
  #keep (view: View): void {
    const end = Math.min(view.offset + view.length, this.node.size)
    if (view.offset >= end || this.node.opens === 0) return
    this.#unmapped = true
    for (const [from, to] of this.#uncovered(view.offset, end)) {
      const source = bytesOf(view, from - view.offset, to - from)
      const store = this.listeners.size > 0 ? this.#storeFor(to) : undefined
      if (store === undefined) {
        this.node.data.set(source, from)
        this.node.written = true
        continue
      }
      this.#put(store, from, source)
    }
  }

  #put (store: Kept, from: number, bytes: Uint8Array): void {
    const view: View = { process: undefined, memory: store.memory, address: store.address + from, offset: from, length: bytes.length }
    bytesOf(view, 0, view.length).set(bytes)
    this.list.push(view)
  }

  /** The parts of [offset, end) that no view holds. */
  #uncovered (offset: number, end: number): Array<readonly [number, number]> {
    let bare: Array<readonly [number, number]> = [[offset, end]]
    for (const view of this.list) {
      const [from, to] = overlap(view, offset, end)
      if (from >= to) continue
      bare = bare.flatMap(([low, high]) => [[low, Math.min(high, from)] as const, [Math.max(low, to), high] as const]).filter(([low, high]) => low < high)
    }
    return bare
  }

  #storeFor (end: number): Kept | undefined {
    const last = this.#stores[this.#stores.length - 1]
    if (last !== undefined && last.length >= end) return last
    try {
      // Twice the last, so that a file which grows by little leaves few behind.
      const store = takeKept(Math.max(end, this.node.size, last === undefined ? 0 : 2 * last.length))
      this.#stores.push(store)
      return store
    } catch (error) {
      if (!saidFull) console.warn(`orivon WASIX host: no memory to keep ${String(end)} bytes of an unmapped memory file; the page's server reads it, and others like it, by asking`, error)
      saidFull = true
      return undefined
    }
  }

  /** A server is about to hold the file: what a mapping left behind is given to it as a view. */
  offer (): void {
    if (!this.#unmapped) return
    for (const [from, to] of this.#uncovered(0, this.node.size)) {
      const store = this.#storeFor(to)
      if (store === undefined) return
      this.#put(store, from, this.node.data.subarray(from, to))
    }
  }

  /** The file is gone. */
  forget (): void {
    this.list = []
    for (const store of this.#stores.splice(0)) giveKept(store)
    this.#unmapped = false
  }
}

const ownOf = (node: MemoryFileNode): OwnViews => node.own ??= new OwnViews(node)

/** The files each process has views of. */
const held = new WeakMap<Process, Set<OwnViews>>()

function filesOf (process: Process): Set<OwnViews> {
  let files = held.get(process)
  if (files === undefined) {
    const made = new Set<OwnViews>()
    held.set(process, files = made)
    process.cleanups.add(() => {
      held.delete(process)
      for (const own of made) if (own.remove(process, 0, 2 ** 32)) own.changed()
    })
  }
  return files
}

let saidTwo = false

/** Each program sees what it wrote itself: with its bytes in its own memory there is nothing that carries a write to the other. */
function sayShared (own: OwnViews, process: Process): void {
  if (saidTwo || !own.list.some((view) => view.process !== undefined && view.process !== process)) return
  saidTwo = true
  console.warn('orivon WASIX host: mmap(MAP_SHARED) of one memfd by two programs: with ORIVON_MEMFD_OWN=1 neither sees what the other writes from now on. Start without it to share the memory')
}

/** `address` of the process's memory is zeroed memory of its own where [offset, offset + length) of the file now lives. */
export function mapOwn (process: Process, node: MemoryFileNode, address: number, length: number, offset: number): number {
  const memory = process.rawMemory
  memory.grow(0)
  if (length === 0 || offset < 0 || !Number.isSafeInteger(offset)) return -E.INVAL
  if (address === 0 || address + length > memory.buffer.byteLength) return -E.FAULT
  const own = ownOf(node)
  if (own.list.length >= MOST_VIEWS) fail(E.NOMEM)
  filesOf(process).add(own)
  sayShared(own, process)
  own.add({ process, memory, address, offset, length })
  own.changed()
  return 0
}

const unheard = (own: OwnViews): Holder[] => [...own.listeners.values()].filter((holder) => holder !== undefined && !holder.heard(holder.sent)) as Holder[]

/** Who holds a file that lies in [address, address + length) of the process, and has not yet taken all that was sent to it. */
export function behindOwn (process: Process, address: number, length: number): Holder[] {
  const behind = new Set<Holder>()
  for (const own of held.get(process) ?? []) {
    if (own.list.some((view) => view.process === process && view.address < address + length && address < view.address + view.length)) for (const holder of unheard(own)) behind.add(holder)
  }
  return [...behind]
}

/** Answers who holds one of the files and has not yet taken all that was sent to it, so may still read what was unmapped. */
export function unmapOwn (process: Process, address: number, length: number): Holder[] {
  const behind = new Set<Holder>()
  const files = held.get(process)
  for (const own of files ?? []) {
    const cut = own.remove(process, address, length)
    // A program makes a file for each size of its window: one it has no part of any more is not looked at again.
    if (!own.list.some((view) => view.process === process)) files?.delete(own)
    if (!cut) continue
    own.changed()
    for (const holder of unheard(own)) behind.add(holder)
  }
  return [...behind]
}

/** Where the file's bytes lie now, in programs' own memory and in the arena. */
export function viewsOf (kernel: Kernel, node: MemoryFileNode): MemoryView[] {
  const found: MemoryView[] = (node.own?.list ?? []).map(({ memory, address, offset, length }) => ({ memory, address, offset, length }))
  if (node.mapped === undefined) return found
  const mappings = mappingsFor(kernel)
  const seen = new Set<string>()
  for (const process of kernel.processes.values()) {
    for (const { address, length, region } of mappings.of(process)) {
      // A region holds itself as its node's mapping.
      if ((region as unknown) !== node.mapped || seen.has(`${address}:${length}`)) continue
      seen.add(`${address}:${length}`)
      found.push({ memory: mappings.arena.memory, address: address - ARENA, offset: address - region.address, length })
    }
  }
  return found
}

/** A copy of [offset, offset + length) of the file, as far as it reaches: from where it is mapped, else from its buffer. */
export function bytesOfFile (kernel: Kernel, node: MemoryFileNode, offset: number, length: number): Uint8Array<ArrayBuffer> {
  const end = Math.min(offset + length, node.size)
  if (offset >= end) return new Uint8Array()
  const out = new Uint8Array(end - offset)
  out.set(node.data.subarray(offset, end))
  for (const view of viewsOf(kernel, node)) {
    const [from, to] = overlap(view, offset, end)
    if (from < to) out.set(bytesOf(view, from - view.offset, to - from), from - offset)
  }
  return out
}

/** Runs `told` after the file's size or views may have changed; answers what stops it. */
export function watchFile (kernel: Kernel, node: MemoryFileNode, told: () => void, holder?: Holder): () => void {
  const { listeners } = ownOf(node)
  listeners.set(told, holder)
  // A program with the arena may map it there at any time.
  const mappings = kernel.options.sockets === undefined ? undefined : mappingsFor(kernel)
  mappings?.watchers.add(told)
  return () => {
    listeners.delete(told)
    mappings?.watchers.delete(told)
  }
}
