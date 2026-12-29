// The group and broadcast side of a UDP socket: which card a membership is on, what the browser is asked, and the
// address a datagram to a group comes from. Inside the family a group needs no permission: a membership on the loopback
// card, or of a socket bound to the loopback, asks orivon.net for nothing.

import type { UdpSocket as NetUdp } from '../../../../contracts/handles.js'
import { type IpAddress, isLoopback, isUnspecified, formatAddress } from '../../../wasi-p2/addresses.js'
import { bindOn, groupsOf, speaksIPv6 } from '../browser-members.js'
import { addressFromBytes, loopbackAddress, mapped, sameAddress, unmapped } from './address.js'
import { E, fail, failWith, socketErrno } from './errnos.js'
import type { FamilyNet } from './family.js'
import { type Groups, type Membership, isMulticast } from './groups.js'
import { localAddresses } from './local-addresses.js'
import { cards } from './netif.js'
import type { UdpOutside } from './outside.js'

export interface Change {
  readonly what: 'join' | 'leave' | 'block' | 'unblock'
  readonly group: IpAddress
  readonly source?: IpAddress | undefined
  /** The card, by an address of it or by its index; neither is the one that reaches others. */
  readonly on?: IpAddress | undefined
  readonly index?: number | undefined
}

export interface Bound { readonly local: IpAddress | undefined, readonly outside: UdpOutside | undefined }

const told = new WeakSet<FamilyNet>()

/** Said once: a program that looks for devices on the network would else find none in silence. */
function tell (net: FamilyNet): void {
  if (told.has(net)) return
  told.add(net)
  console.warn('orivon WASIX host: joining a multicast group needs the udp.discovery grant (net.udp.discovery in the manifest) and a browser that offers it, so nothing sent to a group from outside arrives')
}

async function cardOf (net: FamilyNet, change: Change): Promise<{ card: number, on: string | undefined }> {
  const { on, index } = change
  if (on !== undefined && !isUnspecified(on)) {
    if (isLoopback(on)) return { card: 1, on: undefined }
    const found = (await cards(net)).find((card) => card.addresses.some((a) => sameAddress(a.address, on))) ?? fail('NODEV')
    return { card: found.index, on: formatAddress(on) }
  }
  if (index === undefined || index === 0) return { card: 2, on: undefined }
  if (index === 1) return { card: 1, on: undefined }
  const found = (await cards(net)).find((card) => card.index === index) ?? fail('NODEV')
  return { card: found.index, on: formatAddress((found.addresses.find((a) => a.address.tag === change.group.tag) ?? found.addresses[0])!.address) }
}

/** Joins on the socket outside; where it may not, the membership is undone and the join is ENODEV, as before. */
async function joinOutside (net: FamilyNet, groups: Groups, membership: Membership, outside: UdpOutside): Promise<void> {
  try {
    await outside.joinGroup(membership)
  } catch (error) {
    groups.forget(membership)
    // Only a missing member or grant is the developer's to mend; any other refusal is this computer's answer.
    const code = (error as { code?: unknown } | null)?.code
    if (code === 'denied' || code === 'unavailable') tell(net)
    failWith(E.NODEV as number)
  }
}

