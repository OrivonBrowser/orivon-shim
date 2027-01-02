// The one place the kernel meets what only a newer browser offers over orivon.*. Each member is found out once; without
// it the kernel does as it did before. The types here are copied from the draft of the members and are provisional.

import type { Datagram, LookupAddress, TcpServer, TcpSocket, UdpSocket } from '../../../contracts/handles.js'
import type { SocketNet } from '../../wasi-p2/addresses.js'
import { type IpAddress, formatAddress, isUnspecified } from '../../wasi-p2/addresses.js'
import type { StoreFs } from '../../fs/link-store.js'
import { isPickedPath } from '../../worker/picked-client.js'

export type IpFamily = 'ipv4' | 'ipv6' | 'both'

/** What a listing with `kinds: true` answers for a name. Neither flag: a socket, a device, or a link that leads nowhere. */
export interface DirectoryEntry { readonly name: string, readonly isFile: boolean, readonly isDirectory: boolean }

interface FamilyOptions { readonly port: number, readonly scope: 'local' | 'network', readonly family?: IpFamily }
type Listen = (opts: FamilyOptions) => Promise<TcpServer>
type Bind = (opts: FamilyOptions) => Promise<UdpSocket>

/** Which versions a socket of `family` bound at `address` speaks: `::` takes both unless V6ONLY, as on Linux. */
export function ipFamily (address: IpAddress, onlyV6: boolean): IpFamily {
  if (address.tag === 'ipv4') return 'ipv4'
  if (address.val.slice(0, 5).every((group) => group === 0) && address.val[5] === 0xffff) return 'ipv4'
  return isUnspecified(address) && !onlyV6 ? 'both' : 'ipv6'
}

export const speaksIPv6 = (handle: { readonly localAddress: string }): boolean => handle.localAddress.includes(':')

/** What the probe heard: an IPv6 address, an IPv4 one in its place, that the computer has no IPv6, or another refusal. */
type Probed = 'six' | 'ignored' | 'absent' | 'refused'

const families = new WeakMap<object, Map<'tcp' | 'udp', Promise<Probed>>>()

async function probeIPv6 (net: SocketNet, protocol: 'tcp' | 'udp'): Promise<Probed> {
  let known = families.get(net)
  if (known === undefined) families.set(net, known = new Map())
  let answer = known.get(protocol)
  if (answer === undefined) {
    const opts: FamilyOptions = { port: 0, scope: 'local', family: 'ipv6' }
    const open = async (): Promise<TcpServer | UdpSocket> => await (protocol === 'tcp' ? (net.listen as unknown as Listen)(opts) : (net.udpBind as unknown as Bind)(opts))
    answer = open().then(async (handle) => {
      const six = speaksIPv6(handle)
      await handle.close().catch(() => {})
      return six ? 'six' : 'ignored'
    }, (error: unknown) => noIPv6(error) === undefined ? 'refused' : 'absent')
    known.set(protocol, answer)
  }
  return await answer
}

/**
 * Whether the browser opens IPv6 at all, asked with one throwaway socket: an older one ignores `family` and answers an
 * IPv4 address. A rejection says the computer has none, or the site may not ask, and the real call then says which.
 */
export async function takesFamily (net: SocketNet, protocol: 'tcp' | 'udp'): Promise<boolean> {
  return await probeIPv6(net, protocol) !== 'ignored'
}

/** Whether the computer is known to have no IPv6, `::1` among it. A site that may not ask is not told. */
export async function lacksIPv6 (net: SocketNet): Promise<boolean> {
  return await probeIPv6(net, 'tcp') === 'absent'
}

/** `family` is left out where it is the default, so an IPv4 socket is opened exactly as before. */
const withFamily = (port: number, scope: 'local' | 'network', family: IpFamily): FamilyOptions =>
  family === 'ipv4' ? { port, scope } : { port, scope, family }

export async function listenOn (net: SocketNet, port: number, scope: 'local' | 'network', family: IpFamily, more: object = {}): Promise<TcpServer> {
  return await (net.listen as unknown as Listen)({ ...withFamily(port, scope, family), ...more })
}

export async function bindOn (net: SocketNet, port: number, scope: 'local' | 'network', family: IpFamily, more: object = {}): Promise<UdpSocket> {
  return await (net.udpBind as unknown as Bind)({ ...withFamily(port, scope, family), ...more })
}

/** The errno Linux gives where the computer has no IPv6 to put an IPv6-only socket on, or undefined for another failure. */
export function noIPv6 (error: unknown): 'AFNOSUPPORT' | 'ADDRNOTAVAIL' | undefined {
  const { code, platformCode } = typeof error === 'object' && error !== null ? error as { code?: unknown, platformCode?: unknown } : {}
  if (code !== 'unreachable') return undefined
  return platformCode === 'EAFNOSUPPORT' ? 'AFNOSUPPORT' : 'ADDRNOTAVAIL'
}

