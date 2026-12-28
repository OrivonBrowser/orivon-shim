// The limit on what a closed connection still waits to send. A client that takes nothing keeps a write open for as long
// as it likes (contracts/ipc.ts), and a socket that is carried elsewhere has no program left to destroy it.

/** How long a closed connection may go without its other end taking anything before what is unsent is given up. */
export const LINGER_IDLE_MS = 30_000

export interface Linger {
  /** Something was taken: the wait starts over. */
  moved (): void
  stop (): void
}

/** Runs `give` once `LINGER_IDLE_MS` pass with no `moved`. */
export function linger (give: () => void): Linger {
  let timer: ReturnType<typeof setTimeout> | undefined
  let over = false
  const moved = (): void => {
    if (over) return
    clearTimeout(timer)
    timer = setTimeout(() => { over = true; give() }, LINGER_IDLE_MS)
  }
  moved()
  return { moved, stop: () => { over = true; clearTimeout(timer) } }
}

interface Closing {
  readonly writableFinished: boolean
  once (event: 'finish' | 'close', listener: () => void): unknown
}

/**
 * Ends `socket` after its last write, then releases it. Where the other end takes nothing for `LINGER_IDLE_MS`, it is
 * released with what is unsent. Call `moved` on the result as each write is taken.
 */
export function endThenDestroy (socket: Closing, end: () => void, destroy: () => void): Linger {
  if (socket.writableFinished) {
    end()
    destroy()
    return { moved: () => {}, stop: () => {} }
  }
  const waiting = linger(destroy)
  socket.once('finish', () => { waiting.stop(); destroy() })
  socket.once('close', () => { waiting.stop() })
  end()
  return waiting
}
