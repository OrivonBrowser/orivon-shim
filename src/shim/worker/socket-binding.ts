// The sockets of a component, inside its Worker: `orivon.net` for wasi:sockets, with every call carried to the host
// document, which holds the browser's sockets for the integration. A socket's bytes are requests and answers, one round trip
// each; see README.md's Design notes for why, and for what a listener or a datagram socket is given.

import type { Datagram, SendRefusal, TcpServer, TcpSocket, UdpSocket } from '../../contracts/handles.js'
import type { SocketNet } from '../wasi-p2/addresses.js'
import { READ_BYTES, WRITE_BYTES } from './integration-component-protocol.js'
import type { NetBoundFacts, NetOutcome, NetRequest, NetSocketFacts, NetValue } from './integration-component-protocol.js'

/** Asks the host document for one thing and resolves with its answer; rejects with an error carrying the `code` the browser gave. */
export type NetCall = (request: NetRequest) => Promise<NetValue>

/** A failure as an `orivon.net` call fails: `code`, and the platform's own code when the broker named one. */
export function netError (code: string, message: string, platformCode?: string): Error & { code: string, platformCode?: string } {
  return Object.assign(new Error(message), { code }, platformCode === undefined ? {} : { platformCode })
}

/** A request's outcome as the value it carries, or the error it ended in. */
export function valueOf (outcome: NetOutcome): NetValue {
  if (outcome.ok) return outcome.value
  throw netError(outcome.code, `the browser refused: ${outcome.code}`, outcome.platformCode)
}

const expect = <K extends NetValue['kind']>(value: NetValue, kind: K): Extract<NetValue, { kind: K }> => {
  if (value.kind !== kind) throw netError('unavailable', 'the browser answered something else than was asked')
  return value as Extract<NetValue, { kind: K }>
}

/** The socket a component holds: the streams `tcp.ts` reads and writes, over requests on the socket's number. */
class BindingSocket implements TcpSocket {
  readonly id: string
  readonly remoteAddress: string
  readonly remotePort: number
  readonly localAddress: string
  readonly localPort: number
  readonly readable: ReadableStream<Uint8Array>
  readonly writable: WritableStream<Uint8Array>
  readonly closed: Promise<void>
  readonly #call: NetCall
  readonly #socket: number
  #finish!: () => void
  #closing: Promise<void> | undefined

