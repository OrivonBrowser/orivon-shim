// The connections a listener holds for accept: the outside ones, taken from orivon.net only while there is room, and
// the family's own, whose connect waits for room as a real one waits out a full backlog.

import type { TcpSocket } from '../../../../contracts/handles.js'
import { LinkEnd } from './link.js'
import { resetConnection } from '../browser-members.js'
import { E } from './errnos.js'
import { PathError } from '../../../wasi/fds.js'

/** The most a program may queue, whatever it asks for. */
const MOST_BACKLOG = 1024

/** What waits to be accepted: a connection from outside, or the end of one from a program of the family. */
export type Incoming = TcpSocket | LinkEnd

interface Waiting {
  readonly handle: Incoming
  readonly queued: () => void
  readonly refused: (error: Error) => void
}

export class AcceptQueue {
  readonly #queue: Incoming[] = []
  readonly #waiting: Waiting[] = []
  #backlog = 1
  #closed = false
  /** The errno accept reports once the outside listener has failed. */
  failure = 0
  /** What an outside listener does once there is room again. */
  onRoom: (() => void) | undefined

  constructor (private readonly onChange: () => void) {}

  get length (): number { return this.#queue.length }

  set backlog (value: number) {
    this.#backlog = Math.min(MOST_BACKLOG, Math.max(1, value))
    this.#refill()
  }

  get full (): boolean { return this.#queue.length > this.#backlog }

  /** A connection from a program of the family; settles once it is queued, and fails once the listener is gone. */
  async offer (handle: Incoming, signal: AbortSignal): Promise<void> {
    if (this.#closed || signal.aborted) throw new PathError(E.CONNREFUSED as number)
    if (!this.full) { this.push(handle); return }
    // A connect given up leaves the line at once, so a program cannot grow it by connecting and closing.
    await new Promise<void>((resolve, reject) => {
      const entry = { handle, queued: resolve, refused: reject }
      this.#waiting.push(entry)
      signal.addEventListener('abort', () => {
        const at = this.#waiting.indexOf(entry)
        if (at === -1) return
        this.#waiting.splice(at, 1)
        reject(new PathError(E.CONNREFUSED as number))
      }, { once: true })
    })
  }

  push (handle: Incoming): void {
    this.#queue.push(handle)
    this.onChange()
  }

  fail (errno: number): void {
    this.failure = errno
    this.onChange()
  }

  take (): Incoming | undefined {
    const next = this.#queue.shift()
    if (next !== undefined) this.#refill()
    return next
  }

  #refill (): void {
    while (!this.full) {
      const next = this.#waiting.shift()
      if (next === undefined) break
      this.push(next.handle)
      next.queued()
    }
    if (!this.full) this.onRoom?.()
  }

  /** Resets every connection not yet accepted, which it answers, and refuses those still waiting. */
  close (): readonly Incoming[] {
    this.#closed = true
    const reset = this.#queue.splice(0)
    for (const handle of reset) {
      const sent = handle instanceof LinkEnd ? handle.reset() : resetConnection(handle)
      const close = (): void => { handle.close().catch(() => {}) }
      if (sent === undefined) close()
      else void sent.then(close)
    }
    for (const { refused } of this.#waiting.splice(0)) refused(new PathError(E.CONNREFUSED as number))
    return reset
  }
}
