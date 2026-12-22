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

export interface Relayed {
  /** The stream to transfer. */
  readonly stream: WritableStream<unknown>
  /** Chunks that arrived from the Worker. */
  readonly arrived: () => number
  /** Resolves once `count` chunks are written, the stream is over, or WRITTEN_WAIT_MS has passed; `undefined` when there is nothing to wait for. */
  readonly written: (count: number) => Promise<void> | undefined
}

/** The page's end: `real` is written from the stream that is transferred, and `over` is told once, when it closed, aborted or failed. */
export function relayWritable (real: WritableStream<unknown>, over: (error?: unknown) => void): Relayed {
  const writer = real.getWriter()
  let arrived = 0
  let made = 0
  let done = false
  const waiting = new Set<() => void>()
  const wake = (): void => { for (const check of [...waiting]) check() }
  const finish = (error?: unknown): void => {
    if (done) return
    done = true
    over(error)
    wake()
  }
  const stream = new WritableStream<unknown>({
    start (controller) {
      writer.closed.catch((error: unknown) => { controller.error(error); finish(error) })
    },
    // Answered when `real` has room for more, so its own queue is what holds the Worker back; a failure is `closed`'s to tell.
    async write (chunk) {
      arrived++
      const settled = (): void => { made++; wake() }
      writer.write(chunk).then(settled, settled)
      await writer.ready
    },
    async close () {
      try {
        await writer.close()
      } catch (error) {
        finish(error)
        throw error
      }
      finish()
    },
    async abort (reason) {
      try {
        await writer.abort(reason)
      } finally {
        finish()
      }
    }
  })
  return {
    stream,
    arrived: () => arrived,
    written: (count) => {
      if (done || made >= count) return undefined
      return new Promise<void>((resolve) => {
        const check = (): void => {
          if (!done && made < count) return
          clearTimeout(timer)
          waiting.delete(check)
          resolve()
        }
        const timer = setTimeout(() => { waiting.delete(check); resolve() }, WRITTEN_WAIT_MS)
        waiting.add(check)
      })
    }
  }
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
