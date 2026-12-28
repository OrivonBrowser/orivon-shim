/// <reference path="./dns-packet.d.ts" />
// The DNS client under `Resolver`: one query sent to the servers of a channel the way c-ares sends it for Node, over the
// shim's own `dgram` (so the site's UDP permissions decide what is reached, as for any datagram) and, for an answer
// the server marked truncated, over the shim's own `net`.
//
// What c-ares does, which this follows (Node 24.11.1 measured): a query goes to one server at a time, and the servers
// together are asked `tries` times each, every full turn's worth of attempts waiting twice as long as the one before
// (`timeout`, `maxTimeout`; c-ares never waits less than 250 ms, and takes 2000 ms when no timeout is given). Each
// attempt goes to the server that has failed the fewest times in a row, the first of the list on a tie: a server that
// timed out, or answered with what is no message, goes behind the others for every query of the channel, until another
// fails or it answers (an answer sets its count back to zero). Any answer that carries the query's id is final, whatever
// its rcode: Node turns off c-ares's retry on SERVFAIL, NOTIMP and REFUSED, so the first server that answers decides. A
// truncated answer is asked again of the same server over TCP. A refused bind, send or connect is not a failure of the
// server but of the site, and is thrown as it came (`denied`, naming the permission that would cover it), never retried:
// the browser reports a refused datagram on the socket's `refusals`, which `refusalsOf` gives this client.

import dnsPacket from 'dns-packet'
import type { Packet } from 'dns-packet'
import { Buffer } from 'buffer'
import type { SendRefusal } from '../../contracts/handles.js'
import { getOrivon } from '../orivon-global.js'
import { retryLimitedListen } from '../limit-retry.js'
import { Socket, refusalsOf } from './dgram-socket.js'
import type { UdpBindFn } from './dgram-socket.js'
import { connect } from './net.js'
import { refusedSend } from './refused.js'
import { decodeMessage } from './dns-wire.js'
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
interface Datagram { readonly from: Sender, readonly id: number, readonly message: Buffer }
type Listener = (datagram: Datagram) => void

/** What a refused bind, send or connect looks like: the shim's error for a permission the site does not hold. */
export function isDenial (error: unknown): error is Error {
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
  private readonly refusalListeners = new Set<(refusal: SendRefusal) => void>()
  private refusals: ReadableStreamDefaultReader<SendRefusal> | undefined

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

  /**
   * What the socket binds with. A socket for a server beyond this device is bound on every interface or not at all: the
   * `Socket` asks again for a loopback one when the wide bind is refused, and a socket on loopback can send nothing to
   * another host, so the refusal of the wide bind is thrown instead of being narrowed away.
   */
  private bindFunction (): UdpBindFn {
    let refusal: unknown
    return async (options) => {
      if (!this.loopback && options.scope === 'local') throw refusal
      try {
        return await retryLimitedListen(async () => await getOrivon().net.udpBind(options))
      } catch (error) {
        refusal = error
        throw error
      }
    }
  }

  private async open (): Promise<Socket> {
    const socket = new Socket(this.bindFunction())
    await new Promise<void>((resolve, reject) => {
      socket.once('listening', resolve)
      socket.once('error', reject)
      socket.bind(0, this.loopback ? '127.0.0.1' : undefined)
    })
    socket.on('message', (message: Buffer, from: { address: string, port: number }) => { this.received(message, from) })
    this.watchRefusals(socket)
    // A socket the browser ends while queries wait for it leaves them to their timers.
    socket.on('error', () => {})
    this.socket = socket
    return socket
  }

  /** Reads the datagrams the browser did not send, for the queries waiting on a server's answer. */
  private watchRefusals (socket: Socket): void {
    const stream = refusalsOf(socket)
    if (stream === undefined) return
    const reader = stream.getReader()
    this.refusals = reader
    void (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          for (const listener of [...this.refusalListeners]) listener(value)
        }
      } catch {
        // A socket the browser ends while queries wait for it leaves them to their timers.
      }
    })()
  }

  private received (message: Buffer, from: Sender): void {
    // Read no further until a query finds its own server and id here.
    const id = message.length >= 2 ? message.readUInt16BE(0) : -1
    for (const listener of [...this.listeners]) listener({ from, id, message })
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

  /** `listener` is told of each datagram the browser refuses to send, until the function returned is called. */
  listenForRefusals (listener: (refusal: SendRefusal) => void): () => void {
    this.refusalListeners.add(listener)
    return () => { this.refusalListeners.delete(listener) }
  }

  release (): void {
    this.users--
    if (this.users > 0) return
    const socket = this.socket
    const refusals = this.refusals
    this.socket = undefined
    this.opening = undefined
    this.refusals = undefined
    if (refusals !== undefined) refusals.cancel().catch(() => {})
    if (socket !== undefined) { try { socket.close() } catch { /* already closing */ } }
  }
}

