// A pipe past stderr: `stdio[3]` and up. Both ends are a `PipeEnd`, and what one writes travels to the other as messages
// of the child's channel, so it keeps its order with output and the end of the child. A write waits once more than a
// window of it is unread. The parent's end is a `net.Socket`, as Node's is; the child reads and writes the descriptor
// with `fs`, or makes a `net.Socket` over it (`new Socket({ fd })`).

import type { TcpSocket } from '../../contracts/handles.js'
import { kHandleRef, trackHandle } from '../net/handle-ref.js'

/** The child's descriptors past stderr, on its global object: `fs` and `net` of the app's own copy read them there. */
export const PROCESS_PIPES = Symbol.for('orivon.process.pipes')

const WINDOW = 256 * 1024

interface Liveness { ref: () => void, unref: () => void }

export interface PipeFrames {
  /** `data` undefined ends what this end writes. */
  data (data?: Uint8Array): void
  /** This end has taken `bytes`, so the other may send more. */
  ack (bytes: number): void
}

export class PipeEnd {
  readonly #frames: PipeFrames
  readonly #liveness: Liveness | undefined
  readonly #inbox: Uint8Array[] = []
  readonly #readers: Array<() => void> = []
  readonly #writers: Array<() => void> = []
  #ended = false
  #finished = false
  #unread = 0

  constructor (frames: PipeFrames, liveness?: Liveness) {
    this.#frames = frames
    this.#liveness = liveness
  }

  receive (data?: Uint8Array): void {
    if (data === undefined) this.#ended = true
    else if (!this.#ended) this.#inbox.push(data)
    for (const wake of this.#readers.splice(0)) wake()
  }

  acked (bytes: number): void {
    this.#unread -= bytes
    for (const wake of this.#writers.splice(0)) wake()
  }

  /** The other end is gone: what waits to be written is dropped. */
  close (): void {
    this.#finished = true
    this.receive()
    this.acked(this.#unread)
  }

  /** Up to `length` bytes that are here: empty at the end, `undefined` when there are none yet. */
  readNow (length = Infinity): Uint8Array | undefined {
    const first = this.#inbox[0]
    if (first === undefined) return this.#ended ? new Uint8Array(0) : undefined
    const bytes = first.subarray(0, length)
    if (bytes.length === first.length) this.#inbox.shift()
    else this.#inbox[0] = first.subarray(bytes.length)
    this.#frames.ack(bytes.length)
    return bytes
  }

  /** The next bytes, empty at the end; `held` keeps the process running while it waits. */
  async read (length?: number, held = true): Promise<Uint8Array> {
    for (;;) {
      const bytes = this.readNow(length)
      if (bytes !== undefined) return bytes
      if (held) this.#liveness?.ref()
      await new Promise<void>((resolve) => { this.#readers.push(resolve) })
      if (held) this.#liveness?.unref()
    }
  }

  /** Sends `bytes` at once; the promise ends once the other end has room again. */
  async write (bytes: Uint8Array): Promise<void> {
    if (this.#finished) throw Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32, syscall: 'write' })
    this.#unread += bytes.length
    this.#frames.data(bytes.slice())
    while (this.#unread > WINDOW && !this.#finished) await new Promise<void>((resolve) => { this.#writers.push(resolve) })
  }

  end (): void {
    if (this.#finished) return
    this.#finished = true
    this.#frames.data()
  }

  /** The end as the handle a `net.Socket` is made over. */
  socketHandle (): TcpSocket {
    // The socket's pending read holds the process until it is unref'd or has ended.
    const reference = trackHandle(this.#liveness)
    let settle!: () => void
    const closed = new Promise<void>((resolve) => { settle = resolve })
    const readable = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const bytes = await this.read(undefined, false)
        if (bytes.length === 0) { controller.close(); reference.release() } else controller.enqueue(bytes)
      }
    }, { highWaterMark: 0 })
    const writable = new WritableStream<Uint8Array>({
      write: async (chunk) => { await this.write(chunk) },
      close: () => { this.end() },
      abort: () => { this.end() }
    })
    return {
      [kHandleRef]: reference.set,
      id: 'orivon-pipe',
      closed,
      close: async () => { this.end(); reference.release(); settle() },
      readable,
      writable,
      setNoDelay: async () => {},
      setKeepAlive: async () => {}
    } as unknown as TcpSocket
  }
}
