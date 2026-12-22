// The connections a listener holds for accept: the outside ones, taken from orivon.net only while there is room, and
// the family's own, whose connect waits for room as a real one waits out a full backlog.

import type { TcpServer, TcpSocket } from '../../../../contracts/handles.js'
import { E, socketErrno } from './errnos.js'
import { PathError } from '../../../wasi/fds.js'

/** The most a program may queue, whatever it asks for. */
const MOST_BACKLOG = 1024

export class AcceptQueue {
  readonly #queue: TcpSocket[] = []
  readonly #waiting: Array<{ readonly handle: TcpSocket, readonly queued: () => void, readonly refused: (error: Error) => void }> = []
  #backlog = 1
  #closed = false
  #drained: (() => void) | undefined
  #reader: ReadableStreamDefaultReader<TcpSocket> | undefined
  /** The errno accept reports once the outside listener has failed. */
  failure = 0

  constructor (private readonly onChange: () => void) {}

  get length (): number { return this.#queue.length }

  set backlog (value: number) {
    this.#backlog = Math.min(MOST_BACKLOG, Math.max(1, value))
    this.#refill()
  }

  get #full (): boolean { return this.#queue.length > this.#backlog }

  /** A connection from a program of the family; settles once it is queued, and fails once the listener is gone. */
  async offer (handle: TcpSocket): Promise<void> {
    if (this.#closed) throw new PathError(E.CONNREFUSED)
    if (!this.#full) { this.#push(handle); return }
    await new Promise<void>((resolve, reject) => { this.#waiting.push({ handle, queued: resolve, refused: reject }) })
  }

  #push (handle: TcpSocket): void {
    this.#queue.push(handle)
    this.onChange()
  }

  take (): TcpSocket | undefined {
    const next = this.#queue.shift()
    if (next !== undefined) this.#refill()
    return next
  }

  #refill (): void {
    while (!this.#full && this.#waiting.length > 0) {
      const next = this.#waiting.shift() as typeof this.#waiting[number]
      this.#push(next.handle)
      next.queued()
    }
    const drained = this.#drained
    this.#drained = undefined
    drained?.()
  }

  async pump (server: TcpServer): Promise<void> {
    this.#reader = server.connections.getReader()
    try {
      for (;;) {
        while (this.#full && !this.#closed) await new Promise<void>((resolve) => { this.#drained = resolve })
        if (this.#closed) return
        const { done, value } = await this.#reader.read()
        if (done) break
        if (this.#closed) { value.close().catch(() => {}); return }
        this.#push(value)
      }
    } catch (error) {
      this.failure = socketErrno(error)
      this.onChange()
    } finally {
      this.#reader.releaseLock()
      this.#reader = undefined
    }
  }

  /** Resets every connection not yet accepted and refuses those still waiting. */
  close (): void {
    this.#closed = true
    for (const handle of this.#queue.splice(0)) {
      handle.writable.abort(Object.assign(new Error('reset'), { code: 'reset' })).catch(() => {})
      handle.close().catch(() => {})
    }
    for (const { refused } of this.#waiting.splice(0)) refused(new PathError(E.CONNREFUSED))
    this.#reader?.cancel().catch(() => {})
    this.#drained?.()
  }
}
