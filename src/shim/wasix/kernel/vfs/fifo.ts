// Named pipes. orivon.fs has none, so a FIFO is a name the kernel holds for the family, beside the site's files and the
// memory mounts: it is gone when the family ends. An open waits for the other end, as Linux does.

import { shippedOver } from './seen.js'
import { budgetOf } from '../budget.js'
import { E, fail as refuse } from '../errno.js'
import { LIMITS } from '../limits.js'
import { writeInPieces } from '../pieces.js'
import { FDFLAG_NONBLOCK } from '../stream.js'
import type { Call, Readiness } from '../types.js'
import { Changes } from '../changes.js'
import { CAPACITY, Conduit } from '../waiting/conduit.js'
import { IDLE, KernelFile, RIGHT } from '../waiting/open-file.js'
import { fail } from './errno.js'
import type { FullFilestat } from './filestat.js'
import type { Place } from './places.js'

/** What `fstat` says of a pipe: preview1 has no type for one, and the C library reads an unknown one as S_IFIFO. */
const PIPE_TYPE = 0
const FIFO_DEVICE = 100n
let inodes = 0n

export class FifoNode extends Changes {
  readonly ino = ++inodes
  readonly times = BigInt(Date.now()) * 1_000_000n
  nlink = 1
  mode: number | undefined
  xattrs: Map<string, Uint8Array> | undefined
  readers = 0
  writers = 0
  /** Rise at each open, so a waiting open sees one that came and went. */
  readerOpens = 0
  writerOpens = 0
  #conduit: Conduit | undefined

  conduit (call: Call): Conduit {
    if (this.#conduit === undefined) {
      this.#conduit = new Conduit(false, budgetOf(call.kernel))
      this.#conduit.onChange(() => { this.changed() })
    }
    return this.#conduit
  }

