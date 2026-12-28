// The primary's half of a shared listening port. A page has no handle to give a worker, so the primary listens for
// real (through the shim's `net`), accepts, and for each connection opens a relay link (relay-link.ts), tells the
// chosen worker its name over the fork's IPC channel and pumps bytes between the socket and the link. Which worker
// gets a connection is `SCHED_RR`: the next one that has taken the one before; or `SCHED_NONE`: the one holding the
// fewest connections, since there is no operating system to choose. Both are served by this one relay.

import { createServer } from '../net/net.js'
import type { Server } from '../net/server.js'
import type { Socket } from '../net/socket.js'
import { endThenDestroy, type Linger } from './linger.js'
import { randomName, RelayLink } from './relay-link.js'
import type { Channel, Intercom } from './utils.js'

export interface RelayWorker {
  readonly id: number
  readonly process: Channel
}

/** What `add` answers to: an errno (0 for none), what to add to the reply, and the handle Node would pass (never one here). */
export type AddReply = (errno: number, reply: Record<string, unknown> | null, handle: null) => void

interface Relayed {
  readonly socket: Socket
  readonly link: RelayLink
  readonly worker: RelayWorker
  /** Settles when every chunk read from the socket is on the link. */
  sent: Promise<void>
  /** The worker's end is listening. */
  open?: true
  /** Set once the socket has closed: whether with an error. */
  hadError?: boolean
  /** Set once the worker closed its end: what it wrote before is still on its way to the client. */
  closing?: Linger
}

export class RelayHandle {
  readonly key: string
  data: unknown
  readonly #intercom: Intercom
  readonly #roundRobin: boolean
  readonly #nonce = randomName()
  readonly #all = new Map<number, RelayWorker>()
  readonly #free = new Map<number, RelayWorker>()
  readonly #pending: Socket[] = []
  readonly #relayed = new Set<Relayed>()
  #server: Server | null
  #sockname: Record<string, unknown> | undefined
  #failure: { errno: number, code: string | undefined, reason: string } | undefined
  #connections = 0

  constructor (key: string, address: string | null, options: Record<string, unknown>, intercom: Intercom, roundRobin: boolean) {
    this.key = key
    this.#intercom = intercom
    this.#roundRobin = roundRobin
    const server = createServer({ allowHalfOpen: true })
    this.#server = server
    server.on('connection', (socket: Socket) => { this.distribute(socket) })
    server.once('listening', () => {
      const bound = server.address()
      this.#sockname = bound === null ? undefined : { address: bound.address, port: bound.port, family: bound.family }
    })
    server.once('error', (error: Error & { errno?: number, code?: string }) => {
      this.#failure = { errno: typeof error.errno === 'number' ? error.errno : -1, code: error.code, reason: error.message }
    })
    server.listen({ port: options.port as number, ...(typeof address === 'string' ? { host: address } : {}) })
  }

