// System V shared memory: segments of the family, by key and by number. A removed one stays until its last mapping goes.

import { PAGE } from '../../arena/layout.js'
import { E, fail } from '../errno.js'
import type { Kernel, Process } from '../types.js'
import { mappingsFor, pagesOf, type Mappings, type Region } from './mappings.js'

/** Provisional: what PostgreSQL and its kind ask for, and as many segments as Linux's SHMMNI. */
export const MOST_SEGMENTS = 4096

export const IPC = { PRIVATE: 0, CREAT: 0o1000, EXCL: 0o2000 } as const

export interface Segment {
  readonly id: number
  key: number
  readonly size: number
  mode: number
  uid: number
  gid: number
  readonly cuid: number
  readonly cgid: number
  readonly cpid: number
  lpid: number
  atime: number
  dtime: number
  ctime: number
  removed: boolean
  /** `SHM_LOCK`: nothing here is paged out, so it is only told. */
  locked?: boolean
  /** Its pages, made when first attached. */
  region: Region | undefined
}

const now = (): number => Math.floor(Date.now() / 1000)

export class Segments {
  readonly #mappings: Mappings
  readonly #byId = new Map<number, Segment>()
  #next = 1

  constructor (mappings: Mappings) {
    this.#mappings = mappings
  }

  get (id: number): Segment {
    const segment = this.#byId.get(id)
    if (segment === undefined) throw fail(E.INVAL)
    return segment
  }

  all (): Segment[] {
    return [...this.#byId.values()]
  }

  attached (segment: Segment): number {
    return segment.region?.maps ?? 0
  }

  /** `shmget`. */
  open (process: Process, key: number, size: number, flags: number): number {
    const found = key === IPC.PRIVATE ? undefined : this.all().find((segment) => segment.key === key && !segment.removed)
    if (found !== undefined) {
      if ((flags & IPC.CREAT) !== 0 && (flags & IPC.EXCL) !== 0) throw fail(E.EXIST)
      if (size > found.size) throw fail(E.INVAL)
      if (((flags & 0o600) & ~found.mode) !== 0) throw fail(E.ACCES)
      return found.id
    }
    if (key !== IPC.PRIVATE && (flags & IPC.CREAT) === 0) throw fail(E.NOENT)
    if (size === 0) throw fail(E.INVAL)
    if (this.#byId.size >= MOST_SEGMENTS) throw fail(E.NOSPC)
    if (pagesOf(size) * PAGE >= 2 ** 30) throw fail(E.INVAL)
    const { credentials } = process
    const id = this.#next++
    this.#byId.set(id, { id, key, size, mode: flags & 0o777, uid: credentials.euid, gid: credentials.egid, cuid: credentials.euid, cgid: credentials.egid, cpid: process.pid, lpid: 0, atime: 0, dtime: 0, ctime: now(), removed: false, region: undefined })
    return id
  }

  /** `shmat`: the address, the same in every process. */
  attach (process: Process, id: number, write: boolean): number {
    const segment = this.get(id)
    if ((segment.mode & (write ? 0o600 : 0o400)) !== (write ? 0o600 : 0o400)) throw fail(E.ACCES)
    const region = segment.region ??= this.#regionOf(segment)
    segment.atime = now()
    segment.lpid = process.pid
    return this.#mappings.map(process, region, region.address, segment.size)
  }

  #regionOf (segment: Segment): Region {
    const { arena } = this.#mappings
    const pages = pagesOf(segment.size)
    const region: Region = {
      address: arena.take(pages),
      pages,
      maps: 0,
      label: `/SYSV${(segment.key >>> 0).toString(16).padStart(8, '0')} (deleted)`,
      unmapped: (process) => {
        segment.dtime = now()
        segment.lpid = process.pid
      },
      unused: () => {
        if (!segment.removed) return
        this.#byId.delete(segment.id)
        arena.give(region.address, region.pages)
      }
    }
    return region
  }

  /** `shmdt` of the segment attached at `address`. */
  detach (process: Process, address: number): void {
    const mapping = this.#mappings.at(process, address)
    const segment = mapping === undefined ? undefined : this.all().find((one) => one.region === mapping.region)
    if (mapping === undefined || segment === undefined || mapping.address !== segment.region?.address) throw fail(E.INVAL)
    this.#mappings.unmap(process, mapping.address, mapping.length)
  }

  /** `IPC_RMID`. */
  remove (id: number): void {
    const segment = this.get(id)
    segment.removed = true
    segment.key = IPC.PRIVATE
    if (segment.region === undefined) this.#byId.delete(id)
    else if (segment.region.maps === 0) segment.region.unused()
  }
}

const tables = new WeakMap<Kernel, Segments>()

export function segmentsFor (kernel: Kernel): Segments {
  let table = tables.get(kernel)
  if (table === undefined) tables.set(kernel, table = new Segments(mappingsFor(kernel)))
  return table
}
