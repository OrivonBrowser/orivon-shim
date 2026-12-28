// Multicast, broadcast and shared ports of a datagram socket, in a browser whose sockets have them
// (`UdpSocket.joinGroup` and its kin, and the `net.udp.discovery` permission).
//
// Node's calls are synchronous and the browser's are not, so what Node would throw is decided here, from the socket's
// own memberships and from what was read when it bound (the permission, this computer's addresses), and the call to
// the browser follows. The calls go in order, and a datagram sent after one waits for it: a program that names the
// interface before each send gets that interface. A call the browser refuses anyway is told as the socket's 'error'
// where something listens for it, and dropped where nothing does, since Node would have thrown to the caller and
// never raised an error nobody handles.

import type { GroupOptions, UdpSocket } from '../../contracts/handles.js'
import { LIMITS } from '../../contracts/limits.js'
import { sameAddress } from '../bind-scope.js'
import { systemError, toNodeError, type NodeShapedError } from '../node-errors.js'
import { orivonIfAny } from '../orivon-global.js'
import { isGroup, noDiscovery } from './dgram-options.js'
import { isIP } from './isip.js'

/** What a bound socket knows of its reach: whether the permission is held, and this computer's addresses. */
export interface Found {
  readonly held: boolean
  readonly addresses: readonly string[]
}

/** The ports a socket may share with another program (SSDP, WS-Discovery, mDNS, BitTorrent and Syncthing discovery). */
export const DISCOVERY_PORTS: ReadonlySet<number> = new Set([1900, 3702, 5353, 6771, 21027])

/** A socket bound on loopback alone takes part in no group; a permission that cannot be read is left to the browser to judge. */
export async function discoveryOf (handle: UdpSocket): Promise<Found> {
  const orivon = orivonIfAny()
  const loopback = handle.localAddress === '::1' || handle.localAddress.startsWith('127.')
  const [grants, addresses] = await Promise.all([
    (async () => await orivon?.app.grants())().catch(() => undefined),
    (async () => await orivon?.net.localAddresses())().catch(() => undefined)
  ])
  return {
    held: !loopback && (grants === undefined || grants.some((grant) => grant.capability === 'udp.discovery')),
    addresses: (addresses ?? []).map(({ address }) => address)
  }
}

/** Whether a group's datagrams stay on the link whatever their time to live: 224.0.0.0/24, ff01:: and ff02::. */
function linkOnly (group: string): boolean {
  return group.startsWith('224.0.0.') || /^ff[0-9a-f][12]:/i.test(group)
}

/**
 * The time to live a datagram to `group` is sent with: `undefined` for the system's one hop, and no more than the
 * browser sends beyond the link.
 */
export function multicastHops (group: string, ttl: number | undefined): number | undefined {
  if (ttl === undefined || ttl <= 1) return undefined
  return linkOnly(group) ? ttl : Math.min(ttl, LIMITS.maxRoutedMulticastHops)
}

/**
 * The interface the browser is told: `undefined`, which leaves it to the system, for every interface, for loopback,
 * which the browser cannot name, and for an IPv6 zone, which it cannot name either.
 */
function cardOf (address: string | undefined): string | undefined {
  if (address === undefined || address.includes('%')) return undefined
  return ['0.0.0.0', '::', '::1'].some((other) => sameAddress(address, other)) || address.startsWith('127.') ? undefined : address
}

interface Membership {
  readonly group: string
  readonly source: string | undefined
  /** The interface as the program named it, and as the browser was told it. */
  readonly named: string | undefined
  readonly card: string | undefined
}

/** What the socket gives this file. */
export interface MulticastHost {
  readonly udp4: boolean
  handle: () => UdpSocket | null
  /** Runs `call` once the socket is bound, binding it on a port of the system's where it has none, as Node does. */
  whenBound: (call: () => void) => void
  report: (error: Error) => void
}

export class Multicast {
  /** What was read when the socket bound; a socket handed over open has read nothing, and the browser judges. */
  found: Found = { held: true, addresses: [] }
  /** `setMulticastTTL`'s value and `setBroadcast`'s flag. */
  ttl: number | undefined
  broadcast = false
  private joined: Membership[] = []
  /** The calls to the browser under way, or `undefined` when there are none. */
  pending: Promise<void> | undefined

  constructor (private readonly host: MulticastHost) {}

  /** Whether the bound socket's browser has the calls. */
  get bound (): boolean {
    return typeof this.host.handle()?.joinGroup === 'function'
  }

