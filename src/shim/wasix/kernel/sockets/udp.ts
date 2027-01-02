// A UDP socket. Outside datagrams go through orivon.net.udpBind, which binds IPv4; a datagram for a socket of the
// family goes straight to it. An IPv6 socket bound to every address speaks IPv4 too, as on Linux, unless IPV6_V6ONLY
// says otherwise: it reaches the outside over IPv4, whose addresses it names `::ffff:a.b.c.d`. A site without the grant still gets a socket the family's own programs can reach.
// The browser refuses a datagram after the send has answered: ACCES where the site may not send there, NETUNREACH where no
// route goes. The next send to that destination says it, and so does any next call on a socket that talks to that one
// alone, connected to it or never bound. A server is told by no other call, as on Linux: one client gone is not its error.

import type { Datagram, UdpSocket as NetUdp } from '../../../../contracts/handles.js'
import { LIMITS } from '../../../../contracts/limits.js'
import { addressGot, formatAddress, type IpAddress, isLoopback, isUnspecified, type SocketNet } from '../../../wasi-p2/addresses.js'
import { openAtScope } from '../../../bind-scope.js'
import { DatagramNames } from '../../../wasi-p2/by-name.js'
import { appliesTtl, bindOn, bindPlace, ipFamily, type IpFamily, noIPv6, type Outgoing, sharedPort, speaksIPv6, takesFamily } from '../browser-members.js'
import { createWarnOnce } from '../../../warn-once.js'
import { portReleased } from '../../../port-releases.js'
import type { Call, Readiness } from '../types.js'
import { type Endpoint, anyAddress, familyOf, isAny, isHere, isStandIn, loopbackAddress, mapped, sameAddress, seenBy, unmapped } from './address.js'
import { E, fail, failWith, socketErrno } from './errnos.js'
import type { FamilyNet, Target } from './family.js'
import { DEFAULT_TTL, Option, SocketOptions, MULTICAST_CARD } from './options.js'
import { cards } from './netif.js'
import { isElsewhere, isOffline, isOwn, localAddresses, tellsNoCard } from './local-addresses.js'
import { joinParts } from './held-output.js'
import { type Change, broadcastsTo, changeGroups, joinedBeforeBind, sourceOf } from './udp-groups.js'
import { Groups, isMulticast } from './groups.js'
import { type ToMany, type UdpMember, UdpOutside } from './outside.js'
import { type PacketInfo, type ReceiveFlags, type Received, type SendFlags, SOCKET_DGRAM, STATUS, Socket } from './socket.js'

const warn = createWarnOnce('orivon WASIX host')

/** The most one datagram carries over IPv4. */
const MOST_DATAGRAM = 65_507
/**
 * What a queued datagram counts for beside its bytes, against the receive buffer and the family's budget, so that empty
 * ones are bounded too. As on Linux the limit is one of bytes and not of datagrams: a new one is dropped, silently,
 * once the socket already holds its receive buffer (SO_RCVBUF, options.ts).
 */
const EACH = 128
const cost = (data: Uint8Array): number => data.length + EACH
/** Sends handed to orivon.net and not yet taken: as many as it takes, so that a burst sent in one call is not cut short. */
const SEND_WINDOW = LIMITS.outboundDatagramWindow
/** Linux's UDP_MAX_SEGMENTS: the most datagrams one batch is cut into. */
const MOST_SEGMENTS = 64
/** While the computer has no network, how long a send waits for the refusal it most likely gets. */
const OFFLINE_WAIT_MS = 200

/** A destination as the browser is told it, and names it in a refusal. */
const hostOf = (address: IpAddress): string => formatAddress(isHere(address) ? loopbackAddress(familyOf(address)) : address)

interface Queued { readonly data: Uint8Array, readonly from: Endpoint, readonly packet: PacketInfo }

export interface Reachable extends Target {
  readonly deliver: (data: Uint8Array, from: Endpoint, packet: PacketInfo) => void
  readonly groups: Groups
  /** `IP_MULTICAST_ALL`: hears a group any socket of the computer joined. */
  readonly multicastAll: () => boolean
}

