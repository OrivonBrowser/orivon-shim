// Which parts of the arena each process has mapped. A region is pages of the arena with an owner that decides what
// becomes of them: anonymous memory, a file (files.ts) or a System V segment (sysv.ts). A mapping is a run of a region in
// one process, which `fork` copies and `exec` and the end of the process drop.

import { ARENA, PAGE } from '../../arena/layout.js'
import { E, fail } from '../errno.js'
import { LIMITS } from '../limits.js'
import type { Kernel, Process } from '../types.js'
import { arenaFor, type Arena } from './arena.js'

export interface Region {
  /** Its first address, in every process. */
  readonly address: number
  pages: number
  /** The mappings of it, in every process. */
  maps: number
  /** What `/proc/<pid>/maps` names it by, where it comes from something with a name. */
  readonly label?: string | undefined
  /** The file's inode, where it is a file: `maps` then shows each mapping's place in it. */
  readonly inode?: number | undefined
  /** Told when a mapping of it goes, with the process that had it. */
  readonly unmapped?: (process: Process, sync: boolean) => void | Promise<void>
  /** Told when `fork` gives a child one of its mappings. */
  readonly inherited?: (child: Process) => void
  /** For a region that came from a file: makes it hold the file up to `bytes`, or answers undefined where it does. */
  readonly cover?: (bytes: number) => Promise<void> | undefined
  /** Writes what was changed through memory to where the region came from. */
  readonly sync?: () => Promise<void>
  /** Gives the pages back unless something still holds the region (a segment not removed). */
  readonly unused: () => void | Promise<void>
}

export interface Mapping {
  readonly address: number
  readonly length: number
  readonly region: Region
  /** The `PROT_*` bits it was mapped with; read and write where it has none. */
  readonly prot?: number | undefined
  /** Cleared by `MADV_DONTFORK`: a child does not get it. */
  inherit?: boolean
}

/** How often what a program stored in a mapped file reaches the file by itself: once a second, but where a test says otherwise. */
export const writeBackMs = (kernel: Kernel): number => kernel.options.writeBackMs ?? 1000

export const pagesOf = (bytes: number): number => Math.ceil(bytes / PAGE)

export class Mappings {
  readonly arena: Arena
  /** Told after a mapping is made, moved, resized or gone. */
  readonly watchers = new Set<() => void>()
  readonly #of = new Map<Process, Mapping[]>()

  /** What is still being written back to where a region came from. */
  readonly #writing = new Set<Promise<void>>()
  readonly #kernel: Kernel

  constructor (kernel: Kernel) {
    this.#kernel = kernel
    this.arena = arenaFor(kernel)
  }

