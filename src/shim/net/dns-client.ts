// The DNS client under `Resolver`: one query sent to the servers of a channel the way c-ares sends it for Node, over the
// shim's own `dgram` (so the site's UDP permissions decide what is reached, as for any datagram) and, for an answer
// the server marked truncated, over the shim's own `net`.
//
// What c-ares does, which this follows (Node 24.11.1 measured): a query goes to one server at a time, in the order the
// servers were set, and every server is tried `tries` times in turn, each full turn through the list waiting twice as
// long as the one before (`timeout`, `maxTimeout`; c-ares never waits less than 250 ms, and takes 2000 ms when no
// timeout is given). Any answer that carries the query's id is final, whatever its rcode: Node turns off c-ares's
// retry on SERVFAIL, NOTIMP and REFUSED, so the first server that answers decides. A truncated answer is asked again of
// the same server over TCP. A server whose datagram the site's permissions refuse is silent, so it times out like a
// server that is down. A refused bind or connect is not a failure of the server but of the site, and is thrown as it
// came (`denied`, naming the permission that would cover it), never retried.

import dnsPacket from 'dns-packet'
import type { Packet } from 'dns-packet'
import { Buffer } from 'buffer'
import { getOrivon } from '../orivon-global.js'
import { Socket } from './dgram-socket.js'
import { connect } from './net.js'
import type { Server } from './dns-servers.js'

/** The options a channel is made with, as Node's `Resolver` validates them (`timeout` -1 and `maxTimeout` 0 are "not set"). */
export interface ChannelOptions {
  readonly timeout: number
  readonly tries: number
  readonly maxTimeout: number
}

/** How long c-ares waits for an answer when the app names no time, and the least it ever waits. */
const DEFAULT_TIMEOUT_MS = 2000
const MINIMUM_TIMEOUT_MS = 250

/** A failure to get an answer, as a code of Node's resolver (`ETIMEOUT`, `ECONNREFUSED`, `ECANCELLED`, `EBADRESP`). */
export class QueryFailure extends Error {
  readonly code: string
  constructor (code: string) {
    super(code)
    this.name = 'QueryFailure'
    this.code = code
  }
}

type Outcome =
  | { readonly kind: 'packet', readonly packet: Packet }
  | { readonly kind: 'failure', readonly code: string }
  | { readonly kind: 'denied', readonly error: Error }

interface Sender { readonly address: string, readonly port: number }
interface Datagram { readonly from: Sender, readonly id: number, readonly packet: Packet | undefined }
type Listener = (datagram: Datagram) => void

/** What a refused bind or connect looks like: the shim's error for a permission the site does not hold. */
function isDenial (error: unknown): error is Error {
  const named = error as { orivonCode?: unknown, code?: unknown } | null
  return typeof error === 'object' && error !== null && (named?.orivonCode === 'denied' || named?.code === 'denied')
}

function randomId (): number {
  return globalThis.crypto.getRandomValues(new Uint16Array(1))[0] as number
}

const isLoopback = (address: string): boolean => address === '::1' || address.startsWith('127.')

/** The same server whichever way the datagram's sender is written (`::ffff:127.0.0.1` is `127.0.0.1`). */
function sameAddress (sender: string, server: string): boolean {
  const plain = sender.toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '')
  return plain === server.toLowerCase()
}

/** One UDP socket, shared by the queries of a channel that go to servers of its scope, and closed when the last of them is done. */
class UdpPort {
  private socket: Socket | undefined
  private opening: Promise<Socket> | undefined
  private users = 0
  private readonly listeners = new Set<Listener>()

  constructor (private readonly loopback: boolean) {}

  /** Binds on first use; a failed bind is thrown to every query waiting for it, and the next acquire binds again. */
  async acquire (): Promise<void> {
    this.users++
    this.opening ??= this.open()
    try {
      await this.opening
    } catch (error) {
      this.users--
      this.opening = undefined
      throw error
    }
  }