/**
 * The C library's `getaddrinfo` sorts the addresses of a name (RFC 6724) by connecting a fresh datagram socket to each,
 * at port 65535, and reading where it would send from. `::1` is answered as from `::`, which puts 127.0.0.1 before it, so
 * that a server told to listen on `localhost` listens where a browser connects. The connect itself succeeds, as the same
 * library's `AI_ADDRCONFIG` needs.
 */
const asksOrder = ({ address, port }: Endpoint): boolean => port === 65_535 && sameAddress(address, loopbackAddress(6))

export class UdpSocket extends Socket {
  readonly filetype = SOCKET_DGRAM
  #local: Endpoint | undefined
  /** The address the program bound it to, and whether it named the port too: both outlive a disconnect. */
  #boundTo: IpAddress | undefined
  #portNamed = false
  /** The program bound it to a loopback address: Linux sends nothing from there to another computer. */
  #fromLoopback = false
  #peer: Endpoint | undefined
  /** The outside socket behind this one, which others of the family on the port may share. */
  #outside: UdpOutside | undefined
  /** Whether the outside socket speaks IPv6, and whether it applies a datagram's TTL. */
  #sixOutside = false
  #takesTtl = false
  readonly groups = new Groups()
  readonly #member: UdpMember = {
    loopbackOnly: () => this.options.onLoopbackDevice || (this.#local !== undefined && isLoopback(unmapped(this.#local.address))),
    connectedTo: () => this.#peer === undefined ? undefined : { address: unmapped(this.#peer.address), port: this.#peer.port },
    joined: () => this.groups.size > 0,
    heard: (data, address, port) => { if (this.groups.size === 0 || this.groups.hears(address)) this.#arrived(data, { address, port }, { at: Date.now() }) },
    fault: (errno, to) => { if (!this.released && (to === undefined || this.#talksOnlyTo(to))) this.#fault(errno) },
    moved: (to) => {
      this.#outside = to
      this.#sixOutside = speaksIPv6(to.handle)
      this.#takesTtl = appliesTtl(to.handle)
    }
  }

  /** Why there is no outside socket under a bound one. */
  #refused = 0
  #queue: Queued[] = []
  #queuedBytes = 0
  #inFlight = 0
  #releaseHold: (() => void) | undefined
  #withdraw: (() => void) | undefined
  #binding: Promise<void> | undefined
  /** The address its datagrams leave from, known once it is connected. */
  #source: IpAddress | undefined
  #readShut = false
  /** The one destination every datagram went to; null once there were two, or where the program bound the socket itself. */
  #onlyTo: string | null | undefined
  /** What UDP_CORK or MSG_MORE holds back, to go as one datagram. */
  #held: { parts: Uint8Array[], length: number, to: Endpoint | undefined } | undefined
  corked = false

  constructor (net: FamilyNet, family: 4 | 6 | 'unix', options?: SocketOptions) {
    super(net, family, options)
  }

  #ip (): 4 | 6 {
    return this.family === 'unix' ? fail('INVAL') : this.family
  }

  /** Whether a socket bound at `address` speaks IPv4. */
  #speaksIPv4 (address: IpAddress): boolean {
    return unmapped(address).tag === 'ipv4' || (isUnspecified(address) && !this.options.flag(Option.ONLY_V6))
  }

  override localEndpoint (): Endpoint {
    const local = this.#local ?? (this.#boundTo === undefined ? super.localEndpoint() : { address: this.#boundTo, port: 0 })
    return this.#source !== undefined && isAny(local.address) ? { address: this.#source, port: local.port } : local
  }

  override peerEndpoint (): Endpoint {
    return this.#peer ?? fail('NOTCONN')
  }

  override isBound (): boolean { return this.#local !== undefined }

  async isOwn (address: IpAddress): Promise<boolean> { return await isOwn(this.net, address) }

  /** The IPv4 address of the card of this index, the loopback's for card 1; undefined where there is none. */
  async cardAddress (index: number): Promise<Uint8Array | undefined> {
    const card = (await cards(this.net)).find((c) => c.index === index)
    const found = card?.addresses.find((a) => a.address.tag === 'ipv4')?.address
    return found === undefined ? undefined : Uint8Array.from(found.val)
  }

  /** `IP_ADD_MEMBERSHIP` and its kind. */
  async membership (change: Change): Promise<void> {
    this.errorIfReleased()
    await this.#binding
    await changeGroups(this.net, this.groups, change, { local: this.#local?.address, outside: this.#outside })
  }

  override pathMtu (): number | undefined {
    return this.#peer === undefined ? undefined : isLoopback(unmapped(this.#peer.address)) ? 65_535 : 1500
  }

  /** `UDP_CORK`: what is sent while it is set goes as one datagram when it is taken off. */
  async cork (call: Call, on: boolean): Promise<void> {
    this.corked = on
    if (on) return
    const held = this.#held
    this.#held = undefined
    if (held !== undefined) await this.send(call, joinParts(held.parts), { to: held.to })
  }

  /** `connect` to no family: any sender is heard again. The port goes unless the program named it; what has come may still be read. */
  disconnect (): void {
    this.#peer = undefined
    this.#source = undefined
    if (this.#local === undefined || this.#portNamed) this.#outside?.loosen()
    else {
      this.#unbind()
      this.#withdraw = this.#releaseHold = this.#outside = this.#local = undefined
    }
    this.notify()
  }

  /** Gives the port back, and keeps the address the program bound. */
  #unbind (): void {
    this.#withdraw?.()
    this.#releaseHold?.()
    const outside = this.#outside
    if (outside !== undefined) {
      for (const membership of this.groups.list()) void outside.leaveGroup(membership)
      const closed = outside.leave(this.#member)
      if (closed !== undefined && outside.sending !== undefined) this.net.linger(closed)
    }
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
    if (familyOf(at.address) !== family) fail('AFNOSUPPORT')
    if (family === 6 && this.options.flag(Option.ONLY_V6) && unmapped(at.address).tag === 'ipv4') fail('INVAL')
    // Linux binds a datagram socket to a group or to a broadcast address too.
    if (!isMulticast(at.address) && !await broadcastsTo(this.net, at.address) && !await isOwn(this.net, at.address)) fail('ADDRNOTAVAIL')
    await this.#open(at, false)
    this.#onlyTo = null
    this.#boundTo = at.address
    this.#portNamed = at.port !== 0
    this.#fromLoopback = isLoopback(unmapped(at.address))
  }

  /** Binds where the program has not, so a send or a connect has a port of its own. */
  async #autobind (): Promise<void> {
    await this.#open({ address: this.#boundTo ?? anyAddress(this.#ip()), port: 0 }, true)
  }

  /** The only bind there is: another thread's is waited for, and looked at before one more is made. */
  async #open (at: Endpoint, automatic: boolean): Promise<void> {
    while (this.#binding !== undefined) await this.#binding.catch(() => {})
    if (this.#local !== undefined) {
      if (!automatic) fail('INVAL')
      return
    }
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
    if (port !== 0) release = this.net.hold({ protocol: 'udp', local: at, owner: this, reusePort, onlyV6: this.options.flag(Option.ONLY_V6) })
    let outside: UdpOutside | undefined
    let address = at.address
    const net = this.net.net
    // A browser without IPv6 binds IPv4 only, so a socket that speaks IPv6 alone is one the family's own programs reach.
    let ip = ipFamily(at.address, this.options.flag(Option.ONLY_V6))
    const six = ip !== 'ipv4' && net !== undefined && await takesFamily(net, 'udp')
    if (!six) ip = 'ipv4'
    const speaks = six || this.#speaksIPv4(at.address)
    let refused = net === undefined || !speaks ? E.NETUNREACH : 0
    if (net !== undefined && speaks) {
      // A group or a broadcast address is heard on every interface.
      const many = isMulticast(at.address) || await broadcastsTo(this.net, at.address)
      try {
        outside = await this.net.outside.once(`udp:${port}`, async () => await this.#openOutside(net, at, ip, many, reusePort))
        port = outside.handle.localPort
        // A group or a broadcast address is asked to be wide.
        if (!many) this.net.tellOfWiderReach(at.address, port, outside.handle.localAddress)
        const real = unmapped(at.address)
        if (real.tag === 'ipv4' && !many && !this.options.onLoopbackDevice) address = seenBy(this.#ip(), addressGot(real, outside.handle.localAddress))
      } catch (error) {
        const absent = noIPv6(error)
        // As a listener: without IPv6 outside, a socket for IPv6 alone is the family's.
        if (absent !== undefined && ip === 'ipv6') refused = E.NETUNREACH
        else {
          if (absent !== undefined) { release?.(); fail(absent) }
          const errno = socketErrno(error)
          // A port the program asked for and may not have is its error; one it did not ask for stays in the family.
          // Port 0 takes one of the granted ports outside; with all in use the socket has none, where Linux would still find one.
          if (errno === E.ADDRINUSE && at.port === 0) refused = E.ACCES as number
          else if (errno !== E.ACCES || (!automatic && !isLoopback(unmapped(at.address)))) {
            release?.()
            if (errno === E.ACCES) this.net.told.mayNot('udp.bind', at.address, at.port)
            failWith(errno)
          } else refused = errno
        }
      }
    }
    if (port === 0) port = this.net.virtualPort('udp')
    release ??= this.net.hold({ protocol: 'udp', local: { address, port }, owner: this, reusePort, onlyV6: this.options.flag(Option.ONLY_V6) })
    outside?.join(this.#member)
    if (this.released) {
      void outside?.leave(this.#member)
      release()
      fail('BADF')
    }
    this.#outside = outside
    this.#releaseHold = release
    this.#refused = refused
    this.#local = { address, port }
    const reachable: Reachable = {
      protocol: 'udp', local: this.#local, owner: this, reusePort, onlyV6: this.options.flag(Option.ONLY_V6),
      deliver: (data, from, packet) => { this.#arrived(data, from, packet) },
      groups: this.groups, multicastAll: () => Number(this.options.kept.get(this.family === 6 ? '41:29' : '0:49') ?? 1) !== 0
    }
    this.#withdraw = this.net.offer(reachable)
    if (outside !== undefined) {
      this.#sixOutside = speaksIPv6(outside.handle)
      this.#takesTtl = appliesTtl(outside.handle)
    }
    await joinedBeforeBind(this.net, this.groups, outside)
  }

  /** The family's outside socket on the port, where sockets share it, or a new one. */
  async #openOutside (net: SocketNet, at: Endpoint, ip: IpFamily, many: boolean, reusePort: boolean): Promise<UdpOutside> {
    const ports = this.net.outside.udp
    const confined = this.options.onLoopbackDevice
    // The loopback's own broadcast address is this computer alone, as any address of 127.0.0.0/8 is.
    const scope = !confined && !isLoopback(unmapped(at.address)) ? 'network' : 'local'
    const where = many || isStandIn(at.address) || (unmapped(at.address).tag === 'ipv6' && ip === 'ipv4') || (confined && !isLoopback(unmapped(at.address))) ? {} : bindPlace(unmapped(at.address))
    const place = `${scope} ${where.address ?? ''}`
    const held = at.port === 0 || !reusePort ? undefined : ports.get(at.port, ip, (each) => each.serves(place))
    if (held !== undefined) return held
    await portReleased('udp', at.port)
    const bind = async (reuse: boolean): Promise<NetUdp> =>
      await openAtScope(async (s) => await bindOn(net, at.port, s, ip, { ...(s === 'local' && scope === 'network' ? {} : where), ...sharedPort(reuse, at.port) }), scope)
    // Few ports may be shared outside, on a site that may look for devices; elsewhere the socket is the only one that has it.
    const open = async (): Promise<NetUdp> => await bind(reusePort).catch(async (error: unknown) => {
      if (!reusePort || at.port === 0 || socketErrno(error) === E.ADDRINUSE) throw error
      return await bind(false)
    })
    const keep = (handle: NetUdp): UdpOutside => {
      const found: UdpOutside = new UdpOutside(handle, sameAddress, () => { ports.delete(handle.localPort, ip, found) }, this.net.outside.echoes, new DatagramNames(this.net.names), place)
      found.standIn = isStandIn(at.address)
      ports.set(handle.localPort, ip, found)
      return found
    }
    // The stand-in has no address of this computer to bind, so it is opened on every one, which the family's own
    // loopback socket on the port keeps from opening. On Linux the two stand side by side: here one wide socket serves both.
    const mine = isStandIn(at.address) && at.port !== 0 ? ports.get(at.port, ip, (each) => each.movable) : undefined
    try {
      return keep(await open())
    } catch (error) {
      if (mine !== undefined) return await this.#widen(net, mine, async () => keep(await open()), keep, at.port, ip, error)
      // The computer opens one of the two alone: they share it, and one kept to the loopback still hears only that.
      const loopbackBeside = scope === 'local' && at.port !== 0 ? ports.get(at.port, ip, (each) => each.standIn) : undefined
      const beside = loopbackBeside ?? (reusePort && at.port !== 0 && socketErrno(error) === E.ADDRINUSE ? ports.get(at.port, ip) : undefined)
      if (beside === undefined) throw error
      return beside
    }
  }

  /** Puts a wide socket where the family's loopback one on the port was, and its sockets on it; the old one again where none opens. */
  async #widen (net: SocketNet, mine: UdpOutside, wide: () => Promise<UdpOutside>, keep: (handle: NetUdp) => UdpOutside, port: number, ip: IpFamily, refused: unknown): Promise<UdpOutside> {
    const members = await mine.handOver()
    const give = (to: UdpOutside): UdpOutside => {
      for (const each of members) { to.join(each); each.moved(to) }
      return to
    }
    try {
      return give(await wide())
    } catch {
      give(keep(await openAtScope(async (s) => await bindOn(net, port, s, ip), 'local')))
      throw refused
    }
  }

  #talksOnlyTo (to: string): boolean {
    const peer = this.#peer
    return to === (peer === undefined ? this.#onlyTo : `${hostOf(unmapped(peer.address))}:${peer.port}`)
  }

  /** Hands over a datagram's destination, or fails as the last one to it did. */
  #destination (outside: UdpOutside, host: string, port: number): string {
    const to = `${host}:${port}`
    const refused = outside.refusal(to)
    if (refused !== 0) {
      // Told here, so not by the next call too.
      if (this.pending === refused) this.pending = 0
      failWith(refused)
    }
    if (this.#onlyTo === undefined) this.#onlyTo = to
    else if (this.#onlyTo !== null && this.#onlyTo !== to) {
      // It talks to several now: what one of them was refused is no longer the socket's to say.
      this.#onlyTo = null
      if (this.#peer === undefined) this.pending = 0
    }
    return to
  }

  #fault (errno: number): void {
    this.pending = errno
    this.newInput()
  }

  #arrived (data: Uint8Array, sender: Endpoint, packet: PacketInfo): void {
    // The outside socket goes on hearing until it is closed, and what this one held was given back.
    if (this.released) return
    const from = { address: seenBy(this.#ip(), sender.address), port: sender.port }
    if (this.#peer !== undefined && !(sameAddress(from.address, this.#peer.address) && from.port === this.#peer.port)) return
    if (this.#queuedBytes >= this.options.buffer(Option.RECV_BUF_SIZE) || cost(data) > this.net.budget.roomFor(this.#queuedBytes)) return
    this.net.budget.take(cost(data))
    this.#queue.push({ data: data.slice(), from, packet })
    this.#queuedBytes += cost(data)
    this.newInput()
  }

  async connect (_call: Call, to: Endpoint): Promise<void> {
    this.errorIfReleased()
    if (familyOf(to.address) !== this.#ip()) fail('AFNOSUPPORT')
    const real = unmapped(to.address)
    if (this.#ip() === 6 && real.tag === 'ipv4' && this.options.flag(Option.ONLY_V6)) fail('NETUNREACH')
    const broadcast = await broadcastsTo(this.net, to.address)
    if (broadcast && !this.options.flag(Option.BROADCAST)) fail('ACCES')
    // A group or a broadcast address is left to the send, which keeps it on this computer.
    if (this.options.onLoopbackDevice && !broadcast && !isMulticast(real) && await isElsewhere(this.net, real)) fail('NETUNREACH')
    if (this.#fromLoopback && !broadcast && !isMulticast(real) && await isElsewhere(this.net, real)) fail('INVAL')
    // With no card but the loopback nothing goes out.
    if (isOffline() && !broadcast && !isMulticast(real) && await tellsNoCard(this.net) && await isElsewhere(this.net, real)) fail('NETUNREACH')
    const order = this.#local === undefined && asksOrder(to)
    await this.#autobind()
    this.#outside?.loosen()
    this.#peer = isUnspecified(real) ? { address: seenBy(this.#ip(), loopbackAddress(familyOf(real))), port: to.port } : to
    // Datagrams from anyone else are no longer this socket's.
    const peer = this.#peer
    this.#source = order ? undefined : await this.#sourceFor(peer.address)
    this.#queue = this.#queue.filter(({ from }) => sameAddress(from.address, peer.address) && from.port === peer.port)
    const kept = this.#queue.reduce((sum, { data }) => sum + cost(data), 0)
    this.net.budget.give(this.#queuedBytes - kept)
    this.#queuedBytes = kept
    this.newRoom()
  }

  /** Which of this computer's addresses reaches `to`: loopback for itself, else its first address of that family, where the page may say it. */
  async #sourceFor (to: IpAddress): Promise<IpAddress | undefined> {
    const target = unmapped(to)
    const from = isLoopback(target)
      ? loopbackAddress(familyOf(target))
      : (await localAddresses(this.net)).find(({ address }) => address.tag === target.tag && !isLoopback(address))?.address
    return from !== undefined && this.#ip() === 6 ? mapped(from) : from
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
      // As on Linux, the end of what is read came from nobody.
      return this.#readShut ? { data: new Uint8Array(0) } : undefined
    }
    if (!peek) {
      this.#queue.shift()
      this.#queuedBytes -= cost(next.data)
      this.net.budget.give(cost(next.data))
    }
    return { data: next.data.subarray(0, max), from: next.from, truncated: next.data.length > max, length: next.data.length, packet: next.packet }
  }

  async send (call: Call, data: Uint8Array, flags: SendFlags): Promise<number> {
    this.errorIfReleased()
    // Read before any wait: UDX sets the TTL, sends one packet and sets it back at once.
    const asked = flags.ttl ?? this.options.ttl()
    // The usual limit is what a datagram that names none leaves with, and one that names any is refused in a tunnel or behind a proxy: UDX puts the usual one back after each low one.
    const ttl = asked === Number(DEFAULT_TTL) ? undefined : asked
    if (flags.more === true || this.corked) {
      // As Linux: past one datagram's length the send fails, and what was held is thrown away.
      if ((this.#held?.length ?? 0) + data.length > MOST_DATAGRAM) {
        this.#held = undefined
        fail('MSGSIZE')
      }
      this.#held ??= { parts: [], length: 0, to: flags.to }
      if (data.length > 0) this.#held.parts.push(data.slice())
      this.#held.length += data.length
      return data.length
    }
    const held = this.#held
    if (held !== undefined) {
      this.#held = undefined
      await this.send(call, joinParts([...held.parts, data]), { ...flags, to: held.to ?? flags.to })
      return data.length
    }
    const named = flags.to ?? this.#peer
    if (named === undefined) return fail('DESTADDRREQ')
    if (familyOf(named.address) !== this.#ip()) fail('AFNOSUPPORT')
    const to = { address: unmapped(named.address), port: named.port }
    if (to.port === 0) fail('INVAL')
    if (data.length > MOST_DATAGRAM) fail('MSGSIZE')
    // A batch is checked whole and goes whole: all of its datagrams, or none.
    const datagrams = segmented(data, flags.segment ?? Number(this.options.kept.get('17:103') ?? 0))
    if (this.pending !== 0 && this.#peer !== undefined) return failWith(this.takeError())
    await this.#autobind()
    const local = this.#local as Endpoint
    if (to.address.tag === 'ipv4' && !this.#speaksIPv4(local.address)) fail('NETUNREACH')
    if (isMulticast(to.address) || await broadcastsTo(this.net, to.address)) {
      await this.#sendMany(call, datagrams, to, local, ttl, flags)
      return data.length
    }
    const own = this.net.find<Reachable>('udp', to)
    if (own !== undefined) {
      const from = isAny(local.address) ? loopbackAddress(familyOf(to.address)) : unmapped(local.address)
      const packet = {
        at: Date.now(), to: isUnspecified(to.address) ? loopbackAddress(familyOf(to.address)) : to.address,
        ttl: ttl ?? Number(DEFAULT_TTL), tos: flags.tos ?? this.#classFor(to.address)
      }
      for (const datagram of datagrams) own.deliver(datagram, { address: from, port: local.port }, packet)
      return data.length
    }
    // A datagram to ::1 where nobody of the family listens is lost, as on Linux, where nothing IPv6 goes outside; a connected socket is told so by its next call.
    if (to.address.tag === 'ipv6' && !this.#sixOutside && isHere(to.address)) {
      if (this.#peer !== undefined) this.#fault(E.CONNREFUSED as number)
      return data.length
    }
    if (this.#ip() === 6 && to.address.tag === 'ipv6' && !this.#sixOutside) fail('NETUNREACH')
    if (this.options.onLoopbackDevice && await isElsewhere(this.net, to.address)) fail('NETUNREACH')
    // The socket behind it may be one that others of the family opened on every address.
    if (this.#fromLoopback && await isElsewhere(this.net, to.address)) fail('INVAL')
    if (this.#outside === undefined) return failWith(this.#refused !== 0 ? this.#refused : E.NETUNREACH)
    const outside = this.#outside
    const host = hostOf(to.address)
    const known = this.#destination(outside, host, to.port)
    await this.#room(call, flags)
    if (ttl !== undefined && !this.#takesTtl) warn('IP_TTL on a datagram', 'this browser sends it with the usual one')
    for (const datagram of datagrams) this.#hand({ data: datagram.slice(), address: host, port: to.port, family: to.address.tag === 'ipv4' ? 'IPv4' : 'IPv6', ...(ttl === undefined ? {} : { ttl }) }, undefined, this.#peer !== undefined && this.#talksOnlyTo(known))
    if (isOffline() && await isElsewhere(this.net, to.address)) {
      // A proxy of this computer may still carry it, so the browser's word is waited for.
      const refused = await outside.refusalWithin(known, OFFLINE_WAIT_MS)
      if (this.pending === refused) this.pending = 0
      if (refused !== 0) failWith(refused)
    }
    return data.length
  }

  /** The class byte a datagram to `to` carries: IPV6_TCLASS on IPv6, IP_TOS on IPv4, a mapped address included. */
  #classFor (to: IpAddress): number {
    return Number(this.options.kept.get(to.tag === 'ipv6' ? '41:67' : '0:1') ?? 0)
  }

  async #room (call: Call, flags: SendFlags): Promise<void> {
    if (this.#inFlight < SEND_WINDOW) return
    await this.waitFor(call, () => this.#inFlight < SEND_WINDOW ? true : undefined, { dontWait: flags.dontWait, timeoutMs: this.options.milliseconds(Option.SEND_TIMEOUT) })
  }

  /**
   * To a group or a broadcast address: every socket of the family that hears it gets it, and it goes outside too. A
   * group needs no permission inside the family, so a send that nobody outside may take still succeeds if one heard it.
   */
  async #sendMany (call: Call, datagrams: readonly Uint8Array[], to: Endpoint, local: Endpoint, ttl: number | undefined, flags: SendFlags): Promise<void> {
    const group = isMulticast(to.address)
    if (!group && !this.options.flag(Option.BROADCAST)) fail('ACCES')
    const hops = group ? flags.ttl ?? Number(this.options.sizes.get(Option.MULTICAST_TTL_V4) ?? 1n) : ttl
    const sent = await sourceOf(this.net, to.address.tag === 'ipv6' ? this.options.kept.get('41:17') : this.options.kept.get(MULTICAST_CARD) ?? this.options.kept.get('0:32'), unmapped(local.address), to.address)
    // The loopback card gives back what it is handed whatever IP_MULTICAST_LOOP says.
    const loop = !group || sent.loopback || this.options.flag(to.address.tag === 'ipv4' ? Option.MULTICAST_LOOP_V4 : Option.MULTICAST_LOOP_V6)
    const joined = this.net.all<Reachable>('udp', to.port).some((t) => t.groups.has(to.address, sent.index))
    const heard = loop
      ? this.net.all<Reachable>('udp', to.port).filter((t) => hears(t, to.address, sent.from, group, sent.index, joined))
      : []
    const packet = { at: Date.now(), to: to.address, ttl: hops ?? Number(DEFAULT_TTL), tos: flags.tos ?? this.#classFor(to.address) }
    for (const datagram of datagrams) for (const socket of heard) socket.deliver(datagram, { address: sent.from, port: local.port }, packet)
    const outside = this.#outside
    // A hop limit of zero stays on this computer, as does a send by the loopback card or from a socket kept to it.
    const stays = sent.loopback || this.options.onLoopbackDevice
    if (outside === undefined || hops === 0 || stays || (to.address.tag === 'ipv6' && !this.#sixOutside)) {
      if (heard.length === 0 && !stays && hops !== 0) failWith(this.#refused !== 0 ? this.#refused : E.NETUNREACH)
      return
    }
    const host = formatAddress(to.address)
    this.#destination(outside, host, to.port)
    await this.#room(call, flags)
    for (const datagram of datagrams) {
      this.#hand({ data: datagram.slice(), address: host, port: to.port, family: to.address.tag === 'ipv4' ? 'IPv4' : 'IPv6', ...(hops === undefined ? {} : { ttl: hops }) }, { own: sent.own, ...(group ? { group: { card: sent.card, loop } } : {}) })
    }
  }

  #hand (datagram: Outgoing, many?: ToMany, toPeer = false): void {
    const outside = this.#outside
    // Another thread disconnected the socket meanwhile: the datagram is lost, as one on its way is.
    if (outside === undefined) return
    this.#inFlight++
    void outside.write(datagram, many, toPeer)
      .catch((error: unknown) => { this.#fault(socketErrno(error)) })
      .finally(() => {
        this.#inFlight--
        this.newRoom()
      })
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
      // A closed port alone is no input, as Linux has it: `poll` answers POLLERR without POLLIN. Any other error is of a
      // datagram that did not leave, which Linux fails in the send itself, so a program that waits for input is woken.
      readable: first !== undefined || this.#readShut || (this.pending !== 0 && this.pending !== E.CONNREFUSED),
      writable: this.#inFlight < SEND_WINDOW,
      hangup: false,
      error: this.pending,
      available: first?.data.length ?? 0
    }
  }

  release (): void {
    if (this.released) return
    this.released = true
    this.#queue = []
    this.net.budget.give(this.#queuedBytes)
    this.#queuedBytes = 0
    this.#unbind()
    this.notify()
  }

}

/**
 * Linux hands what goes to a group by a card, once a socket joined it there, to each socket on the port that did, and,
 * unless IP_MULTICAST_ALL is off, to each that did not; what goes to a broadcast address, to each.
 */
function hears (socket: Reachable, to: IpAddress, from: IpAddress, group: boolean, card: number | undefined, joined: boolean): boolean {
  const at = unmapped(socket.local.address)
  if (!isUnspecified(at) && !sameAddress(at, to)) return false
  if (!group) return true
  return joined && (socket.groups.has(to, card) ? socket.groups.hears(from, to, card) : socket.multicastAll())
}

/** The datagrams UDP_SEGMENT cuts `data` into; itself alone where it asks for no cut. */
function segmented (data: Uint8Array, size: number): Uint8Array[] {
  if (size <= 0 || data.length <= size) return [data]
  const count = Math.ceil(data.length / size)
  if (count > MOST_SEGMENTS) fail('INVAL')
  return Array.from({ length: count }, (_, i) => data.subarray(i * size, (i + 1) * size))
}
