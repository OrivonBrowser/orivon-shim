// The listener and the datagram socket of orivon.net that the family's sockets on one port share. orivon.net takes a port
// once, so the first of them opens it, it is handed on while any of them is there, and it closes with the last one.
// The groups its sockets join are joined on it once, and what the family sent to a group is not heard again.
// A connection that was accepted outlives the listener that took it: its server stays open until it has closed.

import type { Datagram, TcpServer, TcpSocket, UdpSocket as NetUdp } from '../../../../contracts/handles.js'
import { formatAddress, isLoopback, parseAddress, type IpAddress } from '../../../wasi-p2/addresses.js'
import type { BindScope } from '../../../../contracts/index.js'
import { releasingPort } from '../../../port-releases.js'
import { groupsOf, type IpFamily } from '../browser-members.js'
import type { AcceptQueue } from './accept-queue.js'
import { E, socketErrno } from './errnos.js'
import { type Membership, groupKey } from './groups.js'

export class TcpOutside {
  readonly #users = new Set<object>()
  readonly #queues: AcceptQueue[] = []
  /** Connections taken and not yet closed: closing the server would reset them. */
  readonly #open = new Set<TcpSocket>()
  #reader: ReadableStreamDefaultReader<TcpSocket> | undefined
  #wake: (() => void) | undefined
  #pumping = false
  #closed = false

  constructor (readonly server: TcpServer, readonly scope: BindScope, private readonly gone: () => void) {}

