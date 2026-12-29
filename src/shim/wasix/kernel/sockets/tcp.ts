// A TCP socket: unbound, bound, listening, connecting or connected. orivon.net binds and listens in one call, so a bind
// opens the listener at once: a bind to port 0 answers the real port, and a port in use is refused at bind as Linux
// refuses it. A site without the listen grant gets a port only the family can see, and a connect to a port the family
// itself listens on is joined inside the kernel and asks orivon.net for nothing.

import type { TcpServer, TcpSocket as NetSocket } from '../../../../contracts/handles.js'
import { addressGot, type IpAddress, isLoopback, isUnspecified, parseAddress, type SocketNet } from '../../../wasi-p2/addresses.js'
import { openAtScope } from '../../../bind-scope.js'
import { type Ahead, LOOK, MOST_AHEAD, type SharedReads, type TakesPosted } from '../../shared-reads.js'
import { dialResolvedAddress } from '../../../wasi-p2/by-name.js'
import type { BindScope } from '../../../../contracts/index.js'
import { bindPlace, ipFamily, listenOn, noIPv6, takesFamily } from '../browser-members.js'
import { connectFromPort, portDenied, portTaken } from '../../../from-port.js'
import { portReleased } from '../../../port-releases.js'
import { Place } from '../placed.js'
import type { Call, Readiness } from '../types.js'
import { AcceptQueue } from './accept-queue.js'
import { type Endpoint, anyAddress, bytesOfAddress, familyOf, isHere, isStandIn, loopbackAddress, seenBy, unmapped } from './address.js'
import { Connection, type ConnectionLimits } from './connection.js'
import { TcpOutside } from './outside.js'
import { HeldOutput } from './held-output.js'
import { E, fail, failWith, socketErrno } from './errnos.js'
import type { FamilyNet, Target } from './family.js'
import { LinkEnd } from './link.js'
import { SIGPIPE } from '../signals.js'
import { Option, SocketOptions } from './options.js'
import { isElsewhere, isOwn } from './local-addresses.js'
import { type ReceiveFlags, type Received, type SendFlags, NONBLOCK, SOCKET_STREAM, STATUS, Socket } from './socket.js'

