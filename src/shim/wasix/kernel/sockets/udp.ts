// A UDP socket. Outside datagrams go through orivon.net.udpBind, which binds IPv4; a datagram for a socket of the
// family goes straight to it. A site without the grant still gets a socket the family's own programs can reach, and a
// send it may not make is reported, as ACCES, by the next call that can report it.

import type { Datagram, UdpSocket as NetUdp } from '../../../../contracts/handles.js'
import { addressGot, isLoopback, isUnspecified, parseAddress } from '../../../wasi-p2/addresses.js'
import { openAtScope } from '../../../bind-scope.js'
import { portReleased, releasingPort } from '../../../port-releases.js'
import type { Call, Readiness } from '../types.js'
import { type Endpoint, anyAddress, familyOf, isHere, loopbackAddress, sameAddress } from './address.js'
import { E, fail, failWith, socketErrno } from './errnos.js'
import type { FamilyNet, Target } from './family.js'
import { Option, SocketOptions } from './options.js'
import { type ReceiveFlags, type Received, type SendFlags, SOCKET_DGRAM, STATUS, Socket } from './socket.js'

/** The most one datagram carries over IPv4. */
const MOST_DATAGRAM = 65_507
/** Datagrams queued for receive; past this, or past the receive buffer in bytes, new ones are dropped. */
const MOST_QUEUED = 1024
/** Sends handed to orivon.net and not yet taken. */
const SEND_WINDOW = 16
/** Destinations the broker refused that are remembered, so a later send says so. */
const MOST_REFUSED = 64
/** How long the last datagram sent is given to leave before the handle is closed (../../../wasi-p2/release.ts). */
const FENCE_MS = 250

interface Queued { readonly data: Uint8Array, readonly from: Endpoint }

interface Reachable extends Target {
  /** The socket's outside writer, which another that shares its port sends through. */
  readonly writer: () => WritableStreamDefaultWriter<Datagram> | undefined
  readonly deliver: (data: Uint8Array, from: Endpoint) => void
}

export class UdpSocket extends Socket {
  readonly filetype = SOCKET_DGRAM
  #local: Endpoint | undefined
  #peer: Endpoint | undefined
  #handle: NetUdp | undefined
  #writer: WritableStreamDefaultWriter<Datagram> | undefined
  /** Why there is no outside socket under a bound one. */
  #refused = 0
  #queue: Queued[] = []
  #queuedBytes = 0
  #inFlight = 0
  #refusals = new Set<string>()
  #releaseHold: (() => void) | undefined
  #withdraw: (() => void) | undefined
  #binding: Promise<void> | undefined
  /** The last datagram handed to orivon.net. */
  #sending: Promise<void> | undefined
  #readShut = false

  constructor (net: FamilyNet, family: 4 | 6 | 'unix', options?: SocketOptions) {
    super(net, family, options)
  }

