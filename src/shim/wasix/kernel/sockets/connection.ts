// The bytes of a connected stream, both ways, over one TCP socket of orivon.net or one end of a loopback pair. Input is
// read only while less than the receive buffer is held, so a slow program holds its peer back as a real socket does;
// output is counted until the writer takes it, so a fast program waits or is told AGAIN, and nothing grows unbounded.
// Closing answers at once: what was written goes on by itself (../../../wasi-p2/release.ts).

import type { TcpSocket } from '../../../../contracts/handles.js'
import { resetConnection } from '../browser-members.js'
import { releaseBehindWrites, STALL_MS, within, WRITE_FENCE_MS } from '../../../wasi-p2/release.js'
import type { Budget } from '../budget.js'
import { ByteQueue } from '../bytes.js'
import { LIMITS } from '../limits.js'
import { E, socketErrno } from './errnos.js'

export interface ConnectionLimits {
  readonly receive: () => number
  readonly send: () => number
  /** What this socket shares with the family's other pipes and sockets. */
  readonly budget: Budget
  readonly onInput: () => void
  readonly onRoom: () => void
}

/** Writes handed to the writer and not yet settled; what comes meanwhile is joined into one. */
const MOST_HANDED = 4
/** How long what was written before a reset for unread input is given to go out: on Linux most of it is on the wire before close() is called. */
const BEFORE_RESET_MS = 1_000

export class Connection {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>
  readonly #input = new ByteQueue()
  readonly #output = new ByteQueue()
  /** Bytes accepted from the program and not yet taken by the writer. */
  #inFlight = 0
  #handed = 0
  /** When the writer last took something. */
  #progress = performance.now()
  #wrote = false
  #drained: (() => void) | undefined
  #ended = false
  #finished = false
  #readShut = false
  #writeShut = false
  #released = false
  /** The program closed it, and the peer has sent more since, or had sent what nobody read. */
  #closed = false
  #sentToNobody = false
  /** The write handed last. */
  #lastWrite: Promise<unknown> = Promise.resolve()
  /** The errno the next receive or send reports once, then the end. */
  error = 0
  #broken = false

  constructor (readonly handle: TcpSocket, private readonly limits: ConnectionLimits) {
    this.#reader = handle.readable.getReader()
    this.#writer = handle.writable.getWriter()
    void this.#pump()
    this.#writer.closed.catch((error: unknown) => { this.#failed(error) })
  }