function joined (parts: readonly Uint8Array[], length: number): Uint8Array {
  if (parts.length === 1) return parts[0] as Uint8Array
  const out = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

type State = 'idle' | 'bound' | 'listening' | 'connecting' | 'connected'

export interface Listener extends Target {
  readonly queue: { offer: (end: LinkEnd, signal: AbortSignal) => Promise<void> }
}

export class TcpSocket extends Socket implements TakesPosted {
  readonly filetype = SOCKET_STREAM
  readonly tellsAll = true
  #state: State = 'idle'
  #local: Endpoint | undefined
  #remote: Endpoint | undefined
  /** The outside listener this socket holds the port with, which others of the family may share. */
  #outside: TcpOutside | undefined
  /** The port a bind named, or a listener outside picked: what a connect of this socket goes out from. */
  #ownPort: number | undefined
  /** The system chose the port (a bind to port 0), so a connection may leave from another where this one is taken. */
  #anyPort = false
  /** Bound to `::` and given the loopback alone (family.ts). */
  #bothLoopbacks = false
  /** Why there is no outside listener under a bound socket: 0 where there is one, or none was asked yet. */
  #refused = 0
  /** Set while a bound socket has not asked for its outside listener: a bind to a named port asks at listen. */
  #asked = false
  #releaseHold: (() => void) | undefined
  readonly #held = new HeldOutput((data) => { this.#connection?.write(data, true) })
  #withdraw: (() => void) | undefined
  #queue: AcceptQueue | undefined
  #connection: Connection | LinkEnd | undefined
  /** A bind or a listen on its way, which whatever else would change the socket waits for. */
  #binding: Promise<void> | undefined
  #stopBudget: (() => void) | undefined
  #dialing: AbortController | undefined
  /** The last attempt failed and no connect has collected it: the next one reports it, or ECONNABORTED where it was read. */
  #failed = false
  /** A failed attempt was collected: the socket polls as closed until another attempt. */
  #spent = false
  /** A `connect` that answered EINPROGRESS has not been answered again: the next one answers 0 once, as on Linux. */
  #unanswered = false
  /** Where it says that it has nothing to read, and room for a small write (../../shared-reads.ts). */
  readonly #place = new Place(() => {
    // Whatever is told of ends the offer.
    this.#settle(true)
    const connection = this.#connection
    const whole = connection !== undefined && connection.error === 0 && this.pending === 0
    return {
      look: whole && connection.available === 0 && !connection.ended ? LOOK.QUIET : LOOK.ASK,
      // A write to a peer that has ended may reset the connection, which the next write, by another thread too, is told of: the kernel does it while its thread waits.
      room: whole && !connection.writeShut && !connection.finished ? connection.room : 0
    }
  }, this)
  /** How long the connection took to make, which is the round trip the host measured. */
  connectMs = 0

  constructor (net: FamilyNet, family: 4 | 6 | 'unix', options?: SocketOptions) {
    super(net, family, options)
  }

  /** A connection accepted or made: the socket is connected from the start. */
  static connected (net: FamilyNet, family: 4 | 6, options: SocketOptions, handle: NetSocket | LinkEnd, local: Endpoint, remote: Endpoint): TcpSocket {
    const socket = new TcpSocket(net, family, options)
    socket.#local = local
    socket.#remote = remote
    socket.#attach(handle)
    return socket
  }

  placeIn (reads: SharedReads): number | undefined {
    return this.released ? undefined : this.#place.in(reads)
  }

  /** What a program's threads read by themselves is read from here on: before anybody looks at the input. With `back` they read no more of what they were offered. */
  #settle (back = false): void {
    const bytes = this.#place.taken(back)
    if (bytes > 0) this.#connection?.take(bytes, false)
  }

  ahead (reads: SharedReads, most: number): Ahead | undefined {
    this.#settle(true)
    const connection = this.#connection
    if (connection === undefined || connection.error !== 0 || connection.ended || this.pending !== 0 || this.peekOffset !== -1) return undefined
    // Its peer, or another of the family, may wait for the room this input takes: nobody is told when a thread has taken it.
    if (connection.available === 0 || connection.available > most || connection.available * 2 > this.options.buffer(Option.RECV_BUF_SIZE) || this.net.budget.room < MOST_AHEAD) return undefined
    if (this.#least > 1) return undefined
    const id = this.placeIn(reads)
    return id === undefined ? undefined : { ...reads.offer(id), data: connection.take(connection.available, true) }
  }

  /** `SO_RCVLOWAT`: how much there is to be before a read is due. As on Linux never more than half of what the buffer takes. */
  get #least (): number {
    return Math.max(1, Math.min(Number(this.options.sizes.get(Option.RECV_LOWAT)), this.options.buffer(Option.RECV_BUF_SIZE) / 2))
  }

  /** Whether Linux tells whoever watches of what there is to read: not of less than a read waits for, even where a socket shut for reading is ready all the same. */
  get #due (): boolean {
    const connection = this.#connection
    return connection === undefined || connection.finished || connection.available >= this.#least
  }

  override resized (option: number): void {
    this.#settle(true)
    // It tells of it once more as the least changes.
    if (option === Option.RECV_LOWAT && this.#connection !== undefined && this.#due) this.newInput()
    else super.resized(option)
  }

  protected override notify (): void {
    this.#place.tell()
    super.notify()
  }

  #ip (): 4 | 6 {
    return this.family === 'unix' ? fail('INVAL') : this.family
  }

  #attach (handle: NetSocket | LinkEnd): void {
    this.#state = 'connected'
    const limits: ConnectionLimits = {
      receive: () => this.options.buffer(Option.RECV_BUF_SIZE),
      send: () => this.options.buffer(Option.SEND_BUF_SIZE),
      budget: this.net.budget,
      onInput: () => { if (this.#due || this.#connection?.broken === true) this.newInput(); else this.notify() },
      onRoom: () => { this.newRoom() }
    }
    this.#connection = handle instanceof LinkEnd ? handle.attach(limits) : new Connection(handle, limits)
    this.#stopBudget = this.net.budget.onChange(() => { this.newRoom() })
    if (this.options.flag(Option.NO_DELAY)) handle.setNoDelay(true).catch(() => {})
    if (this.options.flag(Option.KEEP_ALIVE)) handle.setKeepAlive(true).catch(() => {})
    this.newRoom()
  }

  override setFlag (option: number, on: boolean): void {
    super.setFlag(option, on)
    const handle = this.#connection?.handle
    if (option === Option.NO_DELAY) handle?.setNoDelay(on).catch(() => {})
    if (option === Option.KEEP_ALIVE) handle?.setKeepAlive(on).catch(() => {})
  }

  override isListening (): boolean { return this.#state === 'listening' }

  override localEndpoint (): Endpoint {
    return this.#local ?? super.localEndpoint()
  }

  override peerEndpoint (): Endpoint {
    return this.#state === 'connected' && this.#remote !== undefined && this.#connection?.broken !== true ? this.#remote : fail('NOTCONN')
  }

  override isBound (): boolean { return this.#state !== 'idle' }

  override pathMtu (): number | undefined {
    const remote = this.#state === 'connected' ? this.#remote : undefined
    return remote === undefined ? undefined : isLoopback(unmapped(remote.address)) ? 65_535 : 1500
  }

  override unsent (): number { return this.#connection?.unsent ?? 0 }

  /** `SO_ERROR` reads and clears what broke the connection, as the next send or receive would. */
  protected override takeError (): number {
    const connection = this.#connection
    if (connection === undefined || connection.error === 0) return super.takeError()
    const errno = connection.error
    connection.error = 0
    return errno
  }

  /** `TCP_*` as `TCP_INFO` answers it. */
  tcpState (): number {
    if (this.#state === 'listening') return 10
    if (this.#state === 'connecting') return 2
    if (this.#state !== 'connected') return 7
    const connection = this.#connection as Connection | LinkEnd
    if (connection.broken) return 7
    // What was sent is acknowledged by the computer at once: a shut writer waits for the peer's end (FIN_WAIT2), and after both ends it is closed.
    if (connection.writeShut) return connection.ended ? 7 : 5
    return connection.ended ? 8 : 1
  }

  /** Whether a connection was made, which stays so after either end is shut. */
  get madeConnection (): boolean { return this.#state === 'connected' }

  status (): number {
    if (this.#failed || this.#spent) return STATUS.FAILED
    if (this.#state === 'idle' || this.#state === 'connecting') return STATUS.OPENING
    return STATUS.OPENED
  }

  async bind (_call: Call, at: Endpoint): Promise<void> {
    this.errorIfReleased()
    const family = this.#ip()
    if (this.#state !== 'idle' || this.#binding !== undefined) fail('INVAL')
    if (familyOf(at.address) !== family) fail('AFNOSUPPORT')
    if (family === 6 && this.options.flag(Option.ONLY_V6) && unmapped(at.address).tag === 'ipv4') fail('INVAL')
    if (!await isOwn(this.net, at.address)) fail('ADDRNOTAVAIL')
    await this.#exclusive(async () => {
      // Another bind may have finished while the address was looked up.
      if (this.#state !== 'idle') fail('INVAL')
      await this.#openPort(at)
    })
  }

  /** Runs `work` as the only bind or listen there is, after any on its way. */
  async #exclusive (work: () => Promise<void>): Promise<void> {
    while (this.#binding !== undefined) await this.#binding.catch(() => {})
    this.errorIfReleased()
    const running = work()
    this.#binding = running
    try {
      await running
    } finally {
      if (this.#binding === running) this.#binding = undefined
    }
  }

  /**
   * Holds the port in the family. A bind to port 0 opens the outside listener at once, for its port; one to a named
   * port asks at listen, so a socket that only binds (the C library's own probe among them) opens nothing outside.
   */
  async #openPort (at: Endpoint): Promise<void> {
    const reusePort = this.options.flag(Option.REUSE_PORT)
    let { port, address } = at
    const shares = (): boolean => this.options.flag(Option.REUSE_ADDR) && this.#state !== 'listening'
    let release = port === 0 ? undefined : this.net.hold({ protocol: 'tcp', local: at, owner: this, reusePort, shares, onlyV6: this.options.flag(Option.ONLY_V6) })
    this.#ownPort = port === 0 ? undefined : port
    this.#anyPort = port === 0
    if (port === 0) {
      ({ port, address } = await this.#listenOutside(at))
      if (port === 0) port = this.net.virtualPort('tcp')
      else this.#ownPort = port
      release = this.net.hold({ protocol: 'tcp', local: { address, port }, owner: this, reusePort, shares, onlyV6: this.options.flag(Option.ONLY_V6), bothLoopbacks: this.#gotLoopback(at.address, address) })
    }
    this.#releaseHold = release
    this.#bothLoopbacks = this.#gotLoopback(at.address, address)
    this.#local = { address, port }
    this.#state = 'bound'
  }

  /** Whether a bind to `::` was given the loopback alone. */
  #gotLoopback (asked: IpAddress, got: IpAddress): boolean { return familyOf(asked) === 6 && isUnspecified(asked) && isLoopback(got) }

  /** The listener others reach, or why there is none; answers where it is, port 0 where there is none. */
  async #listenOutside (at: Endpoint): Promise<Endpoint> {
    const net = this.net.net
    if (net === undefined) {
      this.#asked = true
      this.#refused = E.NETUNREACH as number
      return at
    }
    const scope: BindScope = this.options.onLoopbackDevice || isLoopback(unmapped(at.address)) ? 'local' : 'network'
    const found = await this.net.outside.once(`tcp:${at.port}`, async () => await this.#openOutside(net, at, scope))
    // Answered: a request that threw is made again by the next listen.
    this.#asked = true
    if (found === undefined) return at
    if (this.released) {
      found.leave(this)
      fail('BADF')
    }
    this.#outside = found
    this.net.tellOfWiderReach(at.address, found.server.localPort, found.server.localAddress)
    const address = this.options.onLoopbackDevice ? at.address : seenBy(this.#ip(), addressGot(unmapped(at.address), found.server.localAddress))
    return { address, port: found.server.localPort }
  }

  /** The family's listener on the port, joined, or a new one; undefined where the port may not be listened on outside. */
  async #openOutside (net: SocketNet, at: Endpoint, scope: BindScope): Promise<TcpOutside | undefined> {
    let ip = ipFamily(at.address, this.options.flag(Option.ONLY_V6))
    // A browser without IPv6 opens IPv4 under any address, as before.
    if (ip !== 'ipv4' && !await takesFamily(net, 'tcp')) ip = 'ipv4'
    const ports = this.net.outside.tcp
    // Kept to the loopback, no address of another interface is opened.
    const where = isStandIn(at.address) || (unmapped(at.address).tag === 'ipv6' && ip === 'ipv4') || (this.options.onLoopbackDevice && !isLoopback(unmapped(at.address))) ? {} : bindPlace(unmapped(at.address))
    const place = `${scope} ${where.address ?? ''}`
    const held = at.port === 0 ? undefined : ports.get(at.port, ip, (each) => each.serves(place))
    // Sharing was settled when the port was bound. One that only waits for its last connections is taken up again.
    if (held !== undefined) {
      held.join(this)
      return held
    }
    let server: TcpServer
    try {
      await portReleased('tcp', at.port)
      // A site with the local grant alone is given the loopback, which names no other address.
      server = await openAtScope((s) => listenOn(net, at.port, s, ip, s === 'local' && scope === 'network' ? {} : where), scope)
    } catch (error) {
      const absent = noIPv6(error)
      // Without IPv6 nobody outside could reach it, and the family's own ::1 is there whatever the computer has.
      if (absent !== undefined) return ip === 'ipv6' ? undefined : fail(absent)
      const errno = socketErrno(error)
      // The computer opens one of the two alone: they share it, and each still hears only what its own address is sent.
      const beside = errno === E.ADDRINUSE ? ports.get(at.port, ip, (each) => each.used) : undefined
      if (beside !== undefined) {
        beside.join(this)
        return beside
      }
      this.net.told.failed('listen', errno, at.address, at.port)
      // A bind to port 0 never finds its port taken on Linux: here it asks for one of the granted ports, and all are in use.
      if (errno !== E.ACCES && !(errno === E.ADDRINUSE && at.port === 0)) failWith(errno)
      this.#refused = E.ACCES as number
      return undefined
    }
    const found: TcpOutside = new TcpOutside(server, place, () => { ports.delete(server.localPort, ip, found) })
    ports.set(server.localPort, ip, found)
    found.join(this)
    return found
  }

  override async listen (_call: Call, backlog: number): Promise<void> {
    this.errorIfReleased()
    this.#ip()
    await this.#exclusive(async () => { await this.#startListening(backlog) })
  }

  async #startListening (backlog: number): Promise<void> {
    if (this.#state === 'listening') { (this.#queue as AcceptQueue).backlog = backlog; return }
    if (this.#state === 'idle') await this.#openPort({ address: anyAddress(this.#ip()), port: 0 })
    if (this.#state !== 'bound') fail('INVAL')
    const asked = this.#local as Endpoint
    if (!this.#asked) this.#local = await this.#listenOutside(asked)
    const local = this.#local as Endpoint
    this.#bothLoopbacks ||= this.#gotLoopback(asked.address, local.address)
    // Two that share a port through SO_REUSEADDR may both be bound; one alone listens.
    const other = this.net.find<Listener>('tcp', { address: local.address, port: local.port })
    if (other !== undefined && other.fallback !== true && !(other.reusePort && this.options.flag(Option.REUSE_PORT))) fail('ADDRINUSE')
    // A listener only the family reaches stands for a loopback one; a server meant for others must be told no.
    if (this.#outside === undefined && this.#refused !== 0 && !isLoopback(unmapped(local.address))) {
      if (this.#refused !== E.ACCES) fail('NETUNREACH')
      this.net.told.mayNot('tcp.listen', asked.address, asked.port)
      fail('ACCES')
    }
    if (this.#outside === undefined && this.#refused !== 0) this.net.tellOfOwnReach(local.port)
    const queue = new AcceptQueue(() => { this.newInput() })
    queue.backlog = backlog
    this.#queue = queue
    const listener: Listener = {
      protocol: 'tcp', local, owner: this, reusePort: this.options.flag(Option.REUSE_PORT), onlyV6: this.options.flag(Option.ONLY_V6), bothLoopbacks: this.#bothLoopbacks, queue
    }
    const withdraw = this.net.offer(listener)
    const over = this.net.told.listening(local, this.#outside !== undefined)
    this.#withdraw = () => { withdraw(); over() }
    this.#state = 'listening'
    this.#outside?.listen({ queue, at: local.address, onLoopbackDevice: () => this.options.onLoopbackDevice })
    this.notify()
  }

  override async accept (call: Call, dontWait?: boolean): Promise<{ readonly file: Socket, readonly peer: Endpoint }> {
    this.errorIfReleased()
    if (this.#state !== 'listening') fail('INVAL')
    const queue = this.#queue as AcceptQueue
    const handle = await this.waitFor(call, () => {
      if (this.#state !== 'listening') fail('INVAL')
      const next = queue.take()
      if (next !== undefined) return next
      // The listener's own failure, so that a server does not retry for ever on an errno that asks it to.
      if (queue.failure !== 0) failWith(queue.failure)
      return undefined
    }, { dontWait, timeoutMs: this.options.milliseconds(Option.ACCEPT_TIMEOUT) ?? this.options.milliseconds(Option.RECV_TIMEOUT) })
    const family = this.#ip()
    const local = this.#local as Endpoint
    const remote: Endpoint = { address: seenBy(family, parseAddress(handle.remoteAddress) ?? anyAddress(family)), port: handle.remotePort }
    const at: Endpoint = { address: seenBy(family, parseAddress(handle.localAddress) ?? local.address), port: handle.localPort }
    const file = TcpSocket.connected(this.net, family, this.options.copy(), handle, at, remote)
    return { file, peer: remote }
  }

  /** Stops taking connections and lets the port go: the outside listener stays while another of the family holds it. */
  #dropListener (): void {
    const reset = this.#queue?.close() ?? []
    const outside = this.#outside
    if (outside === undefined) return
    this.#outside = undefined
    this.#asked = false
    if (this.#queue !== undefined) outside.unlisten(this.#queue, reset)
    outside.leave(this)
  }

  async connect (call: Call, to: Endpoint): Promise<void> {
    this.errorIfReleased()
    while (this.#binding !== undefined) await this.#binding.catch(() => {})
    this.errorIfReleased()
    const family = this.#ip()
    if (this.#state === 'connected') {
      if (!this.#unanswered) fail('ISCONN')
      this.#unanswered = false
      return
    }
    if (this.#state === 'connecting') fail('ALREADY')
    if (this.#state === 'listening') fail('ISCONN')
    if (familyOf(to.address) !== family) fail('AFNOSUPPORT')
    const real = unmapped(to.address)
    if (family === 6 && real.tag === 'ipv4' && this.options.flag(Option.ONLY_V6)) fail('NETUNREACH')
    if (to.port === 0) fail('CONNREFUSED')
    // No stream reaches a broadcast or multicast address, which Linux says at once.
    const first = bytesOfAddress(real)[0] as number
    if (real.tag === 'ipv4' ? first >= 224 : first === 0xff) fail('NETUNREACH')
    if (this.options.onLoopbackDevice && await isElsewhere(this.net, real)) fail('NETUNREACH')
    if (this.#failed) {
      // As Linux: this call only reports the attempt before and resets the socket, and the next one dials.
      this.#failed = false
      this.#spent = true
      const unread = this.takeError()
      if (unread !== 0) failWith(unread)
      fail('CONNABORTED')
    }
    this.#spent = false
    this.pending = 0
    const before = this.#state
    this.#dropListener()
    this.#state = 'connecting'
    const dialing = new AbortController()
    this.#dialing = dialing
    const started = performance.now()
    this.#dial({ address: real, port: to.port }, dialing.signal).then((joined) => {
      this.connectMs = performance.now() - started
      if (this.released || dialing.signal.aborted) { joined.handle.close().catch(() => {}); return }
      this.#local = { address: seenBy(family, joined.local.address), port: joined.local.port }
      this.#remote = { address: seenBy(family, joined.remote.address), port: joined.remote.port }
      this.#attach(joined.handle)
    }, (error: unknown) => {
      if (this.released) return
      this.#state = before
      this.#failed = true
      this.pending = dialing.signal.aborted ? E.TIMEDOUT : socketErrno(error)
      this.notify()
    }).finally(() => { if (this.#dialing === dialing) this.#dialing = undefined })
    this.#unanswered = (this.flags & NONBLOCK) !== 0
    if (this.#unanswered) fail('INPROGRESS')
    const timeout = this.options.milliseconds(Option.CONNECT_TIMEOUT) ?? this.options.milliseconds(Option.SEND_TIMEOUT)
    try {
      await this.waitFor(call, () => this.#state === 'connecting' ? undefined : true, { timeoutMs: timeout }, 'TIMEDOUT')
    } catch (error) {
      if (socketErrno(error) === E.TIMEDOUT) dialing.abort()
      throw error
    }
    const failure = this.takeError()
    if (failure !== 0) {
      this.#failed = false
      this.#spent = true
      failWith(failure)
    }
  }

  /**
   * Makes the connection to `to`, and names both ends by the address family of that. An IPv4 address is never given to it
   * mapped: the browser decides what a site may reach by the address it is asked for, and a computer without IPv6 reaches
   * the mapped one no other way.
   */
  async #dial (to: Endpoint, signal: AbortSignal): Promise<{ handle: NetSocket | LinkEnd, local: Endpoint, remote: Endpoint }> {
    const family = familyOf(to.address)
    const own = this.net.find<Listener>('tcp', to)
    if (own !== undefined) {
      // The address a bind named is the one the server sees: 127.0.0.2 is an address of its own.
      const bound = this.#local === undefined ? undefined : unmapped(this.#local.address)
      const named = bound !== undefined && isLoopback(bound) && familyOf(bound) === family
      const local: Endpoint = { address: named ? bound : loopbackAddress(family), port: this.#local?.port ?? this.net.virtualPort('tcp') }
      const remote: Endpoint = { address: isHere(to.address) ? loopbackAddress(family) : to.address, port: to.port }
      const [client, server] = LinkEnd.pair(local, remote)
      await own.queue.offer(server, signal)
      return { handle: client, local, remote }
    }
    // Bound and not listening refuses, as on Linux, and so does a listener that only waits for its last connections: the
    // outside listener behind either would accept.
    if (this.net.holds('tcp', to) || (isHere(to.address) && this.net.outside.tcp.has(to.port))) fail('CONNREFUSED')
    // Held here in the other family only, as by a server on ::1 alone: its listener outside has no family and would take this.
    if (isHere(to.address) && this.net.holds('tcp', { address: loopbackAddress(family === 4 ? 6 : 4), port: to.port })) fail('CONNREFUSED')
    const address = isHere(to.address) ? loopbackAddress(family) : to.address
    // Where the browser connects from the port asked for, the peer sees it; one without `localPort` picks its own.
    const port = this.#ownPort
    if (port !== undefined) await portReleased('tcp', port)
    const connect = async (from: { readonly localPort?: number }): Promise<NetSocket> => await dialResolvedAddress(this.net.names, address,
      async (host) => await this.net.need().connect({ host, port: to.port, signal, ...from }))
    // No browser connects from a port it listens on, which Linux does where the two sockets share it.
    const from = port !== undefined && this.net.outside.tcp.has(port) ? undefined : port
    const unusable = this.#anyPort ? (error: unknown): boolean => portDenied(error) || portTaken(error) : portDenied
    const handle = await connectFromPort(from, connect, unusable).catch((error: unknown) => {
      // A computer with no IPv6 outside still has the family's own ::1: nobody listening there refuses, as on Linux.
      if (isHere(to.address) && socketErrno(error) === E.AFNOSUPPORT) fail('CONNREFUSED')
      this.net.told.failed('connect', socketErrno(error), this.net.names.namesFor(address)[0] ?? address, to.port)
      throw error
    })
    const local: Endpoint = { address: seenBy(family, parseAddress(handle.localAddress) ?? anyAddress(family)), port: this.#local?.port ?? handle.localPort }
    const remote: Endpoint = { address: seenBy(family, parseAddress(handle.remoteAddress) ?? to.address), port: handle.remotePort }
    return { handle, local, remote }
  }

  async recv (call: Call, max: number, flags: ReceiveFlags): Promise<Received> {
    this.errorIfReleased()
    const connection = await this.#established(call, flags.dontWait)
    const whole = max > 0 && flags.waitAll === true && flags.dontWait !== true && flags.peek !== true && (this.flags & NONBLOCK) === 0
    // As on Linux a receive of no bytes waits for one all the same, and leaves it.
    const wanted = whole ? max : Math.max(1, Math.min(max, this.#least))
    const timeoutMs = this.options.milliseconds(Option.RECV_TIMEOUT)
    const parts: Uint8Array[] = []
    let got = 0
    do {
      // Taken inside the check, so that of two that wait for one arrival the second goes on waiting.
      const takeArrived = (): Uint8Array | undefined => {
        this.#settle(true)
        const enough = connection.available >= Math.min(wanted - got, this.options.buffer(Option.RECV_BUF_SIZE))
        return enough || connection.ended || connection.error !== 0 ? connection.take(max - got, flags.peek === true) : undefined
      }
      let part: Uint8Array
      try {
        part = await this.waitFor(call, takeArrived, { dontWait: flags.dontWait, timeoutMs })
      } catch (error) {
        // What has arrived, and no thread has taken since, is better than the errno of the wait that ended.
        this.#settle(true)
        if (connection.available === 0 && got === 0) throw error
        part = connection.take(max - got, flags.peek === true)
      }
      if (part.length === 0) break
      parts.push(part)
      got += part.length
    } while (whole && got < max && !connection.ended && connection.error === 0)
    // Behind the peer's end a read finds the end, whatever came after it.
    this.#place.tell()
    if (got === 0 && connection.error !== 0 && !connection.finished) {
      const errno = connection.error
      connection.error = 0
      failWith(errno)
    }
    return { data: joined(parts, got) }
  }

  async #established (call: Call, dontWait: boolean | undefined, without: 'NOTCONN' | 'PIPE' = 'NOTCONN'): Promise<Connection | LinkEnd> {
    if (this.#state === 'connecting') await this.waitFor(call, () => this.#state === 'connecting' ? undefined : true, { dontWait })
    if (this.#connection !== undefined) return this.#connection
    const failure = this.takeError()
    if (failure !== 0) failWith(failure)
    return fail(without)
  }

  takePosted (data: Uint8Array): void {
    const connection = this.#connection
    // Reset or shut since: lost, as what Linux still had to send is.
    if (connection === undefined || connection.error !== 0 || connection.writeShut) return
    if (this.#isCorked) this.#held.hold(data)
    else connection.write(this.#held.length > 0 ? this.#held.take(data) : data, true)
    this.#place.tell()
  }

  /** `TCP_CORK`. */
  get #isCorked (): boolean { return Number(this.options.kept.get('6:3') ?? 0) !== 0 }

  async send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number> {
    try {
      return await this.#send(call, data, flags)
    } finally {
      this.#place.tell()
    }
  }

  async #send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number> {
    this.errorIfReleased()
    // Linux answers a send on a socket that never had a peer with EPIPE, and a receive with ENOTCONN.
    const connection = await this.#established(call, flags.dontWait, 'PIPE')
    const timeoutMs = this.options.milliseconds(Option.SEND_TIMEOUT)
    const blocking = flags.dontWait !== true && (this.flags & NONBLOCK) === 0
    let sent = 0
    do {
      if (connection.error !== 0) {
        if (sent > 0) return sent
        const errno = connection.error
        connection.error = 0
        connection.shutWrite()
        failWith(errno)
      }
      if (connection.writeShut) fail('PIPE')
      if (data.length === 0) return 0
      if (sent === 0) {
        const corked = flags.more === true || this.#isCorked
        if (this.#held.length > 0 || corked) {
          if (connection.room >= this.#held.length + data.length) {
            if (corked) this.#held.hold(data)
            else connection.write(this.#held.take(data), true)
            return data.length
          }
          this.#held.flush()
        }
      }
      if (flags.whole === true) return connection.write(data, true)
      try {
        // Written inside the check, so that of two that wait for room neither finds it gone and answers nothing.
        const part = await this.waitFor(call, () => {
          if (connection.error !== 0 || connection.writeShut) return 0
          return connection.write(data.subarray(sent)) || undefined
        }, { dontWait: flags.dontWait, timeoutMs })
        sent += part
      } catch (error) {
        if (sent > 0) return sent
        throw error
      }
    } while (sent < data.length && (blocking || connection.error !== 0 || connection.writeShut))
    return sent
  }

  /** `read` of no bytes answers at once, whatever the socket: only `recv` waits for something then. */
  override async read (call: Call, max: number): Promise<Uint8Array> {
    this.errorIfReleased()
    return max === 0 ? new Uint8Array(0) : await super.read(call, max)
  }

  /** `write` is told of a broken pipe by SIGPIPE, as `send` is: `send` raises it where the flags are known. */
  override async write (call: Call, data: Uint8Array): Promise<number> {
    try {
      return await this.send(call, data, {})
    } catch (error) {
      if ((error as { errno?: number }).errno === E.PIPE) call.kernel.sendSignal(call.process, SIGPIPE, call.thread)
      throw error
    }
  }

  /** `TCP_CORK` taken out: what it held goes now. */
  uncork (): void { this.#held.flush() }

  override async writableRoom (call: Call): Promise<number> {
    this.errorIfReleased()
    const connection = await this.#established(call, undefined)
    // An error or a shut side is the send's to report.
    return await this.waitFor(call, () => connection.error !== 0 || connection.writeShut ? Number.MAX_SAFE_INTEGER : connection.room || undefined, { timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT) })
  }

  override shutdown (read: boolean, write: boolean): void {
    this.errorIfReleased()
    if (this.#state === 'listening') {
      if (!read) return
      const reset = this.#queue?.close() ?? []
      if (this.#queue !== undefined) this.#outside?.unlisten(this.#queue, reset)
      this.#withdraw?.()
      this.#state = 'bound'
      this.newInput()
      return
    }
    const connection = this.#connection ?? fail('NOTCONN')
    // Reset, or ended by both sides: Linux has no connection any more, and says so to whoever watches the edges all the same.
    if (connection.over) { this.#stirred(); fail('NOTCONN') }
    if (write) { this.#held.flush(); connection.shutWrite() }
    if (read) connection.shutRead()
    this.#stirred()
  }

  /** Whoever watches an edge is told anew of all there is, as Linux does at every shutdown. */
  #stirred (): void {
    this.outputEdge++
    this.newInput()
  }

  readiness (): Readiness {
    this.#settle()
    const edges = { inputEdge: this.inputEdge, outputEdge: this.outputEdge }
    const connection = this.#connection
    if (connection !== undefined) {
      const error = connection.error
      const readable = connection.available >= this.#least || connection.ended || error !== 0
      return {
        ...edges, error, readable, available: connection.available,
        writable: connection.room > 0 || connection.writeShut || error !== 0,
        hangup: error !== 0 || (connection.ended && connection.writeShut), readClosed: connection.ended
      }
    }
    if (this.#state === 'listening') {
      const ready = (this.#queue?.length ?? 0) > 0 || (this.#queue?.failure ?? 0) !== 0
      return { ...edges, readable: ready, writable: false, hangup: false, error: 0, available: this.#queue?.length ?? 0 }
    }
    if (this.#state === 'connecting') return { ...edges, readable: false, writable: false, hangup: false, error: 0, available: 0 }
    return { ...edges, readable: this.#failed, writable: true, hangup: this.#failed || this.#spent, error: this.pending, available: 0 }
  }

  release (): void {
    if (this.released) return
    // What a thread has read is not left unread, which would reset the peer.
    this.#settle(true)
    this.released = true
    this.#place.close()
    this.#dialing?.abort()
    this.#withdraw?.()
    this.#dropListener()
    this.#releaseHold?.()
    this.#stopBudget?.()
    const linger = this.options.times.get(Option.LINGER)
    const connection = this.#connection
    this.#held.flush()
    if (connection !== undefined) this.net.linger(connection.close(linger === 0n))
    this.notify()
  }
}