  #told (): void {
    for (const told of this.watchers) told()
  }

  get writeBackMs (): number { return writeBackMs(this.#kernel) }

  track (work: void | Promise<void>): Promise<void> | undefined {
    if (work === undefined) return undefined
    const done = work.catch((error) => { console.error('orivon WASIX host: shared memory was not given back', error) })
    this.#writing.add(done)
    void done.finally(() => { this.#writing.delete(done) })
    return done
  }

  /** Resolves once every write-back under way is done, those it starts included. */
  async written (): Promise<void> {
    while (this.#writing.size > 0) await Promise.all(this.#writing)
  }

  /** A region of zeroed pages that goes with its last mapping. */
  anonymous (length: number): Region {
    const arena = this.arena
    const pages = pagesOf(length)
    const address = arena.take(pages)
    // Linux names it as a deleted file of its own, with an inode.
    const region: Region = { address, pages, maps: 0, label: '/dev/zero (deleted)', inode: address / PAGE, unused: () => { arena.give(region.address, region.pages) } }
    return region
  }

  of (process: Process): readonly Mapping[] {
    return this.#of.get(process) ?? []
  }

  #list (process: Process): Mapping[] {
    let list = this.#of.get(process)
    if (list === undefined) {
      this.#of.set(process, list = [])
      process.cleanups.add(() => { this.drop(process) })
    }
    return list
  }

  map (process: Process, region: Region, address: number, length: number, prot?: number): number {
    const list = this.#list(process)
    if (list.length >= LIMITS.mappings) {
      if (region.maps === 0) this.track(region.unused())
      throw fail(E.NOMEM)
    }
    region.maps++
    list.push({ address, length: pagesOf(length) * PAGE, region, prot })
    this.#told()
    return address
  }

  #gone (process: Process, mapping: Mapping, sync: boolean): Array<Promise<void> | undefined> {
    const { region } = mapping
    region.maps--
    const synced = this.track(region.unmapped?.(process, sync))
    this.#told()
    return [synced, region.maps === 0 ? this.track(region.unused()) : undefined]
  }

  /**
   * `munmap`: what lies in the range goes, and what is left of a mapping cut in two stays. Views of one file range have
   * one address, so each address goes from one mapping only, the last made. Answers what is being written back.
   */
  unmap (process: Process, address: number, length: number): Promise<unknown> | undefined {
    const list = this.#of.get(process)
    if (list === undefined) return undefined
    const writing: Array<Promise<void> | undefined> = []
    let wanted: Array<readonly [number, number]> = [[address, address + pagesOf(length) * PAGE]]
    for (let index = list.length - 1; index >= 0 && wanted.length > 0; index--) {
      const mapping = list[index] as Mapping
      const stop = mapping.address + mapping.length
      const cut = wanted.map(([from, to]) => [Math.max(from, mapping.address), Math.min(to, stop)] as const).filter(([from, to]) => from < to)
      if (cut.length === 0) continue
      wanted = cut.reduce((left, [from, to]) => left.flatMap(([start, end]) =>
        [[start, Math.min(end, from)] as const, [Math.max(start, to), end] as const].filter(([low, high]) => low < high)), wanted)
      const kept: Mapping[] = []
      let at = mapping.address
      for (const [from, to] of [...cut, [stop, stop] as const]) {
        if (from > at) kept.push({ ...mapping, address: at, length: from - at })
        at = to
      }
      mapping.region.maps += kept.length
      list.splice(index, 1, ...kept)
      writing.push(...this.#gone(process, mapping, true))
    }
    const started = writing.filter((one) => one !== undefined)
    return started.length === 0 ? undefined : Promise.all(started)
  }

  /** The mapping that holds `address`, or undefined. */
  at (process: Process, address: number): Mapping | undefined {
    return this.of(process).find((mapping) => address >= mapping.address && address < mapping.address + mapping.length)
  }

  /** Every page of the range is mapped, or ENOMEM; answers the mappings in it. */
  covering (process: Process, address: number, length: number): Mapping[] {
    const found: Mapping[] = []
    for (let at = address; at < address + Math.max(length, 1);) {
      const mapping = this.at(process, at)
      if (mapping === undefined) throw fail(E.NOMEM)
      found.push(mapping)
      at = mapping.address + mapping.length
    }
    return found
  }

  /** `mremap`: the same bytes over a new length, moved when `move` allows it and they cannot grow where they are. */
  remap (process: Process, address: number, from: number, to: number, move: boolean): number | Promise<number> {
    const mapping = this.at(process, address)
    if (mapping === undefined) throw fail(E.FAULT)
    if (to === 0) throw fail(E.INVAL)
    const length = pagesOf(to) * PAGE
    const old = pagesOf(from) * PAGE
    if (length <= old) {
      if (length < old) this.unmap(process, address + length, old - length)
      return address
    }
    const { region } = mapping
    const end = address + length
    // The pages after the old length are this mapping's own, so it cannot grow where it is.
    if (address + old < mapping.address + mapping.length) {
      if (region.cover !== undefined) throw fail(E.NOMEM)
      return this.#move(process, mapping, address, old, length, move)
    }
    if (region.cover !== undefined) {
      const filling = region.cover(end - region.address)
      return filling === undefined ? this.#resize(process, mapping, address, end) : filling.then(() => this.#resize(process, mapping, address, end))
    }
    const fits = end <= region.address + region.pages * PAGE
    const atEnd = address + old === region.address + region.pages * PAGE
    if (!fits && (!atEnd || !this.arena.extend(region.address, region.pages, pagesOf(end - region.address) - region.pages))) {
      return this.#move(process, mapping, address, old, length, move)
    }
    if (!fits) region.pages = pagesOf(end - region.address)
    return this.#resize(process, mapping, address, end)
  }

  /** The first `old` bytes at a new address of `length`; ENOMEM where they may not or cannot move. */
  #move (process: Process, mapping: Mapping, address: number, old: number, length: number, move: boolean): number {
    const { region } = mapping
    // Another process's mapping of it keeps the old address, so the bytes themselves cannot move.
    if (!move || region.maps > 1 || region.sync !== undefined || region.inherited !== undefined) throw fail(E.NOMEM)
    const next = this.anonymous(length)
    this.arena.bytes(next.address, old).set(this.arena.bytes(address, old))
    this.map(process, next, next.address, length, mapping.prot)
    if (mapping.inherit === false) this.forks(this.at(process, next.address)!, false)
    this.unmap(process, address, old)
    return next.address
  }

  /** The mapping, now up to `end`; EFAULT where it went while its new part loaded. */
  #resize (process: Process, mapping: Mapping, address: number, end: number): number {
    const list = this.#of.get(process)
    const index = list?.indexOf(mapping) ?? -1
    if (list === undefined || index < 0) throw fail(E.FAULT)
    list.splice(index, 1, { ...mapping, length: end - mapping.address })
    this.#told()
    return address
  }

  /** `fork`: the child has the parent's mappings, of the same regions. */
  fork (parent: Process, child: Process): void {
    for (const { address, length, region, inherit, prot } of this.of(parent)) {
      if (inherit === false) continue
      this.map(child, region, address, length, prot)
      region.inherited?.(child)
    }
  }

  forks (mapping: Mapping, inherit: boolean): void {
    mapping.inherit = inherit
  }

  /** `exec`, and the end of the process. The pages stay while a thread of it may still be running. */
  drop (process: Process): void {
    const list = this.#of.get(process)
    this.#of.delete(process)
    if (list === undefined) return
    this.#kernel.whenStopped(process, () => { for (const mapping of list) this.#gone(process, mapping, true) })
  }
}

export const inArena = (address: number): boolean => address >= ARENA

const tables = new WeakMap<Kernel, Mappings>()

export function mappingsFor (kernel: Kernel): Mappings {
  let table = tables.get(kernel)
  if (table === undefined) tables.set(kernel, table = new Mappings(kernel))
  return table
}
