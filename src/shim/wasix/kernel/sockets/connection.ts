// The bytes of a connected stream, both ways, over one TCP socket of orivon.net or one end of a loopback pair. Input is
// read only while less than the receive buffer is held, so a slow program holds its peer back as a real socket does;
// output is counted until the writer takes it, so a fast program waits or is told AGAIN, and nothing grows unbounded.

import type { TcpSocket } from '../../../../contracts/handles.js'
import { releaseBehindWrites } from '../../../wasi-p2/release.js'
import { E, socketErrno } from './errnos.js'

export interface ConnectionLimits {
  readonly receive: () => number
  readonly send: () => number
  readonly onInput: () => void
  readonly onRoom: () => void
}

/** How long closing a socket that wrote waits for its peer before the handle is closed anyway. */
const CLOSE_GRACE_MS = 5_000

export class Connection {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>
  #chunks: Uint8Array[] = []
  #held = 0
  #inFlight = 0
  #wrote = false
  #drained: (() => void) | undefined
  readonly #peerEnded: Promise<void>
  #ended = false
  #readShut = false
  #writeShut = false
  /** The errno the next receive or send reports once, then the end. */
  error = 0

  constructor (readonly handle: TcpSocket, private readonly limits: ConnectionLimits) {
    this.#reader = handle.readable.getReader()
    this.#writer = handle.writable.getWriter()
    this.#peerEnded = this.#pump()
    this.#writer.closed.catch((error: unknown) => { this.#failed(error) })
  }

  get available (): number { return this.#held }
  get ended (): boolean { return this.#ended || this.#readShut }
  get readShut (): boolean { return this.#readShut }
  get writeShut (): boolean { return this.#writeShut }
  get room (): number { return Math.max(0, this.limits.send() - this.#inFlight) }

  async #pump (): Promise<void> {
    try {
      for (;;) {
        while (this.#held >= this.limits.receive() && !this.#readShut) await new Promise<void>((resolve) => { this.#drained = resolve })
        const { done, value } = await this.#reader.read()
        if (done) break
        // After SHUT_RD the peer goes on sending, and what arrives is thrown away, as Linux does.
        if (value.length === 0 || this.#readShut) continue
        this.#chunks.push(value)
        this.#held += value.length
        this.limits.onInput()
      }
    } catch (error) {
      this.#failed(error)
    } finally {
      this.#ended = true
      this.limits.onInput()
    }
  }

  #failed (error: unknown): void {
    if (this.#writeShut && this.#readShut) return
    const errno = socketErrno(error)
    this.error = errno === E.IO ? E.CONNRESET : errno
    this.limits.onInput()
    this.limits.onRoom()
  }

  /** Up to `max` bytes, from the front; a peek leaves them. */
  take (max: number, peek: boolean): Uint8Array {
    const size = Math.min(max, this.#held)
    const out = new Uint8Array(size)
    let filled = 0
    for (let index = 0; filled < size; index++) {
      const chunk = this.#chunks[index] as Uint8Array
      const part = Math.min(chunk.length, size - filled)
      out.set(chunk.subarray(0, part), filled)
      filled += part
    }
    if (!peek) this.#drop(size)
    return out
  }

  #drop (count: number): void {
    let left = count
    let whole = 0
    while (whole < this.#chunks.length && (this.#chunks[whole] as Uint8Array).length <= left) left -= (this.#chunks[whole++] as Uint8Array).length
    this.#chunks.splice(0, whole)
    if (left > 0) this.#chunks[0] = (this.#chunks[0] as Uint8Array).subarray(left)
    this.#held -= count
    this.#wake()
  }

  #wake (): void {
    const drained = this.#drained
    this.#drained = undefined
    drained?.()
  }

  /** Takes as much of `data` as there is room for, and answers how much that was. */
  write (data: Uint8Array): number {
    const size = Math.min(data.length, this.room)
    if (size === 0) return 0
    this.#inFlight += size
    this.#wrote = true
    this.#writer.write(data.slice(0, size)).then(() => {
      this.#inFlight -= size
      this.limits.onRoom()
    }, (error: unknown) => {
      this.#inFlight -= size
      this.#failed(error)
      this.limits.onRoom()
    })
    return size
  }

  shutRead (): void {
    this.#readShut = true
    this.#wake()
    this.limits.onInput()
  }

  shutWrite (): void {
    if (this.#writeShut) return
    this.#writeShut = true
    this.#writer.close().catch(() => {})
    this.limits.onRoom()
  }

  /**
   * Gives the socket back. Unread input, or a linger of zero, resets the peer as close() does on Linux; otherwise what
   * was written goes out first. Settles once the write side is closed.
   */
  close (reset: boolean): Promise<void> {
    const release = (): void => {
      this.#reader.cancel().catch(() => {})
      this.handle.close().catch(() => {})
    }
    const unread = this.#held > 0 && !this.#readShut
    this.#chunks = []
    this.#held = 0
    this.#wake()
    if (reset || unread) {
      this.#writer.abort(Object.assign(new Error('reset'), { code: 'reset' })).catch(() => {})
      release()
      return Promise.resolve()
    }
    if (this.#wrote && !this.#writeShut) {
      this.#writeShut = true
      return releaseBehindWrites({ writer: this.#writer, peerEnded: this.#peerEnded, release, graceMs: CLOSE_GRACE_MS })
    }
    if (!this.#writeShut) this.#writer.close().catch(() => {})
    release()
    return Promise.resolve()
  }
}
