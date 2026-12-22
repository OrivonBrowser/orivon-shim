// A TCP socket: unbound, bound, listening, connecting or connected. orivon.net binds and listens in one call, so a bind
// opens the listener at once: a bind to port 0 answers the real port, and a port in use is refused at bind as Linux
// refuses it. A site without the listen grant gets a port only the family can see, and a connect to a port the family
// itself listens on is joined inside the kernel and asks orivon.net for nothing.

import type { TcpServer, TcpSocket as NetSocket } from '../../../../contracts/handles.js'
import { addressGot, isLoopback, parseAddress } from '../../../wasi-p2/addresses.js'
import { openAtScope } from '../../../bind-scope.js'
import { portReleased, releasingPort } from '../../../port-releases.js'
import type { Call, Readiness } from '../types.js'
import { AcceptQueue } from './accept-queue.js'
import { type Endpoint, anyAddress, bytesOfAddress, familyOf, isHere, loopbackAddress } from './address.js'
import { Connection } from './connection.js'
import { E, fail, failWith, socketErrno } from './errnos.js'
import type { FamilyNet, Target } from './family.js'
import { loopbackPair } from './loopback.js'
import { Option, SocketOptions } from './options.js'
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

interface Listener extends Target {
  readonly queue: AcceptQueue
}

export class TcpSocket extends Socket {
  readonly filetype = SOCKET_STREAM
  #state: State = 'idle'
  #local: Endpoint | undefined
  #remote: Endpoint | undefined
  #server: TcpServer | undefined
  /** Why there is no outside listener under a bound socket: 0 where there is one, or none was asked yet. */
  #refused = 0
  /** Set while a bound socket has not asked for its outside listener: a bind to a named port asks at listen. */
  #asked = false
  #releaseHold: (() => void) | undefined
  #withdraw: (() => void) | undefined
  #queue: AcceptQueue | undefined
  #connection: Connection | undefined
  /** A bind or a listen on its way, which whatever else would change the socket waits for. */
  #binding: Promise<void> | undefined
  #stopBudget: (() => void) | undefined
  #dialing: AbortController | undefined
  #failed = false

  constructor (net: FamilyNet, family: 4 | 6 | 'unix', options?: SocketOptions) {
    super(net, family, options)
  }

  /** A connection accepted or made: the socket is connected from the start. */
  static connected (net: FamilyNet, family: 4 | 6, options: SocketOptions, handle: NetSocket, local: Endpoint, remote: Endpoint): TcpSocket {
    const socket = new TcpSocket(net, family, options)
    socket.#local = local
    socket.#remote = remote
    socket.#attach(handle)
    return socket
  }

