// The host document's half of a component's sockets: answers the requests of one Worker with the browser's sockets for the
// integration, connections, listeners and datagram sockets alike. A session is made for each Worker and holds that Worker's sockets by
// numbers of its own; when the Worker ends, every socket it held is closed. The Worker is untrusted (its glue is a site's JavaScript), so
// every request is checked here, and what each socket may reach is the browser's check of the grants its integration holds.

import type { SendRefusal } from '../../contracts/handles.js'
import { READ_BYTES, WRITE_BYTES } from './integration-component-protocol.js'
import type { NetOutcome, NetRequest, NetSocketFacts, NetValue } from './integration-component-protocol.js'

/** One socket of the browser's, as the host document holds it: the part of a bridge socket this file reads and writes. */
export interface BridgeSocket {
  readonly remoteAddress: string
  readonly remotePort: number
  readonly localAddress: string
  readonly localPort: number
  readonly onData: (listener: (chunk: Uint8Array) => void) => void
  readonly onReadEnd: (listener: (code: string | undefined, platformCode?: string) => void) => void
  readonly reportConsumed: (bytes: number) => void
  readonly write: (chunk: Uint8Array) => Promise<void>
  readonly endWrite: () => Promise<void>
  readonly abortWrite: () => void
  readonly onFatal: (listener: (code: string) => void) => void
  readonly close: () => Promise<void>
  readonly setNoDelay: (on: boolean) => Promise<void>
  readonly setKeepAlive: (on: boolean, initialDelayMs?: number) => Promise<void>
}

/** One listener of the browser's, as the host document holds it: the part of a bridge server this file reads. */
export interface BridgeServer {
  readonly localAddress: string
  readonly localPort: number
  /** Registered once, in the turn the server is handed over: each connection is delivered to it as it arrives, and only after `reportAccepted`. */
  readonly onConnection: (listener: (socket: BridgeSocket) => void) => void
  readonly onReadEnd: (listener: (code: string | undefined, platformCode?: string) => void) => void
  /** One unit of accept demand: the browser accepts no connection nobody asked for. */
  readonly reportAccepted: () => void
  readonly close: () => Promise<void>
}

/** One datagram as the browser's bridge carries it. */
export interface BridgeDatagram {
  readonly data: Uint8Array
  readonly address: string
  readonly port: number
  readonly family: 'IPv4' | 'IPv6'
}

/** One datagram socket of the browser's, as the host document holds it: the part of a bridge datagram socket this file reads and writes. */
export interface BridgeUdpSocket {
  readonly localAddress: string
  readonly localPort: number
  readonly onDatagram: (listener: (datagram: BridgeDatagram) => void) => void
  readonly onReadEnd: (listener: (code: string | undefined, platformCode?: string) => void) => void
  readonly onFatal: (listener: (code: string) => void) => void
  /** Fires once per datagram the browser refused to send; absent in a browser that only counts them. */
  readonly onRefusal?: (listener: (refusal: SendRefusal) => void) => void
  readonly reportConsumed: (datagrams: number, bytes: number) => void
  /** Resolves once the datagram is handed on; a destination the grants do not cover is refused by the browser and reported to `onRefusal`, never rejected. */
  readonly send: (datagram: BridgeDatagram) => Promise<void>
  readonly close: () => Promise<void>
}

/**
 * What the host document asks of the browser for a component: `connect`, `lookup`, `listen` and `udpBind` of `orivonIntegration.net`, and
 * nothing else. A bridge that has no `netListen` or `netUdpBind` has no listener or datagram socket to give: the request is `denied`.
 */
export interface ComponentNetBridge {
  readonly netConnect: (opts: { host: string, port: number }) => Promise<BridgeSocket>
  readonly netLookup: (opts: { hostname: string }) => Promise<ReadonlyArray<{ readonly address: string, readonly family: 'IPv4' | 'IPv6' }>>
  readonly netListen?: (opts: { port: number, scope?: 'local' | 'network' }) => Promise<BridgeServer>
  readonly netUdpBind?: (opts: { port: number, scope?: 'local' | 'network' }) => Promise<BridgeUdpSocket>
}

