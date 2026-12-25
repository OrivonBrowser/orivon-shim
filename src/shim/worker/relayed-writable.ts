// The two ends of a WritableStream a Worker writes and its page owns. The stream crosses whole (a transfer), so a write in
// the Worker answers once its chunk is posted, not once the page has made it, and a call on the port may arrive before
// chunks posted ahead of it. Two things keep a Worker's stream the page's own: `close()` and `abort()` in the Worker answer
// when the page has made them, and a handle's `close` says how many chunks went before it, for the page to wait for.

/** What stands for a WritableStream in a message; `stream` is in its transfer list. */
export interface WritableDescriptor {
  readonly __orivonWritable: number
  readonly stream: WritableStream<unknown>
}

export function isWritableDescriptor (value: unknown): value is WritableDescriptor {
  return typeof value === 'object' && value !== null && typeof (value as { __orivonWritable?: unknown }).__orivonWritable === 'number'
}

/** How long a handle's close waits for chunks written before it: a peer that takes none of them does not hold it. */
export const WRITTEN_WAIT_MS = 500

export interface Written {
  /** Chunks that arrived from the Worker. */
  readonly arrived: number
  /** Resolves once `count` chunks are written, the stream is over, or WRITTEN_WAIT_MS has passed; `undefined` when there is nothing to wait for. */
  readonly written: (count: number) => Promise<void> | undefined
}

/** What the page's end of a Worker's stream has written, and whether it is over. */
export class WrittenCount implements Written {
  arrived = 0
  #made = 0
  #done = false
  readonly #waiting = new Set<() => void>()
  readonly #over: (error?: unknown) => void

  /** `over` is told once, by the first `finish`. */
  constructor (over: (error?: unknown) => void) { this.#over = over }

  #wake (): void { for (const check of [...this.#waiting]) check() }

  made (): void {
    this.#made++
    this.#wake()
  }

  finish (error?: unknown): void {
    if (this.#done) return
    this.#done = true
    this.#over(error)
    this.#wake()
  }

  written (count: number): Promise<void> | undefined {
    if (this.#done || this.#made >= count) return undefined
    return new Promise<void>((resolve) => {
      const check = (): void => {
        if (!this.#done && this.#made < count) return
        clearTimeout(timer)
        this.#waiting.delete(check)
        resolve()
      }
      const timer = setTimeout(() => { this.#waiting.delete(check); resolve() }, WRITTEN_WAIT_MS)
      this.#waiting.add(check)
    })
  }
}

export interface Relayed {
  /** The stream to transfer. */
  readonly stream: WritableStream<unknown>
  readonly written: Written
}

/** The page's end: `real` is written from the stream that is transferred, and `over` is told once, when it closed, aborted or failed. */
export function relayWritable (real: WritableStream<unknown>, over: (error?: unknown) => void): Relayed {
  const writer = real.getWriter()
  const written = new WrittenCount(over)
  const stream = new WritableStream<unknown>({
    start (controller) {
      writer.closed.catch((error: unknown) => { controller.error(error); written.finish(error) })
    },
    // Answered when `real` has room for more, so its own queue is what holds the Worker back; a failure is `closed`'s to tell.
    async write (chunk) {
      written.arrived++
      const settled = (): void => { written.made() }
      writer.write(chunk).then(settled, settled)
      await writer.ready
    },
    async close () {
      try {
        await writer.close()
      } catch (error) {
        written.finish(error)
        throw error
      }
      written.finish()
    },
    async abort (reason) {
      try {
        await writer.abort(reason)
      } finally {
        written.finish()
      }
    }
  })
  return { stream, written }
}

export interface Sending {
  /** The stream the Worker's code writes. */
  readonly stream: WritableStream<unknown>
  /** Chunks posted so far. */
  readonly sent: () => number
  /** The page's word that its stream is over. */
  readonly over: (error?: unknown) => void
}

/** The Worker's end of a transferred stream. */
export function sendingWritable (transferred: WritableStream<unknown>): Sending {
  const writer = transferred.getWriter()
  let sent = 0
  let over: (error?: unknown) => void = () => {}
  const told = new Promise<void>((resolve, reject) => {
    over = (error) => { if (error === undefined) resolve(); else reject(error as Error) }
  })
  told.catch(() => {})
  const stream = new WritableStream<unknown>({
    start (controller) {
      writer.closed.catch((error: unknown) => { controller.error(error) })
    },
    async write (chunk) {
      await writer.write(chunk)
      sent++
    },
    async close () {
      await writer.close()
      await told
    },
    async abort (reason) {
      await writer.abort(reason)
      await told.catch(() => {})
    }
  })
  return { stream, sent: () => sent, over }
}