  #ip (): 4 | 6 {
    return this.family === 'unix' ? fail('INVAL') : this.family
  }

  #attach (handle: NetSocket): void {
    this.#state = 'connected'
    this.#connection = new Connection(handle, {
      receive: () => this.options.buffer(Option.RECV_BUF_SIZE),
      send: () => this.options.buffer(Option.SEND_BUF_SIZE),
      budget: this.net.budget,
      onInput: () => { this.newInput() },
      onRoom: () => { this.newRoom() }
    })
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
    return this.#state === 'connected' && this.#remote !== undefined ? this.#remote : fail('NOTCONN')
  }

  status (): number {
    if (this.#failed) return STATUS.FAILED
    if (this.#state === 'idle' || this.#state === 'connecting') return STATUS.OPENING
    return STATUS.OPENED
  }

  async bind (_call: Call, at: Endpoint): Promise<void> {
    this.errorIfReleased()
    const family = this.#ip()
    if (this.#state !== 'idle' || this.#binding !== undefined) fail('INVAL')
    if (familyOf(at.address) !== family) fail('INVAL')
    if (!isLoopback(at.address) && at.address.val.some((part) => part !== 0)) fail('ADDRNOTAVAIL')
    await this.#exclusive(async () => { await this.#openPort(at) })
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
    let release = port === 0 ? undefined : this.net.hold({ protocol: 'tcp', local: at, owner: this, reusePort })
    if (port === 0) {
      ({ port, address } = await this.#listenOutside(at, reusePort))
      if (port === 0) port = this.net.virtualPort('tcp')
      release = this.net.hold({ protocol: 'tcp', local: { address, port }, owner: this, reusePort })
    }
    this.#releaseHold = release
    this.#local = { address, port }
    this.#state = 'bound'
  }

  /** The listener others reach, or why there is none; answers where it is, port 0 where there is none. */
  async #listenOutside (at: Endpoint, reusePort: boolean): Promise<Endpoint> {
    this.#asked = true
    const net = this.net.net
    if (net === undefined) {
      this.#refused = E.NETUNREACH as number
      return at
    }
    let server: TcpServer
    try {
      await portReleased('tcp', at.port)
      server = await openAtScope((scope) => net.listen({ port: at.port, scope }), isLoopback(at.address) ? 'local' : 'network')
    } catch (error) {
      const errno = socketErrno(error)
      // A port the family shares through SO_REUSEPORT is held by the first socket's listener already.
      if (errno === E.ADDRINUSE && reusePort && this.net.find('tcp', { address: loopbackAddress(familyOf(at.address)), port: at.port }) !== undefined) return at
      if (errno !== E.ACCES) throw error
      this.#refused = errno
      return at
    }
    if (this.released) {
      releasingPort('tcp', server.localPort, server.close().catch(() => {}))
      fail('BADF')
    }
    this.#server = server
    return { address: addressGot(at.address, server.localAddress), port: server.localPort }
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
    if (!this.#asked) this.#local = await this.#listenOutside(this.#local as Endpoint, this.options.flag(Option.REUSE_PORT))
    const local = this.#local as Endpoint
    // A listener only the family reaches stands for a loopback one; a server meant for others must be told no.
    if (this.#server === undefined && this.#refused !== 0 && !isLoopback(local.address)) fail(this.#refused === E.ACCES ? 'ACCES' : 'NETUNREACH')
    const queue = new AcceptQueue(() => { this.newInput() })
    queue.backlog = backlog
    this.#queue = queue
    const listener: Listener = {
      protocol: 'tcp', local, owner: this, reusePort: this.options.flag(Option.REUSE_PORT), onlyV6: this.options.flag(Option.ONLY_V6), queue
    }
    this.#withdraw = this.net.offer(listener)
    this.#state = 'listening'
    if (this.#server !== undefined) void queue.pump(this.#server)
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
    const remote: Endpoint = { address: parseAddress(handle.remoteAddress) ?? anyAddress(family), port: handle.remotePort }
    const at: Endpoint = { address: parseAddress(handle.localAddress) ?? local.address, port: handle.localPort }
    const file = TcpSocket.connected(this.net, family, this.options.copy(), handle, at, remote)
    return { file, peer: remote }
  }

  /** A socket that connects is no listener: the outside port a bind to port 0 opened is given back. */
  #dropListener (): void {
    const server = this.#server
    if (server === undefined) return
    this.#server = undefined
    this.#asked = false
    releasingPort('tcp', server.localPort, server.close().catch(() => {}))
  }

  async connect (call: Call, to: Endpoint): Promise<void> {
    this.errorIfReleased()
    while (this.#binding !== undefined) await this.#binding.catch(() => {})
    this.errorIfReleased()
    const family = this.#ip()
    if (this.#state === 'connected') fail('ISCONN')
    if (this.#state === 'connecting') fail('ALREADY')
    if (this.#state === 'listening') fail('ISCONN')
    if (familyOf(to.address) !== family) fail('AFNOSUPPORT')
    if (to.port === 0) fail('CONNREFUSED')
    // No stream reaches a broadcast or multicast address, which Linux says at once.
    const first = bytesOfAddress(to.address)[0] as number
    if (family === 4 ? first >= 224 : first === 0xff) fail('NETUNREACH')
    this.#failed = false
    this.pending = 0
    const before = this.#state
    this.#dropListener()
    this.#state = 'connecting'
    const dialing = new AbortController()
    this.#dialing = dialing
    this.#dial(to, dialing.signal).then((joined) => {
      if (this.released || dialing.signal.aborted) { joined.handle.close().catch(() => {}); return }
      this.#local = joined.local
      this.#remote = joined.remote
      this.#attach(joined.handle)
    }, (error: unknown) => {
      if (this.released) return
      this.#state = before
      this.#failed = true
      this.pending = dialing.signal.aborted ? E.TIMEDOUT : socketErrno(error)
      this.notify()
    }).finally(() => { if (this.#dialing === dialing) this.#dialing = undefined })
    if ((this.flags & NONBLOCK) !== 0) fail('INPROGRESS')
    const timeout = this.options.milliseconds(Option.CONNECT_TIMEOUT) ?? this.options.milliseconds(Option.SEND_TIMEOUT)
    try {
      await this.waitFor(call, () => this.#state === 'connecting' ? undefined : true, { timeoutMs: timeout }, 'TIMEDOUT')
    } catch (error) {
      if (socketErrno(error) === E.TIMEDOUT) dialing.abort()
      throw error
    }
    const failure = this.takeError()
    if (failure !== 0) failWith(failure)
  }

  async #dial (to: Endpoint, signal: AbortSignal): Promise<{ handle: NetSocket, local: Endpoint, remote: Endpoint }> {
    const family = familyOf(to.address)
    const own = this.net.find<Listener>('tcp', to)
    if (own !== undefined) {
      const local: Endpoint = { address: loopbackAddress(family), port: this.#local?.port ?? this.net.virtualPort('tcp') }
      const remote: Endpoint = { address: isHere(to.address) ? loopbackAddress(family) : to.address, port: to.port }
      const [client, server] = loopbackPair(local, remote)
      await own.queue.offer(server, signal)
      return { handle: client, local, remote }
    }
    const address = isHere(to.address) ? loopbackAddress(family) : to.address
    const handle = await this.net.need().connect({ host: this.net.names.hostFor(address), port: to.port, signal })
    const local: Endpoint = { address: parseAddress(handle.localAddress) ?? anyAddress(family), port: this.#local?.port ?? handle.localPort }
    const remote: Endpoint = { address: parseAddress(handle.remoteAddress) ?? to.address, port: handle.remotePort }
    return { handle, local, remote }
  }

  async recv (call: Call, max: number, flags: ReceiveFlags): Promise<Received> {
    this.errorIfReleased()
    const connection = await this.#established(call, flags.dontWait)
    if (max === 0) return { data: new Uint8Array(0) }
    const whole = flags.waitAll === true && flags.dontWait !== true && flags.peek !== true && (this.flags & NONBLOCK) === 0
    const wanted = whole ? max : Math.min(max, Math.max(1, Number(this.options.sizes.get(Option.RECV_LOWAT))))
    const timeoutMs = this.options.milliseconds(Option.RECV_TIMEOUT)
    const parts: Uint8Array[] = []
    let got = 0
    do {
      // Taken inside the check, so that of two that wait for one arrival the second goes on waiting.
      const takeArrived = (): Uint8Array | undefined => {
        const enough = connection.available >= Math.min(wanted - got, this.options.buffer(Option.RECV_BUF_SIZE))
        return enough || connection.ended || connection.error !== 0 ? connection.take(max - got, flags.peek === true) : undefined
      }
      let part: Uint8Array
      try {
        part = await this.waitFor(call, takeArrived, { dontWait: flags.dontWait, timeoutMs })
      } catch (error) {
        // What has arrived is better than the errno of the wait that ended.
        if (connection.available === 0 && got === 0) throw error
        part = connection.take(max - got, flags.peek === true)
      }
      if (part.length === 0) break
      parts.push(part)
      got += part.length
    } while (whole && got < max && !connection.ended && connection.error === 0)
    if (got === 0 && connection.error !== 0 && !connection.readShut) {
      const errno = connection.error
      connection.error = 0
      failWith(errno)
    }
    return { data: joined(parts, got) }
  }

  async #established (call: Call, dontWait: boolean | undefined): Promise<Connection> {
    if (this.#state === 'connecting') await this.waitFor(call, () => this.#state === 'connecting' ? undefined : true, { dontWait })
    if (this.#connection !== undefined) return this.#connection
    const failure = this.takeError()
    if (failure !== 0) failWith(failure)
    return fail('NOTCONN')
  }

  async send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number> {
    this.errorIfReleased()
    const connection = await this.#established(call, flags.dontWait)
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
      this.#queue?.close()
      this.#withdraw?.()
      this.#state = 'bound'
      this.newInput()
      return
    }
    const connection = this.#connection ?? fail('NOTCONN')
    if (write) connection.shutWrite()
    if (read) connection.shutRead()
    this.newRoom()
  }

  readiness (): Readiness {
    const edges = { inputEdge: this.inputEdge, outputEdge: this.outputEdge }
    const connection = this.#connection
    if (connection !== undefined) {
      const error = connection.error
      const readable = connection.available > 0 || connection.ended || error !== 0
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
    return { ...edges, readable: this.#failed, writable: true, hangup: this.#failed, error: this.pending, available: 0 }
  }

  release (): void {
    if (this.released) return
    this.released = true
    this.#dialing?.abort()
    this.#withdraw?.()
    this.#queue?.close()
    this.#dropListener()
    this.#releaseHold?.()
    this.#stopBudget?.()
    const linger = this.options.times.get(Option.LINGER)
    const connection = this.#connection
    if (connection !== undefined) this.net.linger(connection.close(linger === 0n))
    this.notify()
  }
}
