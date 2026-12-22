// The primary's half of a shared listening port. A page has no handle to give a worker, so the primary listens for
// real (through the shim's `net`), accepts, and for each connection opens a relay link (relay-link.ts), tells the
// chosen worker its name over the fork's IPC channel and pumps bytes between the socket and the link. Which worker
// gets a connection is `SCHED_RR`: the next one that has taken the one before; or `SCHED_NONE`: the one holding the
// fewest connections, since there is no operating system to choose. Both are served by this one relay.

import { createServer } from '../net/net.js'
import type { Server } from '../net/server.js'
import type { Socket } from '../net/socket.js'
import { RelayLink } from './relay-link.js'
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
}

/**
 * Random text that makes a link's name unique to its relay and out of reach of any other context of the origin: every
 * same-name `BroadcastChannel` of the origin hears every frame, so a name two realms could repeat, or a context could
 * guess, would carry one connection's bytes into another or let it read them.
 */
function randomName (): string {
  const random = globalThis.crypto
  if (typeof random.randomUUID === 'function') return random.randomUUID()
  // `randomUUID` is a secure context's: the bytes `getRandomValues` gives anywhere are as good.
  return Array.from(random.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Closes a connection whose worker closed its end without a reset. What the worker wrote before it closed is still on its
 * way to the socket (a window of it may be queued behind a client that is slow to read), and a socket destroyed now would
 * drop it: the socket ends after its last write, then is released, as Node's descriptor close sends what was written.
 */
function endThenDestroy (socket: Socket): void {
  if (socket.destroyed) return
  socket.end()
  if (socket.writableFinished) socket.destroy()
  else socket.once('finish', () => { socket.destroy() })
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
    for (const relayed of this.#relayed) if (relayed.worker.id === worker.id) count++
    return count
  }

  distribute (socket: Socket): void {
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
      data: (bytes) => { socket.write(bytes, () => { link.ack(bytes.length) }) },
      end: () => { socket.end() },
      close: (reset) => { if (reset) socket.destroy(); else endThenDestroy(socket) }
    })
    const relayed: Relayed = { socket, link, worker }
    this.#relayed.add(relayed)
    socket.once('close', (hadError: boolean) => { this.#forget(relayed); link.close(hadError) })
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
        this.#pending.unshift(socket)
        this.#dispatch()
      }
      this.handoff(worker)
    })
    if (!sent) {
      this.#forget(relayed)
      link.close(false)
      this.#pending.unshift(socket)
    }
  }

  #forget (relayed: Relayed): void {
    this.#relayed.delete(relayed)
  }

  /** The worker's end is open: bytes of the socket go to it, and its bytes to the socket. */
  #bridge (relayed: Relayed): void {
    const { socket, link } = relayed
    socket.on('data', (chunk: Uint8Array) => {
      socket.pause()
      link.send(chunk).then(() => { socket.resume() }, () => { socket.destroy() })
    })
    socket.on('end', () => { link.end() })
    socket.on('error', () => {})
  }
}