  private async open (): Promise<Socket> {
    const socket = new Socket((options) => getOrivon().net.udpBind(options))
    await new Promise<void>((resolve, reject) => {
      socket.once('listening', resolve)
      socket.once('error', reject)
      socket.bind(0, this.loopback ? '127.0.0.1' : undefined)
    })
    socket.on('message', (message: Buffer, from: { address: string, port: number }) => { this.received(message, from) })
    // A socket the browser ends while queries wait for it leaves them to their timers.
    socket.on('error', () => {})
    this.socket = socket
    return socket
  }

  private received (message: Buffer, from: Sender): void {
    let packet: Packet | undefined
    try {
      packet = dnsPacket.decode(message)
    } catch {
      packet = undefined
    }
    const id = message.length >= 2 ? message.readUInt16BE(0) : -1
    for (const listener of [...this.listeners]) listener({ from, id, packet })
  }

  async send (bytes: Uint8Array, server: Server): Promise<void> {
    const socket = this.socket
    if (socket === undefined) return
    await new Promise<void>((resolve, reject) => {
      socket.send(bytes, server.port, server.address, (error: Error | null) => { if (error === null) resolve(); else reject(error) })
    })
  }

  listen (listener: Listener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  release (): void {
    this.users--
    if (this.users > 0) return
    const socket = this.socket
    this.socket = undefined
    this.opening = undefined
    if (socket !== undefined) { try { socket.close() } catch { /* already closing */ } }
  }
}

/** What a query in flight can be told: stop, and fail with `ECANCELLED`. */
interface Flight {
  cancelled: boolean
  abort: (() => void) | undefined
}

/** The servers of one `Resolver`, its timing options, and the queries it has in flight. */
export class Channel {
  servers: readonly Server[] = []
  localAddress: { ipv4: string | undefined, ipv6: string | undefined } = { ipv4: undefined, ipv6: undefined }
  private readonly flights = new Set<Flight>()
  private readonly ports = { local: new UdpPort(true), network: new UdpPort(false) }

  constructor (readonly options: ChannelOptions) {}

  /** Fails every query in flight with `ECANCELLED`; a query made afterwards is made as usual. */
  cancel (): void {
    for (const flight of [...this.flights]) {
      flight.cancelled = true
      flight.abort?.()
    }
  }

  /** How long a try of the `round`th turn through the servers waits. */
  private timeoutOf (round: number): number {
    const { timeout, maxTimeout } = this.options
    let wait = (timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS) * 2 ** Math.min(round, 20)
    if (maxTimeout > 0) wait = Math.min(wait, maxTimeout)
    return Math.max(wait, MINIMUM_TIMEOUT_MS)
  }

  /**
   * Asks the servers for records of `rrtype` owned by `name` (the name as it goes on the wire: no trailing dot, `.` for
   * the root) and gives the first answer a server returns. Throws `QueryFailure` when none does, and a `denied` error
   * when the site's permissions refuse the socket.
   */
  async exchange (rrtype: string, name: string): Promise<Packet> {
    const servers = this.servers
    const total = this.options.tries * servers.length
    const id = randomId()
    const query = dnsPacket.encode({ type: 'query', id, flags: dnsPacket.RECURSION_DESIRED, questions: [{ type: rrtype, name }] })
    const flight: Flight = { cancelled: false, abort: undefined }
    const held = new Set<UdpPort>()
    this.flights.add(flight)
    try {
      let code = 'ETIMEOUT'
      for (let attempt = 0; attempt < total; attempt++) {
        if (flight.cancelled) throw new QueryFailure('ECANCELLED')
        const server = servers[attempt % servers.length] as Server
        const outcome = await this.attempt(server, query, { id, name, type: rrtype }, this.timeoutOf(Math.floor(attempt / servers.length)), flight, held)
        if (flight.cancelled) throw new QueryFailure('ECANCELLED')
        if (outcome.kind === 'packet') return outcome.packet
        if (outcome.kind === 'denied') throw outcome.error
        code = outcome.code
      }
      throw new QueryFailure(code)
    } finally {
      this.flights.delete(flight)
      for (const port of held) port.release()
    }
  }