  #ip (): 4 | 6 {
    return this.family === 'unix' ? fail('INVAL') : this.family
  }

  override localEndpoint (): Endpoint {
    return this.#local ?? super.localEndpoint()
  }

  override peerEndpoint (): Endpoint {
    return this.#peer ?? fail('NOTCONN')
  }

  status (): number {
    if (this.released) return STATUS.CLOSED
    // As Wasmer: a socket with no port yet, neither bound nor connected, is still opening.
    return this.#local === undefined ? STATUS.OPENING : STATUS.OPENED
  }

  async bind (_call: Call, at: Endpoint): Promise<void> {
    this.errorIfReleased()
    const family = this.#ip()
    if (this.#local !== undefined || this.#binding !== undefined) fail('INVAL')
    if (familyOf(at.address) !== family) fail('INVAL')
    if (!isLoopback(at.address) && !isUnspecified(at.address)) fail('ADDRNOTAVAIL')
    await this.#open(at, false)
  }

  /** Binds where the program has not, so a send or a connect has a port of its own. */
  async #autobind (): Promise<void> {
    await this.#binding
    if (this.#local === undefined) await this.#open({ address: anyAddress(this.#ip()), port: 0 }, true)
  }

  async #open (at: Endpoint, automatic: boolean): Promise<void> {
    this.#binding = this.#bindPort(at, automatic)
    try {
      await this.#binding
    } finally {
      this.#binding = undefined
    }
  }

  async #bindPort (at: Endpoint, automatic: boolean): Promise<void> {
    const reusePort = this.options.flag(Option.REUSE_PORT) || this.options.flag(Option.REUSE_ADDR)
    let port = at.port
    let release: (() => void) | undefined
    if (port !== 0) release = this.net.hold({ protocol: 'udp', local: at, owner: this, reusePort })
    let handle: NetUdp | undefined
    let address = at.address
    const net = this.net.net
    // orivon.net binds IPv4 only, so an IPv6 socket is one the family's own programs reach.
    let refused = net === undefined || at.address.tag === 'ipv6' ? E.NETUNREACH : 0
    if (net !== undefined && at.address.tag === 'ipv4') {
      try {
        await portReleased('udp', port)
        handle = await openAtScope((scope) => net.udpBind({ port, scope }), isLoopback(at.address) ? 'local' : 'network')
        port = handle.localPort
        address = addressGot(at.address, handle.localAddress)
      } catch (error) {
        const errno = socketErrno(error)
        // A port the family shares is held by the first socket's outside socket, which this one sends through.
        const sharing = errno === E.ADDRINUSE && reusePort ? this.net.find<Reachable>('udp', { address: loopbackAddress(familyOf(at.address)), port }) : undefined
        if (sharing !== undefined) {
          this.#writer = sharing.writer()
          refused = 0
        } else
        // A port the program asked for and may not have is its error; one it did not ask for stays in the family.
        if (errno !== E.ACCES || (!automatic && !isLoopback(at.address))) { release?.(); throw error } else refused = errno
      }
    }
    if (this.released) {
      if (handle !== undefined) releasingPort('udp', handle.localPort, handle.close().catch(() => {}))
      release?.()
      fail('BADF')
    }
    if (port === 0) port = this.net.virtualPort('udp')
    release ??= this.net.hold({ protocol: 'udp', local: { address, port }, owner: this, reusePort })
    this.#releaseHold = release
    this.#refused = refused
    this.#local = { address, port }
    this.#handle = handle
    const reachable: Reachable = {
      protocol: 'udp', local: this.#local, owner: this, reusePort, onlyV6: this.options.flag(Option.ONLY_V6),
      deliver: (data, from) => { this.#arrived(data, from) }, writer: () => this.#writer
    }
    this.#withdraw = this.net.offer(reachable)
    if (handle !== undefined) this.#attach(handle)
  }

  #attach (handle: NetUdp): void {
    this.#writer = handle.writable.getWriter()
    void (async () => {
      const reader = handle.readable.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          const address = parseAddress(value.address)
          if (address !== undefined) this.#arrived(value.data, { address, port: value.port })
        }
      } catch (error) {
        if (!this.released) this.#fault(socketErrno(error))
      }
    })()
    void (async () => {
      const reader = handle.refusals.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (this.#refusals.size < MOST_REFUSED) this.#refusals.add(`${value.address}:${value.port}`)
          this.#fault(E.ACCES)
        }
      } catch {}
    })()
  }

  #fault (errno: number): void {
    this.pending = errno
    this.notify()
  }

  #arrived (data: Uint8Array, from: Endpoint): void {
    if (this.#peer !== undefined && !(sameAddress(from.address, this.#peer.address) && from.port === this.#peer.port)) return
    if (this.#queue.length >= MOST_QUEUED || this.#queuedBytes + data.length > this.options.buffer(Option.RECV_BUF_SIZE)) return
    if (data.length > this.net.budget.room) return
    this.net.budget.take(data.length)
    this.#queue.push({ data: data.slice(), from })
    this.#queuedBytes += data.length
    this.newInput()
  }

  async connect (_call: Call, to: Endpoint): Promise<void> {
    this.errorIfReleased()
    if (familyOf(to.address) !== this.#ip()) fail('AFNOSUPPORT')
    await this.#autobind()
    this.#peer = isUnspecified(to.address) ? { address: loopbackAddress(familyOf(to.address)), port: to.port } : to
    // Datagrams from anyone else are no longer this socket's.
    const peer = this.#peer
    this.#queue = this.#queue.filter(({ from }) => sameAddress(from.address, peer.address) && from.port === peer.port)
    const kept = this.#queue.reduce((sum, { data }) => sum + data.length, 0)
    this.net.budget.give(this.#queuedBytes - kept)
    this.#queuedBytes = kept
    this.newRoom()
  }

  async recv (call: Call, max: number, flags: ReceiveFlags): Promise<Received> {
    this.errorIfReleased()
    if (this.#binding !== undefined) await this.#binding
    // Taken inside the check, so that of two that wait for one datagram the second goes on waiting.
    return await this.waitFor(call, () => this.#receive(max, flags.peek === true), { dontWait: flags.dontWait, timeoutMs: this.options.milliseconds(Option.RECV_TIMEOUT) })
  }

  #receive (max: number, peek: boolean): Received | undefined {
    const next = this.#queue[0]
    if (next === undefined) {
      if (this.pending !== 0) return failWith(this.takeError())
      return this.#readShut ? { data: new Uint8Array(0), from: this.#peer } : undefined
    }
    if (!peek) {
      this.#queue.shift()
      this.#queuedBytes -= next.data.length
      this.net.budget.give(next.data.length)
    }
    return { data: next.data.subarray(0, max), from: next.from, truncated: next.data.length > max, length: next.data.length }
  }

  async send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number> {
    this.errorIfReleased()
    const to = flags.to ?? this.#peer
    if (to === undefined) return fail('DESTADDRREQ')
    if (familyOf(to.address) !== this.#ip()) fail('AFNOSUPPORT')
    if (to.port === 0) fail('INVAL')
    if (data.length > MOST_DATAGRAM) fail('MSGSIZE')
    if (this.pending !== 0 && this.#peer !== undefined) return failWith(this.takeError())
    await this.#autobind()
    const local = this.#local as Endpoint
    const own = this.net.find<Reachable>('udp', to)
    if (own !== undefined) {
      const from = isUnspecified(local.address) ? loopbackAddress(familyOf(to.address)) : local.address
      own.deliver(data, { address: from, port: local.port })
      return data.length
    }
    if (this.#writer === undefined) return failWith(this.#refused !== 0 ? this.#refused : E.NETUNREACH)
    const host = this.net.names.hostFor(isHere(to.address) ? loopbackAddress(familyOf(to.address)) : to.address)
    if (this.#refusals.has(`${host}:${to.port}`)) fail('ACCES')
    if (this.#inFlight >= SEND_WINDOW) {
      await this.waitFor(call, () => this.#inFlight < SEND_WINDOW ? true : undefined, { dontWait: flags.dontWait, timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT) })
    }
    this.#inFlight++
    this.#sending = this.#writer.write({ data: data.slice(), address: host, port: to.port, family: to.address.tag === 'ipv4' ? 'IPv4' : 'IPv6' })
      .catch((error: unknown) => { this.#fault(socketErrno(error)) })
      .finally(() => {
        this.#inFlight--
        this.newRoom()
      })
    return data.length
  }

  override shutdown (read: boolean, _write: boolean): void {
    if (this.#peer === undefined) fail('NOTCONN')
    if (!read) return
    this.#readShut = true
    this.newInput()
  }

  readiness (): Readiness {
    const first = this.#queue[0]
    return {
      inputEdge: this.inputEdge,
      outputEdge: this.outputEdge,
      readable: first !== undefined || this.pending !== 0 || this.#readShut,
      writable: this.#inFlight < SEND_WINDOW,
      hangup: false,
      error: this.pending,
      available: first?.data.length ?? 0
    }
  }

  async #closeBehindSends (handle: NetUdp): Promise<void> {
    if (this.#sending !== undefined) {
      await this.#sending
      await new Promise<void>((resolve) => setTimeout(resolve, FENCE_MS))
    }
    await handle.close().catch(() => {})
  }

  release (): void {
    if (this.released) return
    this.released = true
    this.#withdraw?.()
    this.#releaseHold?.()
    this.#queue = []
    this.net.budget.give(this.#queuedBytes)
    this.#queuedBytes = 0
    const handle = this.#handle
    if (handle !== undefined) {
      const closed = this.#closeBehindSends(handle)
      releasingPort('udp', handle.localPort, closed)
      if (this.#sending !== undefined) this.net.linger(closed)
    }
    this.notify()
  }

}
