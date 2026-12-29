// A pipe: two open files over one conduit. The end of input comes when the last descriptor of the writing end closes
// (in this process or a child's), and a write fails once the last of the reading end has.

import { Filetype } from '../../../wasi/memory.js'
import type { Budget } from '../budget.js'
import { E, fail } from '../errno.js'
import { writeInPieces } from '../pieces.js'
import { LOOK, type SharedReads, type TakesPosted } from '../../shared-reads.js'
import { Place } from '../placed.js'
import type { Call, Readiness } from '../types.js'
import { Conduit } from './conduit.js'
import { IDLE, KernelFile, RIGHT } from './open-file.js'

const SHARED = RIGHT.FD_SYNC | RIGHT.FD_DATASYNC | RIGHT.POLL | RIGHT.SOCK_SEND | RIGHT.FDSTAT_SET_FLAGS | RIGHT.FILESTAT_GET

export abstract class PipeEnd extends KernelFile {
  readonly kind = 'pipe' as const
  readonly filetype = Filetype.UNKNOWN
  readonly tellsAll = true
  protected readonly conduit: Conduit
  readonly #stop: () => void

  constructor (conduit: Conduit, rights: bigint) {
    super(rights)
    this.conduit = conduit
    this.#stop = conduit.onChange(() => this.changed())
  }

  abstract readonly end: 'read' | 'write'

  /** The queue between the two ends, for a kernel's part that stands at the other. */
  get pipe (): Conduit { return this.conduit }

  get capacity (): number { return this.conduit.capacity }

  /** The bytes a write takes now without waiting. */
  get room (): number { return this.conduit.room }

  /** Whether `other` is an end of the same pipe. */
  joins (other: PipeEnd): boolean { return other.conduit === this.conduit }
  resize (capacity: number): void { this.conduit.resize(capacity) }

  protected detach (): void {
    this.#stop()
  }
}

class PipeReader extends PipeEnd {
  readonly end = 'read'

  constructor (conduit: Conduit) {
    super(conduit, SHARED | RIGHT.FD_READ)
  }

  readiness (): Readiness {
    const { conduit } = this
    return { ...IDLE, readable: conduit.hasInput, hangup: conduit.ended, available: conduit.bytes, inputEdge: conduit.inputEdge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    return (await this.conduit.receive(call, max, { dontWait: this.nonBlocking })).data
  }

  /** What waits to be read, left where it is: `tee`. */
  async peek (call: Call, max: number, dontWait: boolean): Promise<Uint8Array> {
    return (await this.conduit.receive(call, max, { dontWait: dontWait || this.nonBlocking, peek: true })).data
  }

  async write (): Promise<number> {
    throw fail(E.BADF)
  }

  override release (): void {
    this.detach()
    this.conduit.breakOff()
  }
}

class PipeWriter extends PipeEnd implements TakesPosted {
  readonly end = 'write'
  readonly #stopBudget: () => void
  readonly #place = new Place(() => ({ look: LOOK.ASK, room: this.conduit.broken || this.conduit.ended ? 0 : this.conduit.room }), this)

  constructor (conduit: Conduit) {
    super(conduit, SHARED | RIGHT.FD_WRITE)
    this.#stopBudget = conduit.budget.onChange(() => this.changed())
  }

  placeIn (reads: SharedReads): number | undefined { return this.#place.in(reads) }

  /** Bytes for a reader that went meanwhile are lost with what it had not read. */
  takePosted (data: Uint8Array): void { this.conduit.deliver(data) }

  override changed (): void {
    this.#place.tell()
    super.changed()
  }

  readiness (): Readiness {
    const { conduit } = this
    return { ...IDLE, writable: conduit.hasRoom, hangup: conduit.broken, error: conduit.broken ? E.PIPE : 0, outputEdge: conduit.outputEdge, available: conduit.bytes }
  }

  async read (): Promise<Uint8Array> {
    throw fail(E.BADF)
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    // Nothing to write is no write: it does not ask whether anyone reads.
    if (data.length === 0) return 0
    return await this.conduit.send(call, data, { dontWait: this.nonBlocking })
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  override release (): void {
    this.#place.close()
    this.#stopBudget()
    this.detach()
    this.conduit.end()
  }
}

/** One end of a pipe whose other the kernel holds. */
export function pipeEnd (conduit: Conduit, end: 'read' | 'write'): KernelFile {
  return end === 'read' ? new PipeReader(conduit) : new PipeWriter(conduit)
}

export function createPipe (budget?: Budget): readonly [reading: KernelFile, writing: KernelFile] {
  const conduit = new Conduit(false, budget)
  return [new PipeReader(conduit), new PipeWriter(conduit)]
}
