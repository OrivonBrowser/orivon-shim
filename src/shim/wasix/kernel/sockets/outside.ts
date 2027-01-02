// The listener and the datagram socket of orivon.net that the family's sockets on one port share. orivon.net takes a port
// once, so the first of them opens it, it is handed on while any of them is there, and it closes with the last one.
// The groups its sockets join are joined on it once, and what the family sent to a group is not heard again.
// A connection that was accepted outlives the listener that took it: its server stays open until it has closed.

import type { Datagram, TcpServer, TcpSocket, UdpSocket as NetUdp } from '../../../../contracts/handles.js'
import { formatAddress, isLoopback, isUnspecified, parseAddress, type IpAddress } from '../../../wasi-p2/addresses.js'
import { releasingPort } from '../../../port-releases.js'
import type { DatagramNames } from '../../../wasi-p2/by-name.js'
import { peersOf } from '../../../net/dgram-peer.js'
import { retryLimited } from '../../../limit-retry.js'
import { groupsOf, type IpFamily } from '../browser-members.js'
import type { AcceptQueue, Incoming } from './accept-queue.js'
import { isStandIn, sameAddress, unmapped } from './address.js'
import { E, socketErrno } from './errnos.js'
import { type Membership, groupKey } from './groups.js'

/** A socket of the family that takes connections of a listener outside: the address it bound, and whether it is kept to the loopback. */
export interface Listening {
  readonly queue: AcceptQueue
  readonly at: IpAddress
  readonly onLoopbackDevice: () => boolean
}

/**
 * The sockets a connection that reached `local` (undefined where the browser reports none) may go to. One bound to the
 * loopback, or kept to it, hears this computer alone; one bound to that very address comes before one bound to every
 * address, as Linux has it. One bound to another address takes none, unless it is an address no browser could open: the
 * family's stand-in for the computer's own, or one of the other IP version.
 */
function reachedBy (listening: readonly Listening[], local: IpAddress | undefined): readonly Listening[] {
  const loopback = local !== undefined && isLoopback(local)
  const kept = (each: Listening): boolean => each.onLoopbackDevice() || isLoopback(unmapped(each.at))
  const allowed = loopback ? listening : listening.filter((each) => !kept(each))
  const tiers = [
    allowed.filter((each) => local !== undefined && sameAddress(unmapped(each.at), local)),
    loopback ? allowed.filter(kept) : [],
    allowed.filter((each) => isUnspecified(each.at))
  ]
  return tiers.find((tier) => tier.length > 0) ??
    allowed.filter((each) => local === undefined || isStandIn(each.at) || unmapped(each.at).tag !== local.tag)
}

export class TcpOutside {
  readonly #users = new Set<object>()
  readonly #listening: Listening[] = []
  /** Connections taken and not yet closed: closing the server would reset them. */
  readonly #open = new Set<Incoming>()
  #reader: ReadableStreamDefaultReader<TcpSocket> | undefined
  #wake: (() => void) | undefined
  #pumping = false
  #closed = false

  /** Whether it is open on every interface, so that any bind is reached by it. */
  readonly #wide: boolean
  /** The one address it is open on, where it is not wide. */
  readonly #opened: IpAddress | undefined

  /** `place` is what was asked of orivon.net for it: the scope, and the one address where one was named. */
  constructor (readonly server: TcpServer, private readonly place: string, private readonly gone: () => void) {
    const opened = parseAddress(server.localAddress)
    this.#wide = opened !== undefined && isUnspecified(opened)
    this.#opened = opened === undefined || this.#wide ? undefined : unmapped(opened)
  }