/** Whether this socket applies `Datagram.ttl`. */
export const appliesTtl = (handle: object): boolean => (handle as { datagramTtl?: unknown }).datagramTtl === true

/** A method the page's orivon does not have, which a Worker's orivon reports as an error. */
const lacks = (error: unknown): boolean => String((error as { message?: unknown } | null)?.message).includes('has no method')

/** The computer's own addresses, or undefined where the browser does not list them. Throws what it refuses. */
export async function ownAddresses (net: unknown): Promise<readonly LookupAddress[] | undefined> {
  const source = net as { readonly localAddresses?: () => Promise<readonly LookupAddress[]> } | undefined
  if (source?.localAddresses === undefined) return undefined
  try {
    return await source.localAddresses()
  } catch (error) {
    // A Worker's orivon.net answers every name, so one the page lacks fails with none of orivon's codes.
    if (lacks(error) || (error as { code?: unknown } | null)?.code === undefined) return undefined
    throw error
  }
}

type Rmdir = (path: string) => Promise<void>
const noRmdir = new WeakSet<object>()

/** Removes an empty folder of the app's in one step; `fs` takes the program's names, as `listKinds`' does. False where the browser cannot, and nothing has happened then. */
export async function removeFolder (fs: StoreFs, key: string): Promise<boolean> {
  const rmdir = (fs as unknown as { readonly rmdir?: Rmdir }).rmdir
  if (typeof rmdir !== 'function' || noRmdir.has(fs) || isPickedPath(key)) return false
  try {
    await rmdir.call(fs, key)
    return true
  } catch (error) {
    if (!lacks(error)) throw error
    noRmdir.add(fs)
    return false
  }
}

/** The names in a folder with what each is, or the names alone where the browser ignores the option. */
export async function listKinds (fs: StoreFs, key: string): Promise<{ readonly names: readonly string[], readonly kinds?: ReadonlyMap<string, DirectoryEntry> }> {
  const readdir = (fs as unknown as { readonly readdir: (path: string, opts: { kinds: true }) => Promise<ReadonlyArray<string | DirectoryEntry>> }).readdir
  const found = await readdir.call(fs, key, { kinds: true })
  const kinds = new Map<string, DirectoryEntry>()
  const names = found.map((entry) => {
    if (typeof entry === 'string') return entry
    const { name, isFile, isDirectory } = entry
    kinds.set(name, { name, isFile, isDirectory })
    return name
  })
  return kinds.size === 0 && found.length > 0 ? { names } : { names, kinds }
}

/** A grant of kind `udp.discovery` lets these succeed; without it the call rejects `denied`. */
export interface GroupMembers {
  joinGroup: (group: string, options?: { readonly address?: string }) => Promise<void>
  leaveGroup: (group: string, options?: { readonly address?: string }) => Promise<void>
  /** The card datagrams to a group leave on from now, by an address of it. */
  setMulticastInterface?: (address: string) => Promise<void>
  /** Whether this computer's other programs hear what is sent to a group; they do until it is set. */
  setMulticastLoopback?: (on: boolean) => Promise<void>
}

export function groupsOf (handle: UdpSocket): GroupMembers | undefined {
  const members = handle as unknown as Partial<GroupMembers>
  if (members.joinGroup === undefined || members.leaveGroup === undefined) return undefined
  return members as GroupMembers
}

/**
 * A datagram socket the computer knows the peer of, which alone is told of a closed port: a refusal whose `platformCode`
 * is `ECONNREFUSED`, for a datagram that was sent. A datagram for another address still leaves.
 */
export interface PeerMembers {
  connect: (peer: { readonly address: string, readonly port: number }) => Promise<void>
  disconnect: () => Promise<void>
}

export function peersOf (handle: UdpSocket): PeerMembers | undefined {
  const members = handle as unknown as Partial<PeerMembers>
  return typeof members.connect === 'function' && typeof members.disconnect === 'function' ? members as PeerMembers : undefined
}

/** `address` on `listen` and `udpBind`. */
export const bindPlace = (address: IpAddress): { readonly address?: string } =>
  isUnspecified(address) ? {} : { address: formatAddress(address) }

/** `reuseAddress`, for ports others share (5353, 1900). A system may refuse it, so the caller binds without it then. */
export const sharedPort = (reuse: boolean, port: number): { readonly reuseAddress?: true } =>
  reuse && port !== 0 ? { reuseAddress: true } : {}

