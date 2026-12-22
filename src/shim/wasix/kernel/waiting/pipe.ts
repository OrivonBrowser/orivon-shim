// A pipe: two open files over one conduit. The end of input comes when the last descriptor of the writing end closes
// (in this process or a child's), and a write fails once the last of the reading end has.

import { Filetype } from '../../../wasi/memory.js'
import type { Budget } from '../budget.js'
import { E, fail } from '../errno.js'
import { writeInPieces } from '../pieces.js'
import type { Call, Readiness } from '../types.js'
import { Conduit } from './conduit.js'
import { IDLE, KernelFile, RIGHT } from './open-file.js'

const SHARED = RIGHT.FD_SYNC | RIGHT.FD_DATASYNC | RIGHT.POLL | RIGHT.SOCK_SEND | RIGHT.FDSTAT_SET_FLAGS | RIGHT.FILESTAT_GET

abstract class PipeEnd extends KernelFile {
  readonly kind = 'pipe' as const
  readonly filetype = Filetype.UNKNOWN
  protected readonly conduit: Conduit
  readonly #stop: () => void

  constructor (conduit: Conduit, rights: bigint) {
    super(rights)
    this.conduit = conduit
    this.#stop = conduit.onChange(() => this.changed())
  }

  protected detach (): void {
    this.#stop()
  }
}

class PipeReader extends PipeEnd {
  constructor (conduit: Conduit) {
    super(conduit, SHARED | RIGHT.FD_READ)
  }

  readiness (): Readiness {
    const { conduit } = this
    return { ...IDLE, readable: conduit.hasInput, hangup: conduit.ended, readClosed: conduit.ended, available: conduit.bytes, inputEdge: conduit.inputEdge }
  }

  async read (call: Call, max: number): Promise<Uint8Array> {
    return (await this.conduit.receive(call, max, { dontWait: this.nonBlocking })).data
  }

  async write (): Promise<number> {
    throw fail(E.BADF)
  }

  override release (): void {
    this.detach()
    this.conduit.breakOff()
  }
}

class PipeWriter extends PipeEnd {
  readonly #stopBudget: () => void

  constructor (conduit: Conduit) {
    super(conduit, SHARED | RIGHT.FD_WRITE)
    this.#stopBudget = conduit.budget.onChange(() => this.changed())
  }

  readiness (): Readiness {
    const { conduit } = this
    return { ...IDLE, writable: conduit.hasRoom, hangup: conduit.broken, error: conduit.broken ? E.PIPE : 0, outputEdge: conduit.outputEdge }
  }

  async read (): Promise<Uint8Array> {
    throw fail(E.BADF)
  }

  async write (call: Call, data: Uint8Array): Promise<number> {
    return await this.conduit.send(call, data, { dontWait: this.nonBlocking })
  }

  async writeFrom (call: Call, length: number, slice: (from: number, to: number) => Uint8Array): Promise<number> {
    return await writeInPieces(length, slice, async (piece) => await this.write(call, piece))
  }

  override release (): void {
    this.#stopBudget()
    this.detach()
    this.conduit.end()
  }
}

export function createPipe (budget?: Budget): readonly [reading: KernelFile, writing: KernelFile] {
  const conduit = new Conduit(false, budget)
  return [new PipeReader(conduit), new PipeWriter(conduit)]
}