/** The failures that count against a server: it did not answer, refused the connection, or answered with what is no message. */
const COUNTED_FAILURES: ReadonlySet<string> = new Set(['ETIMEOUT', 'ECONNREFUSED', 'EBADRESP'])

/** The index of the server with the fewest failures in a row, the first of them on a tie. */
function leastFailed (failures: readonly number[]): number {
  let best = 0
  for (let index = 1; index < failures.length; index++) {
    if ((failures[index] as number) < (failures[best] as number)) best = index
  }
  return best
}

/** What a query in flight can be told: stop, and fail with `ECANCELLED`. */
interface Flight {
  cancelled: boolean
  abort: (() => void) | undefined
}

/** The servers of one `Resolver`, its timing options, and the queries it has in flight. */
export class Channel {
  /** Whether the app has given a list: a resolver that was never given one has no computer's servers to ask. */
  named = false

  /** The servers, and for each how many queries in a row it has failed, which the order of the next attempts follows. */
  private roster: { servers: readonly Server[], failures: number[] } = { servers: [], failures: [] }
  localAddress: { ipv4: string | undefined, ipv6: string | undefined } = { ipv4: undefined, ipv6: undefined }
  private readonly flights = new Set<Flight>()
  private readonly asked = new Set<AbortController>()
  private readonly ports = { local: new UdpPort(true), network: new UdpPort(false) }

  constructor (readonly options: ChannelOptions) {}

  get servers (): readonly Server[] {
    return this.roster.servers
  }

  /** A new list starts every server with no failure, as c-ares does for the list it is given. */
  set servers (servers: readonly Server[]) {
    this.named = true
    this.roster = { servers, failures: servers.map(() => 0) }
  }

  /** Fails every query in flight with `ECANCELLED`; a query made afterwards is made as usual. */
  cancel (): void {
    for (const question of [...this.asked]) question.abort()
    for (const flight of [...this.flights]) {
      flight.cancelled = true
      flight.abort?.()
    }
  }

  /** Runs `ask` with a signal `cancel` aborts; an answer that arrives after it is not given. */
  async abandonable<T> (ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const question = new AbortController()
    this.asked.add(question)
    try {
      const answer = await ask(question.signal)
      if (question.signal.aborted) throw new QueryFailure('ECANCELLED')
      return answer
    } catch (error) {
      throw question.signal.aborted ? new QueryFailure('ECANCELLED') : error
    } finally {
      this.asked.delete(question)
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
    const { servers, failures } = this.roster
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
        const index = leastFailed(failures)
        const server = servers[index] as Server
        const outcome = await this.attempt(server, query, { id, name, type: rrtype }, this.timeoutOf(Math.floor(attempt / servers.length)), flight, held)
        if (flight.cancelled) throw new QueryFailure('ECANCELLED')
        if (outcome.kind === 'packet') { failures[index] = 0; return outcome.packet }
        if (outcome.kind === 'denied') throw outcome.error
        if (COUNTED_FAILURES.has(outcome.code)) failures[index] = (failures[index] as number) + 1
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
      const unlisten = port.listen(({ from, id, message }) => {
        if (from.port !== server.port || !sameAddress(from.address, server.address) || id !== asked.id) return
        let packet: Packet
        try {
          packet = decodeMessage(message)
        } catch {
          finish({ kind: 'failure', code: 'EBADRESP' })
          return
        }
        if (answersQuestion(packet, asked)) finish({ kind: 'packet', packet })
      })
      // The browser drops a datagram the site may not send and says so on the socket, not as a failed write.
      const unlistenRefusals = port.listenForRefusals((refusal) => {
        if (refusal.port !== server.port || !sameAddress(refusal.address, server.address)) return
        finish(refusal.code === 'denied' ? { kind: 'denied', error: refusedSend(server.address, server.port) } : { kind: 'failure', code: 'ECONNREFUSED' })
      })
      stop = () => { clearTimeout(timer); unlisten(); unlistenRefusals() }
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
        // The length prefix is two bytes, and the first chunk may hold only one.
        if (received.length < 2 || received.length < 2 + received.readUInt16BE(0)) return
        const message = received.subarray(2, 2 + received.readUInt16BE(0))
        let packet: Packet
        try {
          if (message.length < 2 || message.readUInt16BE(0) !== asked.id) throw new Error('not this query\'s answer')
          packet = decodeMessage(message)
        } catch {
          finish({ kind: 'failure', code: 'EBADRESP' })
          return
        }
        if (answersQuestion(packet, asked)) finish({ kind: 'packet', packet })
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
  if (question === undefined) return (packet.flags & 15) === 1
  if (packet.questions.length !== 1 || (question.class ?? 'IN') !== 'IN') return false
  return question.type === asked.type && question.name.toLowerCase() === asked.name.toLowerCase()
}