  get used (): boolean { return this.#users.size > 0 }

  /** Whether a socket that asks for `place` is reached by this listener as far as it asks. */
  serves (place: string): boolean { return this.#wide || this.place === place }

  join (user: object): void { this.#users.add(user) }

  leave (user: object): void {
    this.#users.delete(user)
    this.#closeIfUnused()
  }

  /** Takes connections from now on. */
  listen (listening: Listening): void {
    listening.queue.onRoom = () => { this.#wake?.() }
    this.#listening.push(listening)
    this.#wake?.()
    if (!this.#pumping) void this.#pump()
  }

  unlisten (queue: AcceptQueue, reset: readonly Incoming[]): void {
    const at = this.#listening.findIndex((each) => each.queue === queue)
    if (at !== -1) this.#listening.splice(at, 1)
    for (const handle of reset) this.#open.delete(handle)
    this.#wake?.()
    this.#closeIfUnused()
  }

  /** The listener that takes a connection to `address`, those it may go to each in turn; undefined where it may go to none. */
  #next (address: string): AcceptQueue | undefined {
    const parsed = parseAddress(address)
    const tier = reachedBy(this.#listening, parsed === undefined || isUnspecified(parsed) ? this.#opened : unmapped(parsed))
    const next = tier.find((each) => !each.queue.full) ?? tier[0]
    if (next === undefined) return undefined
    this.#listening.splice(this.#listening.indexOf(next), 1)
    this.#listening.push(next)
    return next.queue
  }

  async #pump (): Promise<void> {
    this.#pumping = true
    this.#reader = this.server.connections.getReader()
    try {
      for (;;) {
        while (!this.#closed && this.#listening.length > 0 && this.#listening.every(({ queue }) => queue.full)) {
          await new Promise<void>((resolve) => { this.#wake = resolve })
        }
        const { done, value } = await this.#reader.read()
        if (done) break
        const queue = this.#next(value.localAddress)
        // Nobody listens there: what arrives while the server waits for its last connections, too, is turned away.
        if (queue === undefined) { value.close().catch(() => {}); continue }
        this.#open.add(value)
        const closed = (): void => { this.#open.delete(value); this.#closeIfUnused() }
        void value.closed.then(closed, closed)
        queue.push(value)
      }
    } catch (error) {
      const errno = socketErrno(error)
      for (const { queue } of this.#listening) queue.fail(errno)
      this.gone()
    } finally {
      this.#reader.releaseLock()
      this.#reader = undefined
    }
  }

  #closeIfUnused (): void {
    if (this.#closed || this.#users.size > 0 || this.#open.size > 0) return
    this.#closed = true
    this.gone()
    this.#wake?.()
    this.#reader?.cancel().catch(() => {})
    releasingPort('tcp', this.server.localPort, this.server.close().catch(() => {}))
  }
}

/** What a socket that shares a datagram socket of orivon.net hears of it. */
export interface UdpMember {
  /** The sender it is connected to, where it is. */
  readonly connectedTo: () => { readonly address: IpAddress, readonly port: number } | undefined
  /** Whether it is bound to the loopback, or kept to it, and so hears this computer alone. */
  readonly loopbackOnly: () => boolean
  /** Whether it joined a group: what no connected socket takes, each such socket hears. */
  readonly joined: () => boolean
  readonly heard: (data: Uint8Array, address: IpAddress, port: number) => void
  /** `to` is the destination that was refused, where the error is of one and not of the socket. */
  readonly fault: (errno: number, to?: string) => void
  /** The socket behind it is now this one (`handOver`). */
  readonly moved: (to: UdpOutside) => void
}

/** How long the last datagram sent is given to leave before the handle is closed (../../../wasi-p2/release.ts). */
const FENCE_MS = 250
/** Destinations refused that are remembered, so a later send says so. */
const MOST_REFUSED = 64
/** How long one is remembered: the person may allow it, or the network come back, at any time, and only a datagram sent again learns that. */
const REFUSED_MS = 1000
/** How long a datagram this family sent to a group is known when it comes back: its sockets heard it inside already. */
const ECHO_MS = 2000
const MOST_ECHOES = 64

export interface Echo { readonly data: Uint8Array, readonly port: number, readonly own: readonly IpAddress[], readonly until: number }

/** How a datagram goes to many. */
export interface ToMany {
  /** This computer's addresses, any of which the copy that comes back may be from. */
  readonly own: readonly IpAddress[]
  /** To a group: the address of the card it leaves on, where the program chose one, and whether this computer's other programs hear it. */
  readonly group?: { readonly card: string | undefined, readonly loop: boolean }
}

export class UdpOutside {
  readonly writer: WritableStreamDefaultWriter<Datagram>
  /** Destinations refused, each with its errno and the time it is forgotten. */
  readonly #refused = new Map<string, { readonly errno: number, readonly until: number }>()
  /** Those who wait to hear of a refusal. */
  readonly #hearing = new Set<() => void>()
  readonly #members: UdpMember[] = []
  /** How many of the members joined each group, which is joined on the socket once, and that join, which those who come while it is under way wait for. */
  readonly #joins = new Map<string, { count: number, readonly joined: Promise<void> }>()
  /** The last change of a group on the socket: one is asked after the other, so that no join passes the leave before it. */
  #groups: Promise<void> = Promise.resolve()
  /** The last datagram handed to orivon.net. */
  sending: Promise<void> | undefined
  /** The card and the loop the browser's socket has now, which the members share, and the change to them under way. */
  #card: string | undefined
  #loop = true
  #changing: Promise<void> | undefined
  /** Whom the browser's socket was asked to be connected to. */
  #aimed: string | undefined
  #receiving = false
  /** Set once the handle is to be closed. */
  #over = false

  /** The errno a datagram to this destination was refused with a moment ago; 0 where none was. */
  refusal (to: string): number {
    const refused = this.#refused.get(to)
    if (refused === undefined) return 0
    if (Date.now() < refused.until) return refused.errno
    this.#refused.delete(to)
    return 0
  }

  /** The same, waiting up to `ms` for the refusal of a datagram just handed over. */
  async refusalWithin (to: string, ms: number): Promise<number> {
    if (this.refusal(to) !== 0) return this.refusal(to)
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); this.#hearing.delete(look); resolve() }
      const look = (): void => { if (this.refusal(to) !== 0) done() }
      const timer = setTimeout(done, ms)
      this.#hearing.add(look)
    })
    return this.refusal(to)
  }

  /** Whether a socket that asks for `place` shares this one. */
  serves (place: string): boolean { return this.place === place }

  /** `echoes` is the family's: what one of its ports sent to a group comes back on another. */
  constructor (readonly handle: NetUdp, private readonly same: (a: IpAddress, b: IpAddress) => boolean, private readonly gone: () => void,
    private readonly echoes: Echo[], private readonly names: DatagramNames, private readonly place: string) {
    this.writer = handle.writable.getWriter()
    void this.#refusals()
  }

  /** Reading starts with the first member, so nothing is heard before there is one to hear it. */
  join (member: UdpMember): void {
    this.loosen()
    this.#members.push(member)
    if (!this.#receiving) { this.#receiving = true; void this.#receive() }
  }

  /** Takes `member` out; answers the closing of the handle where it was the last. */
  leave (member: UdpMember): Promise<void> | undefined {
    const at = this.#members.indexOf(member)
    if (at !== -1) this.#members.splice(at, 1)
    if (this.#members.length > 0 || at === -1) return undefined
    this.gone()
    const closed = this.#close()
    releasingPort('udp', this.handle.localPort, closed)
    return closed
  }

  /** Opened on every address for the stand-in, which is no address of this computer. */
  standIn = false

  /** Whether every member hears this computer alone, and none holds a group, so another socket can take them. */
  get movable (): boolean { return this.#joins.size === 0 && this.#members.every((each) => each.loopbackOnly()) }

  /** Takes every member out and closes the handle, so that a socket on the same port can be opened in its place. */
  async handOver (): Promise<UdpMember[]> {
    const members = this.#members.splice(0)
    this.gone()
    const closed = this.#close()
    releasingPort('udp', this.handle.localPort, closed)
    await closed
    return members
  }

  /** Asks for `change` of the browser's socket after what was written before; what is written next waits for it. */
  #change (change: () => Promise<void>): void {
    const changing = Promise.all([this.#changing, this.sending]).then(change).then(() => {
      if (this.#changing === changing) this.#changing = undefined
    })
    this.#changing = changing
  }

  /**
   * Connects the browser's socket to `peer`, which it must be to be told that nobody listens there. Only with the first
   * datagram, since many a program connects and sends nothing, and only for a socket that has the port to itself: it
   * hears nobody else from then on. Nor to a name of several addresses, any of which may answer. Refused, or in a browser
   * without it, the peer's silence is all there is, as before.
   */
  #aim ({ address, port }: Datagram): void {
    const members = this.#members.length === 1 && this.#joins.size === 0 ? peersOf(this.handle) : undefined
    const aim = `${address} ${port}`
    if (members === undefined || this.#aimed === aim) return
    // The browser may keep the peer it has where it refuses the next.
    this.loosen()
    this.#aimed = aim
    if (!this.names.hearsOne(address)) return
    this.#change(async () => { await members.connect({ address, port }).catch(() => {}) })
  }

  /** Anyone is heard again: the socket has another peer or none, or another needs what it hears. */
  loosen (): void {
    if (this.#aimed === undefined) return
    this.#aimed = undefined
    // Refused for the call budget, it is asked again: a socket left connected would hear nobody else.
    this.#change(async () => { await retryLimited(async () => { if (!this.#over) await peersOf(this.handle)?.disconnect() }).catch(() => {}) })
  }

  /**
   * Writes one datagram; `many` is given where it goes to many, so its own copy is known when it comes back, and
   * `toPeer` where it goes to the one its socket is connected to.
   */
  async write (datagram: Datagram, many?: ToMany, toPeer = false): Promise<void> {
    if (many !== undefined) {
      this.echoes.push({ data: datagram.data, port: this.handle.localPort, own: many.own, until: performance.now() + ECHO_MS })
      this.echoes.splice(0, this.echoes.length - MOST_ECHOES)
      if (many.group !== undefined) this.#choose(many.own, many.group.card, many.group.loop)
    }
    const named = this.names.addressed(datagram)
    if (toPeer) this.#aim(named)
    const sending = this.#changing === undefined ? this.writer.write(named) : this.#changing.then(async () => { await this.writer.write(named) })
    this.sending = sending.catch(() => {})
    await sending
  }

  /** Asks the browser for the card and the loop of the next datagram where they are not the socket's own by now. */
  #choose (own: readonly IpAddress[], card: string | undefined, loop: boolean): void {
    // Once a member chose a card, another without a choice goes by the first, which is as near as the browser has to none.
    const first = own.find((address) => address.tag === 'ipv4' && !isLoopback(address))
    const wanted = card ?? (this.#card === undefined || first === undefined ? this.#card : formatAddress(first))
    const newCard = wanted === this.#card ? undefined : wanted
    const newLoop = loop === this.#loop ? undefined : loop
    if (newCard === undefined && newLoop === undefined) return
    this.#card = wanted
    this.#loop = loop
    const members = groupsOf(this.handle)
    // What was written before goes as it was asked then. A refusal leaves the socket as it was, as in a browser without these.
    this.#change(async () => {
      if (newCard !== undefined) await members?.setMulticastInterface?.(newCard).catch(() => {})
      if (newLoop !== undefined) await members?.setMulticastLoopback?.(newLoop).catch(() => {})
    })
  }

  async joinGroup (membership: Membership): Promise<void> {
    this.loosen()
    const key = groupKey(membership.group, membership.on)
    const there = this.#joins.get(key)
    if (there !== undefined) { there.count++; await there.joined; return }
    const members = groupsOf(this.handle)
    if (members === undefined) throw Object.assign(new Error('no group membership'), { code: 'unavailable' })
    const joined = this.#groups.then(async () => { await members.joinGroup(formatAddress(membership.group), membership.on === undefined ? {} : { address: membership.on }) })
    const mine = { count: 1, joined }
    this.#joins.set(key, mine)
    this.#groups = joined.catch(() => { if (this.#joins.get(key) === mine) this.#joins.delete(key) })
    await joined
  }

  async leaveGroup (membership: Membership): Promise<void> {
    const key = groupKey(membership.group, membership.on)
    const there = this.#joins.get(key)
    if (there === undefined || --there.count > 0) return
    this.#joins.delete(key)
    this.#groups = this.#groups.then(async () => { await groupsOf(this.handle)?.leaveGroup(formatAddress(membership.group), membership.on === undefined ? {} : { address: membership.on }) }).catch(() => {})
    await this.#groups
  }

  #echoed (data: Uint8Array, address: IpAddress, port: number): boolean {
    const now = performance.now()
    return this.echoes.some((echo) => echo.until > now && echo.port === port && echo.own.some((own) => this.same(own, address)) &&
      echo.data.length === data.length && echo.data.every((byte, i) => byte === data[i]))
  }

  /**
   * A socket connected to the sender hears it; else every socket that joined a group; else one of the others, the same
   * one for the same sender, as SO_REUSEPORT has it.
   */
  #pick (address: IpAddress, port: number): readonly UdpMember[] {
    // What this computer sends is the loopback socket's where one is here, as Linux gives it to the address bound.
    const here = isLoopback(unmapped(address))
    const kept = this.#members.filter((each) => each.loopbackOnly() === here)
    const members = here && kept.length === 0 ? this.#members : kept
    const connected = members.find((each) => {
      const peer = each.connectedTo()
      return peer !== undefined && peer.port === port && this.same(peer.address, address)
    })
    if (connected !== undefined) return [connected]
    const joined = members.filter((each) => each.joined())
    if (joined.length > 0) return joined
    const open = members.filter((each) => each.connectedTo() === undefined)
    return open.slice(port % Math.max(1, open.length)).slice(0, 1)
  }

  async #receive (): Promise<void> {
    const reader = this.handle.readable.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const address = parseAddress(value.address)
        if (address === undefined || this.#echoed(value.data, address, value.port)) continue
        const from = parseAddress(this.names.sender(value.address, value.port)) ?? address
        for (const each of this.#pick(from, value.port)) each.heard(value.data, from, value.port)
      }
    } catch (error) {
      for (const each of [...this.#members]) each.fault(socketErrno(error))
    }
  }

  async #refusals (): Promise<void> {
    const reader = this.handle.refusals.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        // One too many in a moment is lost on its way, as in a full queue of the network, and the next may leave.
        if (value.code === 'limit') continue
        const asked = this.names.refused(value)
        if ('resend' in asked) {
          for (const datagram of asked.resend) this.writer.write(datagram).catch((error: unknown) => { for (const each of [...this.#members]) each.fault(socketErrno(error)) })
          continue
        }
        const to = `${asked.report.address}:${asked.report.port}`
        // Of a datagram that did leave, and said to a connected socket alone, as Linux does.
        if ((asked.report as { readonly platformCode?: string }).platformCode === 'ECONNREFUSED') {
          for (const each of [...this.#members]) if (each.connectedTo() !== undefined) each.fault(E.CONNREFUSED as number, to)
          continue
        }
        // A datagram that cannot leave has no route: Linux says ENETUNREACH of it, and the browser says no more than `unreachable`.
        const errno = asked.report.code === 'unreachable' ? E.NETUNREACH as number : socketErrno(asked.report)
        if (errno === E.ACCES || errno === E.NETUNREACH) {
          if (this.#refused.size >= MOST_REFUSED) this.#refused.delete(this.#refused.keys().next().value as string)
          this.#refused.set(to, { errno, until: Date.now() + REFUSED_MS })
        }
        for (const each of [...this.#members]) each.fault(errno, to)
        for (const look of [...this.#hearing]) look()
      }
    } catch {}
  }

  async #close (): Promise<void> {
    this.#over = true
    if (this.sending !== undefined) {
      await this.sending
      await new Promise<void>((resolve) => setTimeout(resolve, FENCE_MS))
    }
    await this.handle.close().catch(() => {})
  }
}

/** What is open outside, by port and IP version: one for IPv6 alone leaves the port's IPv4 half free, as on Linux. */
class HeldPorts<T> {
  /** A port is open once for each place its sockets bound. */
  readonly #held = new Map<string, readonly T[]>()

  /** The first that serves `ip` on the port and `accepts`. One asked for both versions takes what there is: a second would not open beside it. */
  get (port: number, ip: IpFamily, accepts: (held: T) => boolean = () => true): T | undefined {
    const versions = ip === 'both' ? ['both', 'ipv4', 'ipv6'] : [ip, 'both']
    return versions.flatMap((version) => this.#held.get(`${port} ${version}`) ?? []).find(accepts)
  }

  /** Whether any version of the port is held. */
  has (port: number): boolean { return this.get(port, 'both') !== undefined }

  set (port: number, ip: IpFamily, held: T): void {
    const at = `${port} ${ip}`
    this.#held.set(at, [...this.#held.get(at) ?? [], held])
  }

  delete (port: number, ip: IpFamily, held: T): void {
    const at = `${port} ${ip}`
    const rest = (this.#held.get(at) ?? []).filter((each) => each !== held)
    if (rest.length > 0) this.#held.set(at, rest)
    else this.#held.delete(at)
  }
}

export class OutsidePorts {
  readonly tcp = new HeldPorts<TcpOutside>()
  readonly udp = new HeldPorts<UdpOutside>()
  readonly echoes: Echo[] = []
  readonly #opening = new Map<string, Promise<unknown>>()

  /** Runs `open` as the only one that asks orivon.net for this port, so that another that wants it finds what it got. */
  async once<T> (key: string, open: () => Promise<T>): Promise<T> {
    while (this.#opening.has(key)) await this.#opening.get(key)?.catch(() => {})
    const running = open()
    this.#opening.set(key, running)
    try {
      return await running
    } finally {
      this.#opening.delete(key)
    }
  }
}
