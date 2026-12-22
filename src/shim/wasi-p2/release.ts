// Giving back a connected orivon.net socket the program wrote to, without losing what it wrote. A handle close travels
// the control channel, apart from the port that relays the stream's writes, and was measured to end the real socket
// before an already-flushed write had landed (tests/tcp-dispose-race.test.ts). Closing the writable stream keeps the
// FIN behind every write queued on it, and time is the only fence past that: a transferred stream settles when a chunk
// is posted, so a write cannot be seen to land. The handle is closed after the peer has ended its side or the grace
// has passed, never sooner than the fence; the grace also bounds a writer whose close never settles because the peer
// stopped reading.

/** The least a socket that wrote waits after its writer's close before its handle is closed, whatever its peer has done. */
const WRITE_FENCE_MS = 250

export interface WrittenSocket {
  readonly writer: WritableStreamDefaultWriter<Uint8Array>
  /** Settles once the peer has ended its side, or the socket has failed. */
  readonly peerEnded: Promise<unknown>
  /** Closes the handle and gives up the read side. */
  readonly release: () => void
  readonly graceMs: number
}

/** Settles once the write side is closed; `release` follows later, in the background. */
export function releaseBehindWrites ({ writer, peerEnded, release, graceMs }: WrittenSocket): Promise<void> {
  const timers: Array<ReturnType<typeof setTimeout>> = []
  const after = async (ms: number): Promise<void> => { await new Promise<void>((resolve) => { timers.push(setTimeout(resolve, ms)) }) }
  const closed = writer.close().catch(() => {})
  const behind = closed.then(async () => { await Promise.all([peerEnded.catch(() => {}), after(Math.min(WRITE_FENCE_MS, graceMs))]) })
  void Promise.race([behind, after(graceMs)]).then(() => {
    for (const timer of timers) clearTimeout(timer)
    release()
  })
  return closed
}
