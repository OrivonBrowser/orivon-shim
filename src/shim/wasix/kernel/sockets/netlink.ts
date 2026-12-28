// `AF_NETLINK`: NETLINK_ROUTE answers dumps of the cards, their addresses and their routes, made from the addresses
// the host knows. It tells nothing it does not know: no hardware address and no gateway.
// NETLINK_KOBJECT_UEVENT binds and stays silent: no device comes or goes.

import type { Call, Readiness } from '../types.js'
import { bytesOfAddress } from './address.js'
import { E, fail, failWith } from './errnos.js'
import type { FamilyNet } from './family.js'
import { AF } from './linux-numbers.js'
import { type Card, cards } from './netif.js'
import type { Endpoint } from './address.js'
import { type ReceiveFlags, type Received, type SendFlags, SOCKET_DGRAM, STATUS, Socket } from './socket.js'
import { Option, SocketOptions } from './options.js'

export const NETLINK = { ROUTE: 0, KOBJECT_UEVENT: 15 } as const
const NLMSG = { NOOP: 1, ERROR: 2, DONE: 3 } as const
/** What a queued reply counts for beside its bytes, against the receive buffer and the family's budget. */
const EACH = 128
const NLM_F = { REQUEST: 1, MULTI: 2, ACK: 4, DUMP: 0x300 } as const
const RTM = { NEWLINK: 16, GETLINK: 18, NEWADDR: 20, GETADDR: 22, NEWROUTE: 24, GETROUTE: 26 } as const

/** A netlink or rtnetlink attribute: its length, its type, and the payload, each padded to four bytes. */
function attribute (type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array((4 + payload.length + 3) & ~3)
  const view = new DataView(out.buffer)
  view.setUint16(0, 4 + payload.length, true)
  view.setUint16(2, type, true)
  out.set(payload, 4)
  return out
}

const u32 = (value: number): Uint8Array => new Uint8Array(Uint32Array.of(value).buffer)
const text = (value: string): Uint8Array => new TextEncoder().encode(`${value}\0`)