/** Whether a socket without a port may join, asked of a socket opened for the question and closed. */
async function mayJoin (net: FamilyNet, membership: Membership): Promise<boolean> {
  const orivon = net.net
  if (orivon === undefined) return false
  let handle: NetUdp | undefined
  try {
    const six = membership.group.tag === 'ipv6'
    handle = six ? await bindOn(orivon, 0, 'network', 'ipv6') : await orivon.udpBind({ port: 0, scope: 'network' })
    // A browser without IPv6 opened IPv4, which takes no such group.
    if (six && !speaksIPv6(handle)) return false
    const members = groupsOf(handle)
    if (members === undefined) return false
    const group = formatAddress(membership.group)
    const options = membership.on === undefined ? {} : { address: membership.on }
    await members.joinGroup(group, options)
    await members.leaveGroup(group, options)
    return true
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function changeGroups (net: FamilyNet, groups: Groups, change: Change, bound: Bound): Promise<void> {
  const { what, group, source } = change
  // A mapped address is no group to Linux, and the browser is given no address written that way.
  if (!isMulticast(group) || unmapped(group) !== group) fail('INVAL')
  if (source !== undefined && isMulticast(source)) fail('INVAL')
  const { card, on } = await cardOf(net, change)
  if (what === 'block' || what === 'unblock') {
    groups.block(group, card, source as IpAddress, what === 'block')
    return
  }
  if (what === 'leave') {
    const ended = groups.leave(group, card, source)
    if (ended !== undefined && ended.card !== 1) await bound.outside?.leaveGroup(ended)
    return
  }
  const made = groups.join(group, card, on, source)
  if (made === undefined || card === 1 || (bound.local !== undefined && isLoopback(unmapped(bound.local)))) return
  if (bound.outside !== undefined) return await joinOutside(net, groups, made, bound.outside)
  if (bound.local === undefined && await mayJoin(net, made)) return
  groups.forget(made)
  tell(net)
  fail('NODEV')
}

/** What was joined before the socket had a port is joined as it gets one. */
export async function joinedBeforeBind (net: FamilyNet, groups: Groups, outside: UdpOutside | undefined): Promise<void> {
  if (outside === undefined) return
  for (const membership of [...groups.list()]) {
    if (membership.card !== 1) await joinOutside(net, groups, membership, outside).catch(() => {})
  }
}

/** 255.255.255.255, the loopback's, or the last address of one of this computer's IPv4 networks, taken to be of 24 bits. */
export async function broadcastsTo (net: FamilyNet, to: IpAddress): Promise<boolean> {
  const real = unmapped(to)
  if (real.tag !== 'ipv4' || real.val[3] !== 255) return false
  const [a, b, c] = real.val
  if (a === 255 && b === 255 && c === 255) return true
  if (a === 127) return b === 255 && c === 255
  return (await localAddresses(net)).some(({ address }) => address.tag === 'ipv4' && address.val[0] === a && address.val[1] === b && address.val[2] === c)
}

export interface Source {
  readonly from: IpAddress
  /** The address of the card `IP_MULTICAST_IF` names, where it names one. */
  readonly card: string | undefined
  readonly loopback: boolean
  /** The card's index as netif.ts numbers the two; unknown where the browser tells no address of this computer. */
  readonly index: number | undefined
  /** This computer's addresses, any of which the copy that comes back may be from. */
  readonly own: readonly IpAddress[]
}

/** The address a datagram to `to` leaves from: that of the card IP_MULTICAST_IF or IPV6_MULTICAST_IF (an index) chose, the socket's own, else the card that reaches others. */
export async function sourceOf (net: FamilyNet, chosen: number | Uint8Array | undefined, local: IpAddress, to: IpAddress): Promise<Source> {
  const own = (await localAddresses(net)).map(({ address }) => address)
  const named = chosen instanceof Uint8Array && chosen.length >= 4 ? addressFromBytes(4, chosen) : undefined
  const byLoopback = chosen === 1 && to.tag === 'ipv6'
  let from = byLoopback ? loopbackAddress(6) : named !== undefined && !isUnspecified(named) ? named : isUnspecified(local) || isMulticast(local) ? undefined : local
  from ??= own.find((address) => address.tag === unmapped(to).tag && !isLoopback(address)) ?? loopbackAddress(to.tag === 'ipv4' ? 4 : 6)
  const loopback = isLoopback(unmapped(from)) && (byLoopback || named !== undefined || isLoopback(local))
  const card = from === named && unmapped(to).tag === 'ipv4' ? formatAddress(from) : undefined
  return { from: to.tag === 'ipv6' ? mapped(from) : from, card, loopback, index: loopback ? 1 : isLoopback(unmapped(from)) ? undefined : 2, own }
}