export interface NetSession {
  /** Answers one request of the Worker. Never rejects. */
  readonly handle: (request: unknown) => Promise<NetOutcome>
  /** The Worker is gone: every socket it held is closed and every read waiting ends. */
  readonly close: () => void
}

/** Sockets one Worker may hold at once, those still connecting and the listeners and datagram sockets included; the browser's own allowance for the integration is the limit that matters. */
export const MAX_SOCKETS = 64

/** Refusals held for a datagram socket whose Worker has not taken them; one past this is lost, as its datagram was. */
const KEPT_REFUSALS = 64

/** Requests of one Worker being answered at once. A Worker that never waits for an answer is refused `limit` rather than buffered. */
export const MAX_IN_FLIGHT = 128

type Ended = { readonly code: string | undefined, readonly platformCode: string | undefined } | undefined

interface HeldSocket {
  readonly kind: 'socket'
  readonly socket: BridgeSocket
  readonly chunks: Uint8Array[]
  /** Set once the peer ended its side or the connection failed: what a read finds when `chunks` is empty. */
  ended: Ended
  reader: { readonly max: number, readonly settle: (outcome: NetOutcome) => void } | undefined
}

/** A listener: the connections it accepted that the Worker has not yet taken, by the number each was given, and the one `accept` waiting for the next. */
interface HeldServer {
  readonly kind: 'server'
  readonly server: BridgeServer
  readonly queued: number[]
  ended: Ended
  waiter: ((outcome: NetOutcome) => void) | undefined
  /** A connection was turned away for lack of room, and it used up what the waiting `accept` had asked of the browser. */
  starved: boolean
}

/** A datagram socket: what arrived and the Worker has not yet taken, and the one `udp-recv` waiting for the next. */
interface HeldUdp {
  readonly kind: 'udp'
  readonly socket: BridgeUdpSocket
  readonly queued: BridgeDatagram[]
  readonly refusals: SendRefusal[]
  ended: Ended
  waiter: ((outcome: NetOutcome) => void) | undefined
}

type Held = HeldSocket | HeldServer | HeldUdp

const refused = (code: string, platformCode?: string): NetOutcome => ({ ok: false, code, ...(platformCode === undefined ? {} : { platformCode }) })
const done: NetOutcome = { ok: true, value: { kind: 'done' } }
const answer = (value: NetValue): NetOutcome => ({ ok: true, value })

/** An error the bridge rejected with, as the code (and platform code) that crosses to the Worker; anything else is `unavailable`. */
function outcomeOf (error: unknown): NetOutcome {
  const { code, platformCode } = typeof error === 'object' && error !== null ? error as { code?: unknown, platformCode?: unknown } : {}
  return refused(typeof code === 'string' ? code : 'unavailable', typeof platformCode === 'string' ? platformCode : undefined)
}

const isInteger = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

/** `scope` as `orivon.net` takes it: absent, `'local'` or `'network'`; anything else is no request. */
const scopeOf = (value: unknown): { readonly scope?: 'local' | 'network' } | undefined => value === undefined ? {} : value === 'local' || value === 'network' ? { scope: value } : undefined

/** The request as a typed value, or undefined when it is not one a Worker may send. */
export function parseNetRequest (raw: unknown): NetRequest | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const request = raw as Record<string, unknown>
  switch (request.op) {
    case 'connect':
      return typeof request.host === 'string' && request.host !== '' && request.host.length <= 255 && isInteger(request.port, 1, 65535) ? { op: 'connect', host: request.host, port: request.port } : undefined
    case 'lookup':
      return typeof request.hostname === 'string' && request.hostname !== '' && request.hostname.length <= 255 ? { op: 'lookup', hostname: request.hostname } : undefined
    case 'listen': case 'udp-bind': {
      const scope = scopeOf(request.scope)
      return isInteger(request.port, 0, 65535) && scope !== undefined ? { op: request.op, port: request.port, ...scope } : undefined
    }
    case 'accept': case 'udp-recv':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) ? { op: request.op, socket: request.socket } : undefined
    case 'udp-send':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) && typeof request.address === 'string' && request.address !== '' && request.address.length <= 255 && isInteger(request.port, 1, 65535) && request.data instanceof Uint8Array && request.data.byteLength <= WRITE_BYTES
        ? { op: 'udp-send', socket: request.socket, address: request.address, port: request.port, data: request.data }
        : undefined
    case 'read':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) && isInteger(request.max, 1, READ_BYTES) ? { op: 'read', socket: request.socket, max: request.max } : undefined
    case 'write':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) && request.data instanceof Uint8Array && request.data.byteLength <= WRITE_BYTES ? { op: 'write', socket: request.socket, data: request.data } : undefined
    case 'end': case 'abort': case 'close':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) ? { op: request.op, socket: request.socket } : undefined
    case 'no-delay':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) && typeof request.on === 'boolean' ? { op: 'no-delay', socket: request.socket, on: request.on } : undefined
    case 'keep-alive':
      return isInteger(request.socket, 1, Number.MAX_SAFE_INTEGER) && typeof request.on === 'boolean' && (request.delayMs === undefined || isInteger(request.delayMs, 0, 2 ** 31))
        ? { op: 'keep-alive', socket: request.socket, on: request.on, ...(request.delayMs === undefined ? {} : { delayMs: request.delayMs }) }
        : undefined
    default:
      return undefined
  }
}