  private async attempt (server: Server, query: Uint8Array, asked: { id: number, name: string, type: string }, timeout: number, flight: Flight, held: Set<UdpPort>): Promise<Outcome> {
    const port = isLoopback(server.address) ? this.ports.local : this.ports.network
    if (!held.has(port)) {
      try {
        await port.acquire()
      } catch (error) {
        return isDenial(error) ? { kind: 'denied', error } : { kind: 'failure', code: 'ECONNREFUSED' }
      }
      held.add(port)
    }
    const first = await this.overUdp(port, server, query, asked, timeout, flight)
    if (first.kind !== 'packet' || !first.packet.flag_tc) return first
    return await this.overTcp(server, dnsPacket.streamEncode({ type: 'query', id: asked.id, flags: dnsPacket.RECURSION_DESIRED, questions: [{ type: asked.type, name: asked.name }] }), asked, timeout, flight)
  }

  private async overUdp (port: UdpPort, server: Server, query: Uint8Array, asked: { id: number, name: string, type: string }, timeout: number, flight: Flight): Promise<Outcome> {
    return await new Promise<Outcome>((resolve) => {
      if (flight.cancelled) { resolve({ kind: 'failure', code: 'ECANCELLED' }); return }
      let stop = (): void => {}
      const finish = (outcome: Outcome): void => { stop(); flight.abort = undefined; resolve(outcome) }
      const timer = setTimeout(() => { finish({ kind: 'failure', code: 'ETIMEOUT' }) }, timeout)
      const unlisten = port.listen(({ from, id, packet }) => {
        if (from.port !== server.port || !sameAddress(from.address, server.address) || id !== asked.id) return
        if (packet === undefined) { finish({ kind: 'failure', code: 'EBADRESP' }); return }
        if (answersQuestion(packet, asked)) finish({ kind: 'packet', packet })
      })
      stop = () => { clearTimeout(timer); unlisten() }
      flight.abort = () => { finish({ kind: 'failure', code: 'ECANCELLED' }) }
      port.send(query, server).catch((error: unknown) => {
        // A send the browser fails is the server not answering; a refused one is the site's own limit.
        finish(isDenial(error) ? { kind: 'denied', error } : { kind: 'failure', code: 'ECONNREFUSED' })
      })
    })
  }

  private async overTcp (server: Server, framed: Uint8Array, asked: { id: number, name: string, type: string }, timeout: number, flight: Flight): Promise<Outcome> {
    return await new Promise<Outcome>((resolve) => {
      if (flight.cancelled) { resolve({ kind: 'failure', code: 'ECANCELLED' }); return }
      let received: Buffer = Buffer.alloc(0)
      let settled = false
      const socket = connect({ host: server.address, port: server.port })
      const finish = (outcome: Outcome): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        flight.abort = undefined
        socket.destroy()
        resolve(outcome)
      }
      const timer = setTimeout(() => { finish({ kind: 'failure', code: 'ETIMEOUT' }) }, timeout)
      flight.abort = () => { finish({ kind: 'failure', code: 'ECANCELLED' }) }
      socket.on('connect', () => { socket.write(Buffer.from(framed)) })
      socket.on('data', (chunk: Uint8Array) => {
        received = Buffer.concat([received, chunk])
        let packet: Packet | null
        try {
          packet = dnsPacket.streamDecode(received)
        } catch {
          finish({ kind: 'failure', code: 'EBADRESP' })
          return
        }
        if (packet === null) return
        if (packet.id === asked.id && answersQuestion(packet, asked)) finish({ kind: 'packet', packet })
        else finish({ kind: 'failure', code: 'EBADRESP' })
      })
      socket.on('error', (error: Error) => { finish(isDenial(error) ? { kind: 'denied', error } : { kind: 'failure', code: 'ECONNREFUSED' }) })
      socket.on('close', () => { finish({ kind: 'failure', code: 'ECONNREFUSED' }) })
    })
  }
}

/** A response is for a query when it is a response and repeats its question (a server may answer FORMERR with none). */
function answersQuestion (packet: Packet, asked: { name: string, type: string }): boolean {
  if (packet.type !== 'response') return false
  const question = packet.questions[0]
  if (question === undefined) return true
  return question.type === asked.type && question.name.toLowerCase() === asked.name.toLowerCase()
}