function concat (parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

interface Request { readonly type: number, readonly flags: number, readonly seq: number, readonly payload: Uint8Array }

function message (type: number, flags: number, seq: number, pid: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(16 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, out.length, true)
  view.setUint16(4, type, true)
  view.setUint16(6, flags, true)
  view.setUint32(8, seq, true)
  view.setUint32(12, pid, true)
  out.set(body, 16)
  return out
}

function link (card: Card): Uint8Array {
  const head = new Uint8Array(16)
  const view = new DataView(head.buffer)
  view.setUint16(2, card.type, true)
  view.setInt32(4, card.index, true)
  view.setUint32(8, card.flags, true)
  const loop = card.name === 'lo'
  return concat([
    head, attribute(3, text(card.name)), attribute(4, u32(card.mtu)), attribute(13, u32(1000)),
    attribute(16, Uint8Array.of(loop ? 0 : 6)), ...(loop ? [attribute(1, new Uint8Array(6)), attribute(2, new Uint8Array(6))] : [])
  ])
}

function addresses (card: Card): Uint8Array[] {
  return card.addresses.map(({ address, prefix }) => {
    const v4 = address.tag === 'ipv4'
    const bytes = bytesOfAddress(address)
    const scope = card.name === 'lo' ? 254 : !v4 && bytes[0] === 0xfe && ((bytes[1] as number) & 0xc0) === 0x80 ? 253 : 0
    const head = new Uint8Array(8)
    head.set([v4 ? AF.INET : AF.INET6, prefix, 0x80, scope])
    new DataView(head.buffer).setUint32(4, card.index, true)
    return concat([head, attribute(1, bytes), ...(v4 ? [attribute(2, bytes), attribute(3, text(card.name)), ...(card.name === 'lo' ? [] : [attribute(4, Uint8Array.of(bytes[0]!, bytes[1]!, bytes[2]!, 255))])] : [])])
  })
}

/** Main table. A route to a card's own network is the kernel's; the default one has no gateway, so it is the link's. */
function route (card: Card, tag: 'ipv4' | 'ipv6', prefix: number, destination?: Uint8Array, source?: Uint8Array): Uint8Array {
  const loop = card.name === 'lo'
  const head = new Uint8Array(12)
  head.set([tag === 'ipv4' ? AF.INET : AF.INET6, prefix, 0, 0, 254, destination === undefined ? 3 : 2, loop ? 254 : 253, loop ? 2 : 1])
  return concat([head, ...(destination === undefined ? [] : [attribute(1, destination)]), attribute(4, u32(card.index)), ...(source === undefined ? [] : [attribute(7, source)])])
}

/**
 * The routes to each address's own network, and a default route for each version the card to other computers has: a
 * library takes a card with none, on a computer that has a route to the internet by another, for one that only reaches
 * its own network (libtorrent then keeps its DHT and its trackers off it).
 */
export function routes (card: Card): Uint8Array[] {
  const own = card.addresses.map(({ address, prefix }) => {
    const bytes = bytesOfAddress(address)
    const network = bytes.map((byte, i) => byte & (0xff00 >> Math.max(0, Math.min(8, prefix - 8 * i))))
    return route(card, address.tag, prefix, network, bytes)
  })
  if (card.name === 'lo') return own
  const versions = new Set(card.addresses.map(({ address }) => address.tag))
  return [...own, ...[...versions].map((tag) => route(card, tag, 0))]
}

export class NetlinkSocket extends Socket {
  readonly filetype = SOCKET_DGRAM
  #queue: Uint8Array[] = []
  #queuedBytes = 0
  /** Replies the receive buffer had no room for. */
  #lost = 0
  #portId = 0
  #bound = false

  constructor (net: FamilyNet, readonly protocol: number, readonly sockType: number, options?: SocketOptions) {
    super(net, 'unix', options)
  }

  get portId (): number { return this.#portId }

  status (): number { return this.released ? STATUS.CLOSED : STATUS.OPENED }

  override isBound (): boolean { return this.#bound }

  bindPort (call: Call, pid: number): void {
    if (this.#bound) {
      if (pid !== 0 && pid !== this.#portId) fail('INVAL')
      return
    }
    this.#bound = true
    this.#portId = pid === 0 ? call.process.pid : pid
  }

  async bind (_call: Call, _at: Endpoint): Promise<void> { fail('INVAL') }
  async connect (_call: Call, _to: Endpoint): Promise<void> { fail('INVAL') }

  #reply (datagram: Uint8Array): void {
    if (this.released) return
    // As Linux: past the receive buffer a reply is dropped, and the next receive says ENOBUFS.
    if (this.#queuedBytes >= this.options.buffer(Option.RECV_BUF_SIZE) || datagram.length + EACH > this.net.budget.roomFor(this.#queuedBytes)) {
      this.#lost++
      this.pending = E.NOBUFS as number
      this.notify()
      return
    }
    this.net.budget.take(datagram.length + EACH)
    this.#queuedBytes += datagram.length + EACH
    this.#queue.push(datagram)
    this.newInput()
  }

  #failure (request: Request, errno: number): void {
    const body = new Uint8Array(20)
    const view = new DataView(body.buffer)
    view.setInt32(0, -errno, true)
    view.setUint32(4, 16 + request.payload.length, true)
    view.setUint16(8, request.type, true)
    view.setUint16(10, request.flags, true)
    view.setUint32(12, request.seq, true)
    view.setUint32(16, this.#portId, true)
    this.#reply(message(NLMSG.ERROR, 0, request.seq, this.#portId, body))
  }

  async send (call: Call, data: Uint8Array, _flags: SendFlags): Promise<number> {
    this.errorIfReleased()
    this.bindPort(call, 0)
    if (this.protocol !== NETLINK.ROUTE) return fail('PERM')
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    let asked: Promise<Card[]> | undefined
    const known = async (): Promise<Card[]> => await (asked ??= cards(this.net))
    const lost = this.#lost
    // The requests after one whose reply was lost, or after the socket closed, are not answered.
    for (let at = 0; at + 16 <= data.length && !this.released && this.#lost === lost;) {
      const length = view.getUint32(at, true)
      if (length < 16 || at + length > data.length) break
      await this.#answer({ type: view.getUint16(at + 4, true), flags: view.getUint16(at + 6, true), seq: view.getUint32(at + 8, true), payload: data.subarray(at + 16, at + length) }, known)
      at += (length + 3) & ~3
    }
    return data.length
  }

  async #answer (request: Request, known: () => Promise<Card[]>): Promise<void> {
    if ((request.flags & NLM_F.REQUEST) === 0 || request.type < 16) return
    const dump = (request.flags & NLM_F.DUMP) === NLM_F.DUMP
    const { type } = request
    if (type !== RTM.GETLINK && type !== RTM.GETADDR && type !== RTM.GETROUTE) {
      // A request that changes something is one an ordinary user may not make.
      this.#failure(request, (type - 16) % 4 === 2 ? E.NOTSUP as number : E.PERM as number)
      return
    }
    const family = request.payload[0] ?? 0
    const all = await known()
    let bodies: Uint8Array[]
    let answer: number
    if (type === RTM.GETLINK) {
      answer = RTM.NEWLINK
      bodies = all.map(link)
    } else {
      answer = type === RTM.GETADDR ? RTM.NEWADDR : RTM.NEWROUTE
      // As Linux: a family with no dump of its own (AF_PACKET, which libtorrent asks with) is every family.
      const one = family === AF.INET || family === AF.INET6
      bodies = all.flatMap(type === RTM.GETADDR ? addresses : routes).filter((body) => !one || body[0] === family)
    }
    if (!dump) {
      const index = type === RTM.GETLINK && request.payload.length >= 8 ? new DataView(request.payload.buffer, request.payload.byteOffset).getInt32(4, true) : 0
      const found = all.find((card) => card.index === index)
      if (type !== RTM.GETLINK || found === undefined) { this.#failure(request, type === RTM.GETLINK ? E.NODEV as number : E.NOTSUP as number); return }
      this.#reply(message(answer, 0, request.seq, this.#portId, link(found)))
      return
    }
    if (bodies.length > 0) this.#reply(concat(bodies.map((body) => message(answer, NLM_F.MULTI, request.seq, this.#portId, body))))
    this.#reply(message(NLMSG.DONE, NLM_F.MULTI, request.seq, this.#portId, new Uint8Array(4)))
  }

  async recv (call: Call, max: number, flags: ReceiveFlags): Promise<Received> {
    this.errorIfReleased()
    // Taken inside the check, so that of two that wait for one datagram the second goes on waiting.
    const next = await this.waitFor(call, () => this.#take(flags.peek === true), { dontWait: flags.dontWait, timeoutMs: this.options.milliseconds(Option.RECV_TIMEOUT) })
    return { data: next.subarray(0, max), truncated: next.length > max, length: next.length }
  }

  #take (peek: boolean): Uint8Array | undefined {
    if (this.pending !== 0) return failWith(this.takeError())
    const next = this.#queue[0]
    if (next !== undefined && !peek) {
      this.#queue.shift()
      this.#queuedBytes -= next.length + EACH
      this.net.budget.give(next.length + EACH)
    }
    return next
  }

  readiness (): Readiness {
    const first = this.#queue[0]
    return { readable: first !== undefined || this.pending !== 0, writable: true, hangup: false, error: this.pending, available: first?.length ?? 0, inputEdge: this.inputEdge, outputEdge: this.outputEdge }
  }

  release (): void {
    if (this.released) return
    this.released = true
    this.#queue = []
    this.net.budget.give(this.#queuedBytes)
    this.#queuedBytes = 0
    this.notify()
  }
}