  /** `addMembership` and `addSourceSpecificMembership`. */
  join (syscall: string, group: string, source: string | undefined, named: string | undefined): void {
    if (!isGroup(group) || (source !== undefined && (isIP(source) === 0 || isGroup(source)))) throw systemError('EINVAL', syscall)
    if (this.host.udp4 && isIP(group) === 6) throw systemError('ENOPROTOOPT', syscall)
    if (named !== undefined && !named.includes('%') && isIP(named) === 0) throw systemError('EINVAL', syscall)
    const card = cardOf(named)
    this.assertOurs(card, 'ENODEV', syscall)
    if (this.host.handle() !== null && !this.found.held) throw noDiscovery(syscall)
    if (this.joined.some((one) => one.group === group && one.source === source && one.named === named)) {
      throw systemError(source === undefined ? 'EADDRINUSE' : 'EADDRNOTAVAIL', syscall)
    }
    if (new Set(this.joined.map((one) => `${one.group}|${one.source ?? ''}`)).size >= LIMITS.maxGroupsPerSocket) throw systemError('ENOBUFS', syscall)
    const membership: Membership = { group, source, named, card }
    this.joined.push(membership)
    this.whenBound(syscall, async (handle) => {
      await handle.joinGroup?.(group, optionsOf(card, source))
    }, () => { this.joined = this.joined.filter((one) => one !== membership) })
  }

  /** `dropMembership` and `dropSourceSpecificMembership`: leaves the group once no membership of it is left. */
  leave (syscall: string, group: string, source: string | undefined, named: string | undefined): void {
    const found = this.joined.find((one) => one.group === group && one.source === source && (named === undefined || one.named === named))
    if (found === undefined) throw systemError(source !== undefined || isIP(group) === 0 ? 'EINVAL' : 'EADDRNOTAVAIL', syscall)
    this.joined = this.joined.filter((one) => one !== found)
    const left = this.joined.filter((one) => one.group === group && one.source === source)
    if (left.some((one) => one.card === undefined || one.card === found.card)) return
    const card = left.length === 0 ? undefined : found.card
    // A leave that names no card is every card to the browser, so the cards still held are joined again after it.
    const held = card === undefined ? [...new Set(left.map((one) => one.card))] : []
    this.whenBound(syscall, async (handle) => {
      await handle.leaveGroup?.(group, optionsOf(card, source))
      for (const other of held) await handle.joinGroup?.(group, optionsOf(other, source))
    }, () => {})
  }

  useInterface (address: string): void {
    const card = cardOf(address)
    if (card === undefined || !this.found.held) return
    this.assertOurs(card, 'EADDRNOTAVAIL', 'setMulticastInterface')
    this.whenBound('setMulticastInterface', async (handle) => { await handle.setMulticastInterface?.(card) }, () => {})
  }

  loopback (on: boolean): void {
    if (this.found.held) this.whenBound('setMulticastLoopback', async (handle) => { await handle.setMulticastLoopback?.(on) }, () => {})
  }

  /** `send` once the calls made before it are answered; at once when none is under way. */
  after (send: () => void): void {
    if (this.pending === undefined) send()
    else void this.pending.then(send)
  }

  private assertOurs (card: string | undefined, code: string, syscall: string): void {
    const { addresses } = this.found
    if (card !== undefined && addresses.length > 0 && !addresses.some((own) => sameAddress(own, card))) throw systemError(code, syscall)
  }

  private whenBound (syscall: string, call: (handle: UdpSocket) => Promise<void>, undo: () => void): void {
    const run = (): void => {
      const handle = this.host.handle()
      if (handle === null) return
      const next = (this.pending ?? Promise.resolve()).then(async () => {
        if (typeof handle.joinGroup !== 'function' || !this.found.held) throw noDiscovery(syscall)
        await call(handle)
      }).catch((error: unknown) => {
        undo()
        this.host.report(refusal(error, syscall))
      })
      this.pending = next
      void next.then(() => { if (this.pending === next) this.pending = undefined })
    }
    if (this.host.handle() === null) this.host.whenBound(run)
    else run()
  }
}

function optionsOf (address: string | undefined, source: string | undefined): GroupOptions {
  return { ...(address === undefined ? {} : { address }), ...(source === undefined ? {} : { source }) }
}

/** What the browser answered a call with, as the error Node's call would have thrown. */
function refusal (error: unknown, syscall: string): NodeShapedError {
  const { code, platformCode } = (error ?? {}) as { code?: unknown, platformCode?: unknown }
  if (code === 'denied') return noDiscovery(syscall)
  if (typeof platformCode !== 'string' && (code === 'limit' || code === 'unreachable' || code === 'invalid')) {
    const node = code === 'limit' ? 'ENOBUFS' : code === 'unreachable' ? 'ENODEV' : 'EINVAL'
    return Object.assign(systemError(node, syscall), { orivonCode: code }) as NodeShapedError
  }
  return toNodeError(error, { syscall })
}