  get available (): number { return this.#input.length }
  get unsent (): number { return this.#inFlight }
  get ended (): boolean { return this.#ended || this.#readShut }
  /** The peer ended its side, and everything it wrote before has arrived. */
  get finished (): boolean { return this.#finished }
  get readShut (): boolean { return this.#readShut }
  /** Nothing more goes out: the program shut its side, or the connection broke. */
  get writeShut (): boolean { return this.#writeShut || this.#broken }
  /** The peer reset it or it failed: no connection any more, whether or not the program has read of it. */
  get broken (): boolean { return this.#broken }
  /** No connection any more: it was reset, or both sides ended and nothing is left to go out. */
  get over (): boolean { return this.#broken || (this.#writeShut && this.#finished && this.#inFlight === 0) }
  get room (): number { return Math.max(0, Math.min(this.limits.send() - this.#inFlight, this.limits.budget.roomFor(this.#inFlight))) }

  get #full (): boolean {
    return this.#input.length >= this.limits.receive() || this.limits.budget.roomFor(this.#input.length) <= 0
  }

  async #pump (): Promise<void> {
    try {
      for (;;) {
        while (this.#full && !this.#readShut) await new Promise<void>((resolve) => { this.#drained = resolve })
        const { done, value } = await this.#reader.read()
        if (done) { this.#finished = true; break }
        if (this.#closed && value.length > 0) this.#sentToNobody = true
        // After SHUT_RD the peer goes on sending, and what arrives is thrown away, as Linux does.
        if (value.length === 0 || this.#readShut) continue
        this.#input.push(value)
        this.limits.budget.take(value.length)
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
    // Its reader and its writer both hear of a reset, and the program is told once.
    if (this.#released || this.#broken || (this.#writeShut && this.#readShut)) return
    this.#broken = true
    const errno = socketErrno(error)
    // A reset behind the peer's own end is a broken pipe to who writes, as on Linux.
    this.error = (errno !== E.IO && errno !== E.CONNRESET ? errno : this.#finished ? E.PIPE : E.CONNRESET) as number
    this.limits.onInput()
    this.limits.onRoom()
  }

  /** Up to `max` bytes, from the front; a peek leaves them. */
  take (max: number, peek: boolean): Uint8Array {
    const out = this.#input.take(max, peek)
    if (!peek) {
      this.limits.budget.give(out.length)
      this.#wake()
    }
    return out
  }

  #wake (): void {
    const drained = this.#drained
    this.#drained = undefined
    drained?.()
  }

  /** Takes as much of `data` as there is room for, or all of it, and answers how much that was. */
  write (data: Uint8Array, whole = false): number {
    const size = whole ? data.length : Math.min(data.length, this.room)
    if (size === 0) return 0
    this.#inFlight += size
    this.limits.budget.take(size)
    this.#wrote = true
    this.#output.push(data.subarray(0, size))
    this.#feed(MOST_HANDED)
    return size
  }

  #feed (most: number): void {
    while (this.#handed < most && this.#output.length > 0) {
      const piece = this.#output.take(LIMITS.writePieceBytes)
      this.#handed++
      this.#lastWrite = this.#writer.write(piece).then(() => {
        this.#progress = performance.now()
        this.#settled(piece.length)
        this.#feed(MOST_HANDED)
        this.limits.onRoom()
      }, (error: unknown) => {
        this.#discardOutput()
        this.#settled(piece.length)
        this.#failed(error)
        this.limits.onRoom()
      })
    }
  }

  #settled (bytes: number): void {
    this.#handed--
    // A socket already given back has given its bytes back too.
    if (this.#released) return
    this.#inFlight -= bytes
    this.limits.budget.give(bytes)
  }

  #discardOutput (): void {
    const bytes = this.#output.length
    this.#output.clear()
    if (this.#released) return
    this.#inFlight -= bytes
    this.limits.budget.give(bytes)
  }

  shutRead (): void {
    this.#readShut = true
    this.#wake()
    this.limits.onInput()
  }

  shutWrite (): void {
    if (this.#writeShut) return
    this.#writeShut = true
    this.#feed(Infinity)
    this.#writer.close().catch(() => {})
    this.limits.onRoom()
  }

  #release (after?: Promise<void>): void {
    if (this.#released) return
    this.#released = true
    this.#output.clear()
    this.limits.budget.give(this.#inFlight)
    this.#inFlight = 0
    this.#reader.cancel().catch(() => {})
    const close = (): void => { this.handle.close().catch(() => {}) }
    if (after === undefined) close()
    else void after.then(close)
  }

  /**
   * Gives the socket back, at once for the program. Unread input, or a linger of zero, resets the peer as close() does
   * on Linux, and so does whatever the peer sends after it; what was written goes out first, but for a linger of zero.
   * The promise settles once it has gone.
   */
  async close (reset: boolean): Promise<void> {
    const unread = this.#input.length > 0 && !this.#readShut
    this.#closed = true
    this.limits.budget.give(this.#input.length)
    this.#input.clear()
    this.#readShut = true
    this.#wake()
    if (reset || (unread && !this.#wrote)) {
      this.#release(resetConnection(this.handle, this.#writer))
      return
    }
    if (!this.#wrote) {
      if (!this.#writeShut) this.#writer.close().catch(() => {})
      this.#release()
      return
    }
    this.#feed(Infinity)
    if (unread) {
      // No end is sent: the peer reads what was written, and then hears that the rest of its own was not read.
      await within(this.#lastWrite, BEFORE_RESET_MS)
      await new Promise<void>((resolve) => { setTimeout(resolve, WRITE_FENCE_MS) })
      this.#release(resetConnection(this.handle, this.#writer))
      return
    }
    this.#writeShut = true
    this.#progress = performance.now()
    await releaseBehindWrites({
      writer: this.#writer,
      release: () => { this.#release(this.#sentToNobody ? resetConnection(this.handle, this.#writer) : undefined) },
      reset: (this.handle as { reset?: () => Promise<void> }).reset?.bind(this.handle),
      graceMs: STALL_MS,
      lastProgress: () => this.#progress
    })
  }
}
