// Giving back a connected orivon.net socket the program wrote to, without losing what it wrote. A handle close travels
// the control channel, apart from the port that relays the stream's writes, and was measured to end the real socket
// before an already-flushed write had landed (tests/tcp-dispose-race.test.ts). Closing the writable stream keeps the
// FIN behind every write queued on it, and time is the only fence past that: a transferred stream settles when a chunk
// is posted, so a write cannot be seen to land. The handle is closed after the peer has ended its side or the grace
// has passed, never sooner than the fence. A peer that takes nothing for the whole grace is given up on with a reset,
// so that it never reads a cut stream as a whole one. The handle is closed whether or not the reset is ever answered.

/** The least a socket that wrote waits after its writer's close before its handle is closed, whatever its peer has done. */
const WRITE_FENCE_MS = 250
/** How long a write that does not move is waited for: from the last byte taken, not from the close. */
export const STALL_MS = 10_000
/** How long a program's end waits for the reset of a given-up socket to reach the broker. */
const RESET_MS = 1_000

export interface WrittenSocket {
  readonly writer: WritableStreamDefaultWriter<Uint8Array>
  /** Settles once the peer has ended its side, or the socket has failed. */
  readonly peerEnded: Promise<unknown>
  /** Closes the handle and gives up the read side. */
  readonly release: () => void
  /** The handle's own reset (`TcpSocket.reset`), which drops a write under way; without it the writer is aborted. */
  readonly reset?: (() => Promise<void>) | undefined
  readonly graceMs: number
  readonly fenceMs?: number
  /** When a write last settled, on `performance.now()`'s clock. */
  readonly lastProgress?: () => number
}

/** Settles `promise`, or after `ms`; the timer goes with whichever comes first. */
async function within (promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([promise.catch(() => {}), new Promise<void>((resolve) => { timer = setTimeout(resolve, ms) })])
  clearTimeout(timer)
}

/**
 * Settles once what was written has gone, or has been given up: the caller's program may end then. `release` follows
 * later, in the background.
 */
export async function releaseBehindWrites ({ writer, peerEnded, release, reset, graceMs, fenceMs = WRITE_FENCE_MS, lastProgress }: WrittenSocket): Promise<void> {
  const began = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  writer.close().catch(() => {})
  // Not the close above: a writer already closing refuses a second one at once, long before its writes have gone.
  const closed = writer.closed.then(() => true, () => true)
  const stalled = new Promise<boolean>((resolve) => {
    const look = (): void => {
      const left = Math.max(began, lastProgress?.() ?? began) + graceMs - performance.now()
      if (left <= 0) resolve(false)
      else timer = setTimeout(look, left)
    }
    look()
  })
  const gone = await Promise.race([closed, stalled])
  clearTimeout(timer)
  if (!gone) {
    // The handle is closed once the reset is in: a close that overtook it would end the peer's stream cleanly. An abort
    // waits for the write under way, which may never end, so the close waits for it one more grace and no longer.
    const sent = reset !== undefined ? reset() : writer.abort(Object.assign(new Error('reset'), { code: 'reset' }))
    void within(sent, graceMs).then(release)
    await within(sent, RESET_MS)
    return
  }
  const fence = new Promise<void>((resolve) => { setTimeout(resolve, Math.min(fenceMs, graceMs)) })
  void Promise.all([within(peerEnded, graceMs), fence]).then(release)
  await fence
}