  add (worker: RelayWorker, send: AddReply): void {
    this.#all.set(worker.id, worker)
    const done = (): void => {
      send(0, { sockname: this.#sockname }, null)
      this.handoff(worker)
    }
    const failed = (): void => {
      const failure = this.#failure ?? { errno: -1, code: undefined, reason: 'listen failed' }
      send(failure.errno, { code: failure.code, reason: failure.reason }, null)
    }
    if (this.#failure !== undefined) return failed()
    if (this.#sockname !== undefined) return done()
    const server = this.#server
    if (server === null) return failed()
    server.once('listening', done)
    server.once('error', failed)
  }

  /** Takes `worker` out; true once no worker is left and the listener is closed. */
  remove (worker: RelayWorker): boolean {
    if (!this.#all.delete(worker.id)) return false
    this.#free.delete(worker.id)
    for (const relayed of [...this.#relayed]) {
      if (relayed.worker.id !== worker.id) continue
      this.#forget(relayed)
      relayed.link.close(true)
      relayed.socket.destroy()
    }
    if (this.#all.size !== 0) return false
    for (const socket of this.#pending.splice(0)) socket.destroy()
    this.#server?.close()
    this.#server = null
    return true
  }

  /** Connections the relay holds open for `worker`. */
  openFor (worker: RelayWorker): number {
    let count = 0
    // One whose socket has closed may still be passing its last bytes on: it holds no place.
    for (const relayed of this.#relayed) if (relayed.worker.id === worker.id && !relayed.socket.destroyed) count++
    return count
  }

  distribute (socket: Socket): void {
    // A client may reset before any worker takes the connection: that fails nothing here, and nothing waits for it.
    socket.on('error', () => {})
    socket.once('close', () => {
      const at = this.#pending.indexOf(socket)
      if (at !== -1) this.#pending.splice(at, 1)
    })
    this.#pending.push(socket)
    this.#dispatch()
  }

  /** Gives the oldest waiting connection to the worker the policy picks, if there is one. */
  #dispatch (): void {
    if (this.#pending.length === 0) return
    if (this.#roundRobin) {
      const first = this.#free.values().next()
      if (first.done !== true) {
        this.#free.delete(first.value.id)
        this.handoff(first.value)
      }
      return
    }
    let chosen: RelayWorker | undefined
    for (const worker of this.#all.values()) if (chosen === undefined || this.openFor(worker) < this.openFor(chosen)) chosen = worker
    if (chosen !== undefined) this.handoff(chosen)
  }

  handoff (worker: RelayWorker): void {
    if (!this.#all.has(worker.id)) return
    const socket = this.#pending.shift()
    if (socket === undefined) {
      if (this.#roundRobin) this.#free.set(worker.id, worker)
      return
    }
    const channel = `orivon-cluster:${this.#nonce}:${this.#connections++}`
    const link: RelayLink = new RelayLink(channel, {
      open: () => { this.#bridge(relayed) },
      data: (bytes) => { socket.write(bytes, () => { relayed.closing?.moved(); link.ack(bytes.length) }) },
      end: () => { socket.end() },
      // What the worker wrote before it closed is sent first, as Node's descriptor close sends what was written.
      close: (reset) => {
        if (reset) socket.destroy()
        else if (!socket.destroyed) relayed.closing = endThenDestroy(socket, () => { socket.end() }, () => { socket.destroy() })
      }
    })
    const relayed: Relayed = { socket, link, worker, sent: Promise.resolve() }
    this.#relayed.add(relayed)
    socket.once('close', (hadError: boolean) => {
      relayed.hadError = hadError
      // Before the worker's end is open nobody would hear it: `#bridge` says it then.
      if (relayed.open) this.#closed(relayed)
    })
    const sent = this.#intercom.sendHelper(worker.process, {
      act: 'newconn',
      key: this.key,
      channel,
      remoteAddress: socket.remoteAddress,
      remotePort: socket.remotePort,
      localAddress: socket.localAddress,
      localPort: socket.localPort
    }, null, (reply) => {
      if (reply.accepted !== true) {
        this.#forget(relayed)
        link.close(false)
        if (!socket.destroyed) this.#pending.unshift(socket)
        this.#dispatch()
      }
      this.handoff(worker)
    })
    if (!sent) {
      this.#forget(relayed)
      link.close(false)
      if (!socket.destroyed) this.#pending.unshift(socket)
    }
  }

  #closed (relayed: Relayed): void {
    const { link, hadError = false } = relayed
    // Held until the close has left the link, which waits for the client's last bytes: a worker taken out meanwhile resets it.
    const over = (): void => { link.close(hadError, () => { this.#forget(relayed) }) }
    // A connection that ended well can still have its last bytes waiting for room on the link: those go first.
    if (hadError) over()
    else void relayed.sent.then(over)
  }

  #forget (relayed: Relayed): void {
    this.#relayed.delete(relayed)
  }

  /** The worker's end is open: bytes of the socket go to it, and its bytes to the socket. */
  #bridge (relayed: Relayed): void {
    const { socket, link } = relayed
    relayed.open = true
    // What the client did while the worker was not yet listening: neither event comes again.
    if (relayed.hadError !== undefined) { this.#closed(relayed); return }
    if (socket.readableEnded) link.end()
    socket.on('data', (chunk: Uint8Array) => {
      socket.pause()
      // It rejects only where the link has closed, and what closed it says what becomes of the socket: destroying here would
      // drop what the worker wrote before it closed and the socket has yet to send.
      relayed.sent = link.send(chunk).then(() => { socket.resume() }, () => {})
    })
    // 'end' is read while the last chunk may still wait for room: the worker hears of it after that chunk.
    socket.on('end', () => { void relayed.sent.then(() => { link.end() }) })
  }
}