/**
 * Ends a connection with a reset: `TcpSocket.reset` where there is one, whose promise the caller closes the handle
 * after; else an aborted writer, as before, and nothing to wait for.
 */
export function resetConnection (handle: TcpSocket, writer?: WritableStreamDefaultWriter<Uint8Array>): Promise<void> | undefined {
  const reset = (handle as unknown as { readonly reset?: () => Promise<void> }).reset
  if (reset !== undefined) return reset().catch(() => {})
  ;(writer ?? handle.writable).abort(Object.assign(new Error('reset'), { code: 'reset' })).catch(() => {})
  return undefined
}

/** A DNS answer in its wire form, or `undefined` where there is none to give. */
export type DnsQuery = (name: string, type: number) => Promise<Uint8Array | undefined>

/** One record as `orivon.net.resolve` answers it: `data` is the RDATA with every name in it written out. */
export interface DnsRecord { readonly name: string, readonly type: number, readonly ttl: number, readonly data: Uint8Array }
type Resolve = (opts: { readonly hostname: string, readonly type: number }) => Promise<readonly DnsRecord[]>

const resolveOf = (net: SocketNet | undefined): Resolve | undefined => {
  const member = (net as { readonly resolve?: Resolve } | undefined)?.resolve
  return typeof member === 'function' ? member : undefined
}

export const hasResolver = (net: SocketNet | undefined): boolean => resolveOf(net) !== undefined

/** A name as DNS text writes it (`\.`, `\\` and `\DDD` for a byte) as its labels on the wire. */
function wireName (name: string): number[] {
  const out: number[] = []
  let label: number[] = []
  const end = (): void => {
    if (label.length > 0) out.push(Math.min(label.length, 63), ...label.slice(0, 63))
    label = []
  }
  for (let i = 0; i < name.length; i++) {
    const escaped = name[i] === '\\' ? /^\\(\d{3}|.)/.exec(name.slice(i))?.[1] : undefined
    if (escaped !== undefined) {
      label.push(escaped.length === 3 ? Number(escaped) & 0xff : escaped.charCodeAt(0) & 0xff)
      i += escaped.length
    } else if (name[i] === '.') {
      end()
    } else {
      label.push(name.charCodeAt(i) & 0xff)
    }
  }
  end()
  return [...out, 0]
}

const word = (value: number): number[] => [(value >>> 8) & 0xff, value & 0xff]

/**
 * The message a name server would have sent for this answer, which holds the answer section alone: `undefined` where it
 * is past what one message holds. `rcode` 3 is a name that does not exist; no record is a name without that type.
 */
export function dnsMessage (hostname: string, type: number, records: readonly DnsRecord[], rcode = 0): Uint8Array | undefined {
  const out = [0, 0, 0x81, 0x80 | rcode, 0, 1, ...word(records.length), 0, 0, 0, 0, ...wireName(hostname), ...word(type), 0, 1]
  for (const record of records) {
    out.push(...wireName(record.name), ...word(record.type), 0, 1, ...word(Math.floor(record.ttl / 65536)), ...word(record.ttl),
      ...word(record.data.length))
    for (const byte of record.data) out.push(byte)
    if (out.length > 0xffff) return undefined
  }
  return Uint8Array.from(out)
}

const sources = new WeakMap<SocketNet, Promise<DnsQuery | undefined>>()

/**
 * The resolver of `orivon.net.resolve`, or `undefined` where the browser lacks it. A Worker's `orivon.net` answers every
 * name with a call to the page, so whether the page has it is known from one question: an error without an orivon code
 * means not.
 */
export async function dnsSource (net: SocketNet | undefined): Promise<DnsQuery | undefined> {
  const resolve = resolveOf(net)
  if (net === undefined || resolve === undefined) return undefined
  let found = sources.get(net)
  if (found === undefined) {
    const ask = async (hostname: string, type: number): Promise<readonly DnsRecord[]> => await Reflect.apply(resolve, net, [{ hostname, type }])
    const query: DnsQuery = async (name, type) => {
      const hostname = name === '' ? '.' : name
      try {
        return dnsMessage(hostname, type, await ask(hostname, type))
      } catch (error) {
        if ((error as { platformCode?: unknown } | null)?.platformCode === 'ENOTFOUND') return dnsMessage(hostname, type, [], 3)
        throw error
      }
    }
    found = ask('localhost', 1).then(() => query, (error: unknown) => typeof (error as { code?: unknown } | null)?.code === 'string' ? query : undefined)
    sources.set(net, found)
  }
  return await found
}

/** A datagram with a hop limit, which the contracts copy here does not have. */
export type Outgoing = Datagram & { readonly ttl?: number }