/** A session over `bridge`; without one (the document was given no network) every request for a socket is refused `denied`. */
export function createNetSession (bridge: ComponentNetBridge | undefined): NetSession {
  const sockets = new Map<number, Held>()
  let next = 0
  let closed = false
  let inFlight = 0
  let opening = 0

  /** Hands a waiting read what has arrived, or how the connection ended. */
  function flushSocket (held: HeldSocket): void {
    const reader = held.reader
    if (reader === undefined) return
    const first = held.chunks[0]
    if (first !== undefined) {
      held.reader = undefined
      const taken = first.byteLength <= reader.max ? held.chunks.shift() as Uint8Array : first.subarray(0, reader.max)
      if (taken !== first) held.chunks[0] = first.subarray(reader.max)
      held.socket.reportConsumed(taken.byteLength)
      reader.settle(answer({ kind: 'data', data: taken.slice() }))
    } else if (held.ended !== undefined) {
      held.reader = undefined
      reader.settle(held.ended.code === undefined ? answer({ kind: 'data', data: new Uint8Array(0) }) : refused(held.ended.code, held.ended.platformCode))
    }
  }

  /** What a waiting `accept` or `udp-recv` finds once its holder has ended: `done` for a graceful end, the code of the failure otherwise. */
  const endOf = (ended: NonNullable<Ended>): NetOutcome => ended.code === undefined ? done : refused(ended.code, ended.platformCode)

  /** Hands a waiting `accept` the next connection that arrived, or how the listener ended. */
  function flushServer (held: HeldServer): void {
    const waiter = held.waiter
    if (waiter === undefined) return
    const id = held.queued.shift()
    const accepted = id === undefined ? undefined : sockets.get(id)
    if (id !== undefined && accepted?.kind === 'socket') {
      held.waiter = undefined
      waiter(answer({ kind: 'socket', facts: factsOf(id, accepted.socket) }))
    } else if (id !== undefined) {
      flushServer(held)
    } else if (held.ended !== undefined) {
      held.waiter = undefined
      waiter(endOf(held.ended))
    }
  }

  /** Hands a waiting `udp-recv` the next datagram that arrived, or how the socket ended. */
  function flushUdp (held: HeldUdp): void {
    const waiter = held.waiter
    if (waiter === undefined) return
    const refusal = held.refusals.shift()
    if (refusal !== undefined) {
      held.waiter = undefined
      waiter(answer({ kind: 'refusal', refusal: { address: refusal.address, port: refusal.port, code: refusal.code } }))
      return
    }
    const datagram = held.queued.shift()
    if (datagram !== undefined) {
      held.waiter = undefined
      held.socket.reportConsumed(1, datagram.data.byteLength)
      waiter(answer({ kind: 'datagram', datagram: { data: datagram.data.slice(), address: datagram.address, port: datagram.port, family: datagram.family } }))
    } else if (held.ended !== undefined) {
      held.waiter = undefined
      waiter(endOf(held.ended))
    }
  }

  function flush (held: Held): void {
    if (held.kind === 'socket') flushSocket(held)
    else if (held.kind === 'server') flushServer(held)
    else flushUdp(held)
  }

  const forget = (id: number): Held | undefined => {
    const held = sockets.get(id)
    sockets.delete(id)
    if (held !== undefined) {
      held.ended ??= { code: undefined, platformCode: undefined }
      flush(held)
      askAgain()
    }
    return held
  }

  const factsOf = (id: number, socket: BridgeSocket): NetSocketFacts => ({ socket: id, remoteAddress: socket.remoteAddress, remotePort: socket.remotePort, localAddress: socket.localAddress, localPort: socket.localPort })

  /** Takes a socket the browser handed over under a number of its own, listening for what it is sent in this turn: nothing is delivered later to a socket nobody listens to. */
  function hold (socket: BridgeSocket): number {
    next += 1
    const id = next
    const held: HeldSocket = { kind: 'socket', socket, chunks: [], ended: undefined, reader: undefined }
    sockets.set(id, held)
    socket.onData((chunk) => { held.chunks.push(chunk); flush(held) })
    socket.onReadEnd((code, platformCode) => { held.ended ??= { code, platformCode }; flush(held) })
    socket.onFatal((code) => { held.ended ??= { code, platformCode: undefined }; flush(held) })
    return id
  }

  /** Whether another socket of any kind may be opened now: a socket still opening holds its place, so a Worker that sends its requests without waiting is counted as it would be if it waited. */
  const hasRoom = (): boolean => sockets.size + opening < MAX_SOCKETS

  /** Once a place is free, asks the browser again for each connection an `accept` still waits for after one was turned away. */
  function askAgain (): void {
    if (closed) return
    for (const held of sockets.values()) {
      if (!hasRoom()) return
      if (held.kind !== 'server' || !held.starved) continue
      held.starved = false
      if (held.waiter !== undefined && held.ended === undefined) held.server.reportAccepted()
    }
  }

  /** Asks the browser for a socket, holding its place meanwhile; one that fails to open gives the place back. */
  async function open<T> (ask: () => Promise<T>): Promise<T> {
    opening += 1
    try {
      const opened = await ask()
      opening -= 1
      return opened
    } catch (error) {
      opening -= 1
      askAgain()
      throw error
    }
  }

  async function connect (host: string, port: number): Promise<NetOutcome> {
    if (bridge === undefined) return refused('denied')
    if (!hasRoom()) return refused('limit')
    const socket = await open(async () => await bridge.netConnect({ host, port }))
    if (closed) {
      socket.close().catch(() => undefined)
      return refused('unavailable')
    }
    return answer({ kind: 'socket', facts: factsOf(hold(socket), socket) })
  }

  async function listen (port: number, scope: { readonly scope?: 'local' | 'network' }): Promise<NetOutcome> {
    if (bridge?.netListen === undefined) return refused('denied')
    if (!hasRoom()) return refused('limit')
    const server = await open(async () => await bridge.netListen!({ port, ...scope }))
    if (closed) {
      server.close().catch(() => undefined)
      return refused('unavailable')
    }
    next += 1
    const id = next
    const held: HeldServer = { kind: 'server', server, queued: [], ended: undefined, waiter: undefined, starved: false }
    sockets.set(id, held)
    server.onConnection((socket) => {
      // A connection that arrives with no room, or after its listener or the Worker is gone, is turned away rather than held under no number.
      if (closed || !sockets.has(id) || !hasRoom()) {
        held.starved = held.waiter !== undefined
        socket.close().catch(() => undefined)
        return
      }
      held.starved = false
      held.queued.push(hold(socket))
      flushServer(held)
    })
    server.onReadEnd((code, platformCode) => { held.ended ??= { code, platformCode }; flushServer(held) })
    return answer({ kind: 'server', facts: { socket: id, localAddress: server.localAddress, localPort: server.localPort } })
  }

  async function udpBind (port: number, scope: { readonly scope?: 'local' | 'network' }): Promise<NetOutcome> {
    if (bridge?.netUdpBind === undefined) return refused('denied')
    if (!hasRoom()) return refused('limit')
    const socket = await open(async () => await bridge.netUdpBind!({ port, ...scope }))
    if (closed) {
      socket.close().catch(() => undefined)
      return refused('unavailable')
    }
    next += 1
    const id = next
    const held: HeldUdp = { kind: 'udp', socket, queued: [], refusals: [], ended: undefined, waiter: undefined }
    sockets.set(id, held)
    socket.onRefusal?.((refusal) => {
      if (held.refusals.length >= KEPT_REFUSALS) return
      held.refusals.push(refusal)
      flushUdp(held)
    })
    socket.onDatagram((datagram) => { held.queued.push(datagram); flushUdp(held) })
    socket.onReadEnd((code, platformCode) => { held.ended ??= { code, platformCode }; flushUdp(held) })
    socket.onFatal((code) => { held.ended ??= { code, platformCode: undefined }; flushUdp(held) })
    return answer({ kind: 'udp', facts: { socket: id, localAddress: socket.localAddress, localPort: socket.localPort } })
  }

  /** Closes what `held` holds. A listener's connections the Worker has not taken are closed with it: nothing else could name them. */
  async function release (held: Held): Promise<void> {
    if (held.kind === 'server') {
      for (const id of held.queued.splice(0)) {
        const unaccepted = forget(id)
        if (unaccepted?.kind === 'socket') unaccepted.socket.close().catch(() => undefined)
      }
      await held.server.close()
    } else {
      await held.socket.close()
    }
  }

  async function run (request: NetRequest): Promise<NetOutcome> {
    if (request.op === 'connect') return await connect(request.host, request.port)
    if (request.op === 'lookup') return bridge === undefined ? refused('denied') : answer({ kind: 'addresses', addresses: (await bridge.netLookup({ hostname: request.hostname })).map(({ address, family }) => ({ address, family })) })
    if (request.op === 'listen') return await listen(request.port, request.scope === undefined ? {} : { scope: request.scope })
    if (request.op === 'udp-bind') return await udpBind(request.port, request.scope === undefined ? {} : { scope: request.scope })
    const held = sockets.get(request.socket)
    if (held === undefined) return refused('closed')
    if (request.op === 'close') {
      forget(request.socket)
      await release(held)
      return done
    }
    // Each other request is for one kind of socket, and a request for a socket of another kind is no request.
    if (request.op === 'accept') {
      if (held.kind !== 'server' || held.waiter !== undefined) return refused('invalid')
      const listener = held
      return await new Promise<NetOutcome>((resolve) => {
        listener.waiter = resolve
        // Demand is asked of the browser only when no connection waits for the Worker: it accepts nothing nobody asked for.
        if (listener.queued.length === 0 && listener.ended === undefined) listener.server.reportAccepted()
        flushServer(listener)
      })
    }
    if (request.op === 'udp-recv') {
      if (held.kind !== 'udp' || held.waiter !== undefined) return refused('invalid')
      const udp = held
      return await new Promise<NetOutcome>((resolve) => { udp.waiter = resolve; flushUdp(udp) })
    }
    if (request.op === 'udp-send') {
      if (held.kind !== 'udp') return refused('invalid')
      await held.socket.send({ data: request.data.slice(), address: request.address, port: request.port, family: request.address.includes(':') ? 'IPv6' : 'IPv4' })
      return done
    }
    if (held.kind !== 'socket') return refused('invalid')
    switch (request.op) {
      case 'read':
        if (held.reader !== undefined) return refused('invalid')
        return await new Promise<NetOutcome>((resolve) => { held.reader = { max: request.max, settle: resolve }; flushSocket(held) })
      case 'write':
        await held.socket.write(request.data.slice())
        return done
      case 'end':
        await held.socket.endWrite()
        return done
      case 'abort':
        held.socket.abortWrite()
        return done
      case 'no-delay':
        await held.socket.setNoDelay(request.on)
        return done
      case 'keep-alive':
        await held.socket.setKeepAlive(request.on, request.delayMs)
        return done
    }
  }

  return {
    handle: async (raw) => {
      const request = parseNetRequest(raw)
      if (request === undefined) return refused('invalid')
      if (closed) return refused('unavailable')
      if (inFlight >= MAX_IN_FLIGHT) return refused('limit')
      inFlight += 1
      try {
        return await run(request)
      } catch (error) {
        return outcomeOf(error)
      } finally {
        inFlight -= 1
      }
    },
    close: () => {
      closed = true
      for (const id of [...sockets.keys()]) {
        const held = forget(id)
        if (held !== undefined) release(held).catch(() => undefined)
      }
    }
  }
}
