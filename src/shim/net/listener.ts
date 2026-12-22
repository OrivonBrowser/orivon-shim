// The browser's listening handle, and who accepts on it. The browser closes every accepted socket when the handle is
// closed, where Node's `server.close()` only stops accepting. So a closed server leaves its handle open until the last
// socket accepted on it has ended, turns away a connection that arrives meanwhile, and hands the handle to the next
// `listen` on the same port and scope in this realm, which is Node's restart on a port. A handle whose sockets are
// independent of it (a local path) is closed at once.
//
// THE ONE ACCEPT AT A TIME. `TcpServer.connections` is a highWaterMark: 0 stream, so `reader.read()` is itself the unit
// of accept demand the browser waits for: never called again until the previous call has resolved and its socket been
// delivered, so at most one accept is outstanding.

import type { TcpServer, TcpSocket } from '../../contracts/handles.js'
import { releasingPort } from '../port-releases.js'
import { fromEventLoop } from '../uncaught.js'
import { toNodeError } from '../node-errors.js'
import { holdHandle } from './handle-ref.js'

/** What accepts on a listener: a `net.Server`. */
export interface ListenerOwner {
  /** The context the owner listened in, which the listener tells it in: a kept listener outlives the one before. */
  readonly listenedIn: object | undefined
  accept: (handle: TcpSocket) => void
  /** The browser ended the listener, whose port is free. */
  ended: () => void
  failed: (error: Error) => void
}

/** An accepted socket, as far as the listener needs one. */
export interface AcceptedSocket {
  readonly destroyed: boolean
  once: (event: 'close', listener: () => void) => unknown
}

/** Closed listeners still held open for their sockets, by what a `listen` asks for. */
const kept = new Map<string, Listener>()

const HELD_WHY = 'That server closed, and a connection it accepted is still open: Node frees the port at close(), ' +
  'here a listen with another host or other TLS options waits until the last connection ends.'

export class Listener {
  private owner: ListenerOwner | null = null
  private readonly live = new Set<AcceptedSocket>()
  private released: Promise<void> | undefined
  private reading = false
  /** Taken over by a listen that has not adopted it yet: the last socket ending meanwhile must not let the port go. */
  private claimed = false
  /** Ends the wait of a listen on this port in another way, once the port is taken over or let go. */
  private handOver: (() => void) | undefined

  constructor (readonly handle: TcpServer, private readonly key: string, private readonly independent = false) {}

  /** The listener a closed server left open for `key`, if any: the caller owns it from here. */
  static takeKept (key: string): Listener | undefined {
    const found = kept.get(key)
    if (found === undefined) return undefined
    kept.delete(key)
    found.claimed = true
    found.handOver?.()
    found.handOver = undefined
    return found
  }

  adopt (owner: ListenerOwner): void {
    this.owner = owner
    this.claimed = false
    if (this.reading) return
    this.reading = true
    this.pump(this.handle.connections.getReader())
  }

  track (socket: AcceptedSocket): void { this.live.add(socket) }

  /** Resolves once the sockets already on their way out have closed, so their 'close' events come before what follows, as in Node. */
  async settled (): Promise<void> {
    await Promise.all([...this.live].filter((socket) => socket.destroyed).map(async (socket) => await new Promise<void>((resolve) => { socket.once('close', resolve) })))
  }

  /** The release of the port, when this was the last socket a closed listener held it for. */
  untrack (socket: AcceptedSocket): Promise<void> | undefined {
    this.live.delete(socket)
    return this.owner === null && !this.claimed ? this.release() : undefined
  }

  /** The server closed. Answers once the port is let go, or at once when sockets still hold it open. */
  leave (): Promise<void> {
    this.owner = null
    this.claimed = false
    const released = this.release()
    if (released !== undefined) return released
    kept.set(this.key, this)
    // A closed server holds nothing: its sockets hold what they need.
    holdHandle(this.handle, false)
    releasingPort('tcp', this.handle.localPort, new Promise<void>((resolve) => { this.handOver = resolve }), HELD_WHY)
    return Promise.resolve()
  }

  private release (): Promise<void> | undefined {
    if (this.released !== undefined) return this.released
    if (!this.independent && this.live.size > 0) return undefined
    if (kept.get(this.key) === this) kept.delete(this.key)
    this.released = this.handle.close().catch(() => {})
    if (!this.independent) releasingPort('tcp', this.handle.localPort, this.released)
    const { handOver } = this
    // A listen that already waits for this port goes on once the browser has let it go.
    void this.released.then(() => { handOver?.() })
    this.handOver = undefined
    return this.released
  }

  private drop (): void {
    if (kept.get(this.key) === this) kept.delete(this.key)
    this.released = Promise.resolve()
    this.handOver?.()
    this.handOver = undefined
  }

  /**
   * One chain per listener, started when it is first adopted; it stops at the read in flight once the handle is closed.
   * A 'connection' listener that throws does not stop it: Node's listener goes on accepting, and the throw is the
   * process's uncaught exception. A handle the browser ends abruptly (`revoked`) is Node's failed accept: 'error' with
   * `syscall: 'accept'`, and the server stays listening until the app closes it. A handle it ended cleanly has freed
   * its port, so the server closes with it.
   */
  private pump (reader: ReadableStreamDefaultReader<TcpSocket>): void {
    if (this.released !== undefined) return
    reader.read().then(({ done, value }) => {
      if (done) {
        const { owner } = this
        this.owner = null
        this.drop()
        if (owner !== null) queueMicrotask(() => { fromEventLoop(() => { owner.ended() }, owner.listenedIn) })
        return
      }
      const { owner } = this
      if (owner === null) value.close().catch(() => {})
      else fromEventLoop(() => { owner.accept(value) }, owner.listenedIn)
      this.pump(reader)
    }, (error: unknown) => {
      const { owner } = this
      if (owner === null) this.drop()
      else fromEventLoop(() => { owner.failed(toNodeError(error, { syscall: 'accept' })) }, owner.listenedIn)
    })
  }
}