  constructor (call: NetCall, facts: NetSocketFacts) {
    this.#call = call
    this.#socket = facts.socket
    this.id = String(facts.socket)
    this.remoteAddress = facts.remoteAddress
    this.remotePort = facts.remotePort
    this.localAddress = facts.localAddress
    this.localPort = facts.localPort
    this.closed = new Promise<void>((resolve) => { this.#finish = resolve })
    this.readable = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let answer: NetValue
        try {
          answer = expect(await call({ op: 'read', socket: this.#socket, max: READ_BYTES }), 'data')
        } catch (error) {
          if ((error as { code?: unknown }).code === 'closed') { controller.close(); return }
          throw error
        }
        if (answer.data.byteLength === 0) { controller.close(); return }
        controller.enqueue(answer.data)
      },
      cancel: async () => { await this.close() }
    }, { highWaterMark: 0 })
    this.writable = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        for (let at = 0; at < chunk.byteLength; at += WRITE_BYTES) {
          expect(await call({ op: 'write', socket: this.#socket, data: chunk.slice(at, at + WRITE_BYTES) }), 'done')
        }
      },
      close: async () => { expect(await call({ op: 'end', socket: this.#socket }), 'done') },
      abort: async () => { await call({ op: 'abort', socket: this.#socket }).catch(() => undefined) }
    })
  }

  async close (): Promise<void> {
    this.#closing ??= this.#call({ op: 'close', socket: this.#socket }).then(() => undefined).finally(() => { this.#finish() })
    await this.#closing
  }

  /** The host document takes this at once, a write under way included, where `writable.abort()` would wait for that write. */
  async reset (): Promise<void> {
    await this.#call({ op: 'abort', socket: this.#socket }).catch(() => undefined)
  }

  async setNoDelay (on: boolean): Promise<void> {
    expect(await this.#call({ op: 'no-delay', socket: this.#socket, on }), 'done')
  }

  async setKeepAlive (on: boolean, initialDelayMs?: number): Promise<void> {
    expect(await this.#call({ op: 'keep-alive', socket: this.#socket, on, ...(initialDelayMs === undefined ? {} : { delayMs: initialDelayMs }) }), 'done')
  }
}

/** The listener a component holds: each accepted connection is one request, and the connection is a socket of the session like any other. */
class BindingServer implements TcpServer {
  readonly id: string
  readonly localAddress: string
  readonly localPort: number
  readonly connections: ReadableStream<TcpSocket>
  readonly closed: Promise<void>
  readonly #call: NetCall
  readonly #socket: number
  #finish!: () => void
  #closing: Promise<void> | undefined

  constructor (call: NetCall, facts: NetBoundFacts) {
    this.#call = call
    this.#socket = facts.socket
    this.id = String(facts.socket)
    this.localAddress = facts.localAddress
    this.localPort = facts.localPort
    this.closed = new Promise<void>((resolve) => { this.#finish = resolve })
    this.connections = new ReadableStream<TcpSocket>({
      pull: async (controller) => {
        let answer: NetValue
        try {
          answer = await call({ op: 'accept', socket: this.#socket })
        } catch (error) {
          if ((error as { code?: unknown }).code === 'closed') { controller.close(); return }
          throw error
        }
        // A listener that ended gracefully accepts nothing more.
        if (answer.kind === 'done') { controller.close(); return }
        controller.enqueue(new BindingSocket(call, expect(answer, 'socket').facts))
      },
      cancel: async () => { await this.close() }
    }, { highWaterMark: 0 })
  }

  async close (): Promise<void> {
    this.#closing ??= this.#call({ op: 'close', socket: this.#socket }).then(() => undefined).finally(() => { this.#finish() })
    await this.#closing
  }
}

/** Refusals held for a reader that has not taken them; one past this is lost, as its datagram was. */
const KEPT_REFUSALS = 64

/** The datagram socket a component holds: a datagram in or out is one request, and a refused send comes back on the same requests as what arrives. The counts `orivon.net` reports are the browser's own and are not carried here; `wasi:sockets` reads none. */
class BindingUdpSocket implements UdpSocket {
  readonly id: string
  readonly localAddress: string
  readonly localPort: number
  readonly readable: ReadableStream<Datagram>
  readonly writable: WritableStream<Datagram>
  readonly refusals: ReadableStream<SendRefusal>
  readonly droppedInbound = 0
  readonly droppedOutbound = 0
  readonly closed: Promise<void>
  readonly #call: NetCall
  readonly #socket: number
  #finish!: () => void
  #closing: Promise<void> | undefined

  constructor (call: NetCall, facts: NetBoundFacts) {
    this.#call = call
    this.#socket = facts.socket
    this.id = String(facts.socket)
    this.localAddress = facts.localAddress
    this.localPort = facts.localPort
    this.closed = new Promise<void>((resolve) => { this.#finish = resolve })
    let refused!: ReadableStreamDefaultController<SendRefusal>
    this.refusals = new ReadableStream<SendRefusal>({ start: (controller) => { refused = controller } }, { highWaterMark: KEPT_REFUSALS })
    const ended = (): void => { try { refused.close() } catch { /* cancelled already */ } }
    this.readable = new ReadableStream<Datagram>({
      pull: async (controller) => {
        for (;;) {
          let answer: NetValue
          try {
            answer = await call({ op: 'udp-recv', socket: this.#socket })
          } catch (error) {
            ended()
            if ((error as { code?: unknown }).code === 'closed') { controller.close(); return }
            throw error
          }
          if (answer.kind === 'done') { ended(); controller.close(); return }
          // A pull that enqueues nothing is not asked again, so a refusal is followed by the next request here.
          if (answer.kind !== 'refusal') { controller.enqueue(expect(answer, 'datagram').datagram); return }
          if ((refused.desiredSize ?? 0) > 0) refused.enqueue(answer.refusal)
        }
      },
      cancel: async () => { await this.close() }
    }, { highWaterMark: 0 })
    // A write never rejects for a destination the grants do not cover: the browser refuses it and the datagram is lost, as on a network.
    this.writable = new WritableStream<Datagram>({
      write: async (datagram) => {
        if (datagram.data.byteLength > WRITE_BYTES) return
        expect(await call({ op: 'udp-send', socket: this.#socket, address: datagram.address, port: datagram.port, data: datagram.data }), 'done')
      }
    })
  }

  async close (): Promise<void> {
    this.#closing ??= this.#call({ op: 'close', socket: this.#socket }).then(() => undefined).finally(() => { this.#finish() })
    await this.#closing
  }
}

/** The scope and port of a bind as `orivon.net` takes them; a bind that names anything else is the program's mistake, refused before it is asked. */
function bindRequest (op: 'listen' | 'udp-bind', opts: { port: number, scope?: 'local' | 'network' }): NetRequest {
  const { port, scope } = opts
  if (typeof port !== 'number' || (scope !== undefined && scope !== 'local' && scope !== 'network')) throw netError('invalid', 'a bind names a port and a scope of local or network')
  return scope === undefined ? { op, port } : { op, port, scope }
}

/**
 * `orivon.net` for a component's wasi:sockets. A connection, a lookup, a listener and a datagram socket are the browser's, under the
 * integration's own name: it answers each by the grants the integration holds, so a request no grant covers is refused as a site's is.
 * `openAtScope`'s retry of a refused network bind on loopback asks the browser again at the narrower scope, which a `network` grant covers
 * and a `local` grant covers, and nothing else does: a retry can only narrow what is held.
 */
export function createSocketBinding (call: NetCall): SocketNet {
  return {
    connect: async (opts) => {
      const { host, port } = opts
      if (typeof host !== 'string' || typeof port !== 'number') throw netError('invalid', 'a connection names a host and a port')
      return new BindingSocket(call, expect(await call({ op: 'connect', host, port }), 'socket').facts)
    },
    lookup: async (opts) => {
      if (typeof opts.hostname !== 'string') throw netError('invalid', 'a lookup names a host')
      return expect(await call({ op: 'lookup', hostname: opts.hostname }), 'addresses').addresses
    },
    listen: async (opts) => new BindingServer(call, expect(await call(bindRequest('listen', opts)), 'server').facts),
    udpBind: async (opts) => new BindingUdpSocket(call, expect(await call(bindRequest('udp-bind', opts)), 'udp').facts)
  }
}