  get used (): boolean { return this.#users.size > 0 }

  /** Whether a socket that asks for `scope` is reached as far as it asks. */
  covers (scope: BindScope): boolean { return this.scope === 'network' || scope === 'local' }

  join (user: object): void { this.#users.add(user) }

  leave (user: object): void {
    this.#users.delete(user)
    this.#closeIfUnused()
  }

  /** `queue` takes connections from now on. */
  listen (queue: AcceptQueue): void {
    queue.onRoom = () => { this.#wake?.() }
    this.#queues.push(queue)
    this.#wake?.()
    if (!this.#pumping) void this.#pump()
  }

  unlisten (queue: AcceptQueue, reset: readonly TcpSocket[]): void {
    const at = this.#queues.indexOf(queue)
    if (at !== -1) this.#queues.splice(at, 1)
    for (const handle of reset) this.#open.delete(handle)
    this.#wake?.()
    this.#closeIfUnused()
  }

  /** The next listener with room, each in turn; undefined where all are full. */
  #next (): AcceptQueue | undefined {
    const at = this.#queues.findIndex((queue) => !queue.full)
    if (at === -1) return undefined
    const [queue] = this.#queues.splice(at, 1)
    this.#queues.push(queue as AcceptQueue)
    return queue
  }

  async #pump (): Promise<void> {
    this.#pumping = true
    this.#reader = this.server.connections.getReader()
    try {
      for (;;) {
        while (!this.#closed && this.#queues.length > 0 && this.#queues.every((queue) => queue.full)) {
          await new Promise<void>((resolve) => { this.#wake = resolve })
        }
        const { done, value } = await this.#reader.read()
        if (done) break
        const queue = this.#next() ?? this.#queues[0]
        // Nobody listens: what arrives while the server waits for its last connections is turned away.
        if (queue === undefined) { value.close().catch(() => {}); continue }
        this.#open.add(value)
        const closed = (): void => { this.#open.delete(value); this.#closeIfUnused() }
        void value.closed.then(closed, closed)
        queue.push(value)
      }
    } catch (error) {
      const errno = socketErrno(error)
      for (const queue of this.#queues) queue.fail(errno)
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
  /** Whether it joined a group: what no connected socket takes, each such socket hears. */
  readonly joined: () => boolean
  readonly heard: (data: Uint8Array, address: IpAddress, port: number) => void
  readonly fault: (errno: number) => void
}

/** How long the last datagram sent is given to leave before the handle is closed (../../../wasi-p2/release.ts). */
const FENCE_MS = 250
/** Destinations the site may not send to that are remembered, so a later send says so. */
const MOST_REFUSED = 64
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
  readonly refused = new Set<string>()
  readonly #members: UdpMember[] = []
  /** How many of the members joined each group, which is joined on the socket once. */
  readonly #joins = new Map<string, number>()
  /** The last datagram handed to orivon.net. */
  sending: Promise<void> | undefined
  /** The card and the loop the browser's socket has now, which the members share, and the change to them under way. */
  #card: string | undefined
  #loop = true
  #changing: Promise<void> | undefined
  #receiving = false

  /** `echoes` is the family's: what one of its ports sent to a group comes back on another. */
  constructor (readonly handle: NetUdp, private readonly same: (a: IpAddress, b: IpAddress) => boolean, private readonly gone: () => void,
    private readonly echoes: Echo[]) {
    this.writer = handle.writable.getWriter()
    void this.#refusals()
  }

  /** Reading starts with the first member, so nothing is heard before there is one to hear it. */
  join (member: UdpMember): void {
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

  /** Writes one datagram; `many` is given where it goes to many, so its own copy is known when it comes back. */
  async write (datagram: Datagram, many?: ToMany): Promise<void> {
    if (many !== undefined) {
      this.echoes.push({ data: datagram.data, port: this.handle.localPort, own: many.own, until: performance.now() + ECHO_MS })
      this.echoes.splice(0, this.echoes.length - MOST_ECHOES)
      if (many.group !== undefined) this.#choose(many.own, many.group.card, many.group.loop)
    }
    const sending = this.#changing === undefined ? this.writer.write(datagram) : this.#changing.then(async () => { await this.writer.write(datagram) })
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
    const changing = (this.sending ?? Promise.resolve()).then(async () => {
      if (newCard !== undefined) await members?.setMulticastInterface?.(newCard).catch(() => {})
      if (newLoop !== undefined) await members?.setMulticastLoopback?.(newLoop).catch(() => {})
      if (this.#changing === changing) this.#changing = undefined
    })
    this.#changing = changing
  }

  async joinGroup (membership: Membership): Promise<void> {
    const key = groupKey(membership.group, membership.on)
    const count = this.#joins.get(key) ?? 0
    if (count === 0) {
      const members = groupsOf(this.handle)
      if (members === undefined) throw Object.assign(new Error('no group membership'), { code: 'unavailable' })
      await members.joinGroup(formatAddress(membership.group), membership.on === undefined ? {} : { address: membership.on })
    }
    this.#joins.set(key, count + 1)
  }

  async leaveGroup (membership: Membership): Promise<void> {
    const key = groupKey(membership.group, membership.on)
    const count = this.#joins.get(key)
    if (count === undefined) return
    if (count > 1) { this.#joins.set(key, count - 1); return }
    this.#joins.delete(key)
    await groupsOf(this.handle)?.leaveGroup(formatAddress(membership.group), membership.on === undefined ? {} : { address: membership.on }).catch(() => {})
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
    const connected = this.#members.find((each) => {
      const peer = each.connectedTo()
      return peer !== undefined && peer.port === port && this.same(peer.address, address)
    })
    if (connected !== undefined) return [connected]
    const joined = this.#members.filter((each) => each.joined())
    if (joined.length > 0) return joined
    const open = this.#members.filter((each) => each.connectedTo() === undefined)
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
        for (const each of this.#pick(address, value.port)) each.heard(value.data, address, value.port)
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
        const errno = socketErrno(value)
        if (errno === E.ACCES && this.refused.size < MOST_REFUSED) this.refused.add(`${value.address}:${value.port}`)
        for (const each of [...this.#members]) each.fault(errno)
      }
    } catch {}
  }

  async #close (): Promise<void> {
    if (this.sending !== undefined) {
      await this.sending
      await new Promise<void>((resolve) => setTimeout(resolve, FENCE_MS))
    }
    await this.handle.close().catch(() => {})
  }
}

/** What is open outside, by port and IP version: one for IPv6 alone leaves the port's IPv4 half free, as on Linux. */
class HeldPorts<T> {
  readonly #held = new Map<string, T>()

  /** The one that serves `ip` on the port. One asked for both versions takes what there is: a second would not open beside it. */
  get (port: number, ip: IpFamily): T | undefined {
    const versions = ip === 'both' ? ['both', 'ipv4', 'ipv6'] : [ip, 'both']
    return versions.map((version) => this.#held.get(`${port} ${version}`)).find((found) => found !== undefined)
  }

  /** Whether any version of the port is held. */
  has (port: number): boolean { return this.get(port, 'both') !== undefined }

  set (port: number, ip: IpFamily, held: T): void { this.#held.set(`${port} ${ip}`, held) }

  delete (port: number, ip: IpFamily, held: T): void {
    if (this.#held.get(`${port} ${ip}`) === held) this.#held.delete(`${port} ${ip}`)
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