  /** A descriptor of either end closed. */
  gone (reads: boolean, writes: boolean): void {
    if (reads) this.readers--
    if (writes) this.writers--
    if (reads && this.readers === 0) this.#conduit?.unread()
    if (writes && this.writers === 0) this.#conduit?.end()
    // With no descriptor of either end left, what was written goes, and its room is the family's again.
    if (this.readers === 0 && this.writers === 0) {
      this.#conduit?.breakOff()
      // Linux frees a FIFO's buffer with its last end: a size set on it goes too.
      if (this.#conduit !== undefined) this.#conduit.capacity = CAPACITY
    }
    this.changed()
  }

  stat (): FullFilestat {
    return { dev: FIFO_DEVICE, ino: this.ino, filetype: PIPE_TYPE, nlink: BigInt(this.nlink), size: 0n, mtimNs: this.times, ...(this.mode === undefined ? {} : { mode: this.mode }) }
  }
}

export class FifoFile extends KernelFile {
  readonly kind = 'pipe' as const
  readonly filetype = PIPE_TYPE
  readonly #node: FifoNode
  get node (): FifoNode { return this.#node }
  /** The bytes a write takes now without waiting. */
  get room (): number { return this.#conduit.room }
  get capacity (): number { return this.#conduit.capacity }
  resize (capacity: number): void { this.#conduit.resize(capacity) }
  /** Whether `other` is an end of the same pipe. */
  joins (other: FifoFile): boolean { return other.#conduit === this.#conduit }
  readonly #conduit: Conduit
  readonly #reads: boolean
  readonly #writes: boolean
  /** The writers there had been when this end was opened: before one comes, there is no end of input to poll. */
  readonly #seen: number
  readonly #stop: () => void

  constructor (node: FifoNode, conduit: Conduit, reads: boolean, writes: boolean, flags: number, seen: number) {
    super((reads ? RIGHT.FD_READ : 0n) | (writes ? RIGHT.FD_WRITE : 0n) | RIGHT.POLL | RIGHT.FDSTAT_SET_FLAGS | RIGHT.FILESTAT_GET, flags)
    this.#node = node
    this.#conduit = conduit
    this.#reads = reads
    this.#writes = writes
    this.#seen = seen
    this.#stop = node.onChange(() => { this.changed() })
  }

  readiness (): Readiness {
    const conduit = this.#conduit
    const ended = conduit.ended && this.#node.writerOpens > this.#seen
    return {
      ...IDLE,
      readable: this.#reads && (conduit.bytes > 0 || ended),
      writable: this.#writes && conduit.hasRoom,
      hangup: this.#reads ? ended : conduit.broken,
      error: this.#writes && conduit.broken ? E.PIPE : 0,
      available: conduit.bytes,
      inputEdge: conduit.inputEdge,
      outputEdge: conduit.outputEdge
    }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    if (!this.#reads) throw refuse(E.BADF)
    return (await this.#conduit.receive(call, max, { dontWait: this.nonBlocking })).data
  }

  /** What waits to be read, left where it is: `tee`. */
  async peek (call: Call, max: number, dontWait: boolean): Promise<Uint8Array> {
    if (!this.#reads) throw refuse(E.BADF)
    return (await this.#conduit.receive(call, max, { dontWait: dontWait || this.nonBlocking, peek: true })).data
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    if (!this.#writes) throw refuse(E.BADF)
    if (data.length === 0) return 0
    return await this.#conduit.send(call, data, { dontWait: this.nonBlocking })
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  override async stat (): Promise<FullFilestat> {
    return this.#node.stat()
  }

  override release (): void {
    this.#stop()
    this.#node.gone(this.#reads, this.#writes)
  }
}

export async function openFifo (node: FifoNode, call: Call, reads: boolean, writes: boolean, flags: number): Promise<KernelFile> {
  const nonBlocking = (flags & FDFLAG_NONBLOCK) !== 0
  if (writes && !reads && nonBlocking && node.readers === 0) fail('ENXIO')
  const conduit = node.conduit(call)
  // A writer that is there as this opens counts as one that came: when it leaves, a reader is told (Linux's f_pipe).
  const seen = node.writers > 0 ? node.writerOpens - 1 : node.writerOpens
  const readerOpens = node.readerOpens
  if (reads) {
    node.readers++
    node.readerOpens++
    conduit.broken = false
    // With no writer a read answers end of file at once.
    if (node.writers === 0 && !writes) conduit.ended = true
  }
  if (writes) {
    node.writers++
    node.writerOpens++
    conduit.ended = false
  }
  node.changed()
  const file = new FifoFile(node, conduit, reads, writes, flags, seen)
  if (reads !== writes && !nonBlocking) {
    try {
      await call.wait([node], () => (reads ? node.writers > 0 || node.writerOpens > seen : node.readers > 0 || node.readerOpens > readerOpens) ? true : undefined)
    } catch (error) {
      file.release()
      throw error
    }
  }
  return file
}

/** Where a FIFO's name is: a path's place in the site's files or in a memory mount. */
export function slotOf (place: Place): string | undefined {
  if (place.kind === 'files') return place.key === '.' ? undefined : `f:${place.key}`
  if (place.kind === 'memory') return place.key === '' ? undefined : `m:${place.mount}/${place.key}`
  return undefined
}

export class Fifos {
  readonly #bySlot = new Map<string, FifoNode>()

  get empty (): boolean { return this.#bySlot.size === 0 }

  at (place: Place): FifoNode | undefined {
    const slot = slotOf(place)
    return slot === undefined ? undefined : this.#bySlot.get(slot)
  }

  make (place: Place): void {
    const slot = slotOf(place) ?? fail('EEXIST')
    // Two that looked before either made it: the second is told it is there, and does not put a new one in its place.
    if (this.#bySlot.has(slot)) fail('EEXIST')
    if (this.#bySlot.size >= LIMITS.fifos) fail('ENOSPC')
    this.#bySlot.set(slot, new FifoNode())
    shippedOver()
  }

  remove (place: Place): void {
    const slot = slotOf(place)
    const node = slot === undefined ? undefined : this.#bySlot.get(slot)
    if (node === undefined) return
    node.nlink--
    this.#bySlot.delete(slot as string)
  }

  /** A second name for the FIFO at `from`; the caller has seen that nothing has the name. */
  link (from: Place, to: Place): void {
    const node = this.at(from)
    const slot = slotOf(to) ?? fail('EPERM')
    if (node === undefined) return
    if (this.#bySlot.size >= LIMITS.fifos) fail('ENOSPC')
    node.nlink++
    this.#bySlot.set(slot, node)
    shippedOver()
  }

  move (from: Place, to: Place): void {
    const node = this.at(from)
    const slot = slotOf(to)
    if (node === undefined || slot === undefined) return
    this.#bySlot.delete(slotOf(from) as string)
    this.remove(to)
    this.#bySlot.set(slot, node)
    shippedOver()
  }

  /** A folder was renamed: what is inside goes with it. */
  moveFolder (from: Place, to: Place): void {
    const source = slotOf(from)
    const target = slotOf(to)
    if (source === undefined || target === undefined) return
    for (const [slot, node] of [...this.#bySlot]) {
      if (!slot.startsWith(`${source}/`)) continue
      this.#bySlot.delete(slot)
      this.#bySlot.set(`${target}${slot.slice(source.length)}`, node)
    }
  }

  /** The names directly inside the folder at `place`. */
  namesIn (place: Place): string[] {
    const folder = place.kind === 'files' ? (place.key === '.' ? 'f:' : `f:${place.key}/`) : place.kind === 'memory' ? `m:${place.mount}/${place.key === '' ? '' : `${place.key}/`}` : undefined
    if (folder === undefined) return []
    return [...this.#bySlot.keys()].filter((slot) => slot.startsWith(folder) && !slot.slice(folder.length).includes('/')).map((slot) => slot.slice(folder.length))
  }
}
