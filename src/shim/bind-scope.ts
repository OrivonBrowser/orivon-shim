// What a Node or WASI program's bind address asks `orivon.net.listen` and
// `udpBind` for (ADR-0034), shared by the `net`, `dgram` and `wasi:sockets`
// shims so all three answer the same way.
import type { BindScope, IpFamily } from '../contracts/index.js'
import { orivonIfAny } from './orivon-global.js'
import { addressesMatch, parseIPv4, parseIPv6, type Address } from './net/ip-address.js'
import { isIP } from './net/isip.js'

/** Node's own spellings of the loopback interface; the broker's `'local'` binds `127.0.0.1`. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1'])

/** Every spelling of "every interface"; the broker's `'network'`. */
const ANY_INTERFACE_HOSTS: ReadonlySet<string> = new Set(['0.0.0.0', '::', '::0', '0000:0000:0000:0000:0000:0000:0000:0000'])

/**
 * The scope a Node `host` argument asks for, or `undefined` for one that names
 * neither loopback nor every interface (`bindTarget` reads those). No host is Node's own default, every interface, so it
 * asks for `'network'`: what the app would get outside Orivon.
 */
export function scopeForHost (host: string | undefined): BindScope | undefined {
  if (host === undefined) return 'network'
  const name = host.toLowerCase()
  if (LOOPBACK_HOSTS.has(name)) return 'local'
  if (ANY_INTERFACE_HOSTS.has(name)) return 'network'
  return undefined
}

/**
 * Whether the browser may honour a chosen address, an outgoing port and a shared port: the options cannot be asked
 * about, so this reads `orivon.app.undeclaredResources`, which came with them. In a Worker every name answers, so
 * what was opened is read back (`openBound`).
 */
export function chosenEndpoints (): boolean {
  return orivonIfAny()?.app?.undeclaredResources !== undefined
}

/** Where a listen or a bind opens: the scope, and the one address in it when the app chose one. */
export interface BindTarget {
  readonly scope: BindScope
  readonly address?: string
}

/** `text` as an address, an IPv4 one written `::ffff:` read as IPv4. */
function addressOf (text: string): Address | undefined {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text)?.[1]
  const plain = mapped ?? text
  return isIP(plain) === 4 ? parseIPv4(plain) : isIP(plain) === 6 ? parseIPv6(plain) : undefined
}

/** Whether two address literals name one address. */
export function sameAddress (one: string, other: string): boolean {
  const a = addressOf(one)
  const b = addressOf(other)
  return a !== undefined && b !== undefined && addressesMatch(a, b)
}

/**
 * The scope and address a `host` asks for, or `undefined` for one that cannot be opened: a name, an address with a
 * zone, and in a browser without chosen addresses anything but loopback and every interface.
 */
export function bindTarget (host: string | undefined): BindTarget | undefined {
  const scope = scopeForHost(host)
  if (scope !== undefined) return { scope }
  if (host === undefined || host.includes('%') || isIP(host) === 0 || !chosenEndpoints()) return undefined
  if (sameAddress(host, '::1')) return { scope: 'local' }
  return { scope: /^127\./.test(host) ? 'local' : 'network', address: host }
}

/**
 * Opens a listener or socket at `target`. A chosen address is asked for as it is, never narrowed, and what was opened
 * is read back: a browser that ignored the option opened the scope's own, which is closed again and reported as an
 * address this computer does not have.
 */
export async function openBound<T extends { readonly localAddress: string, close: () => Promise<void> }> (
  open: (scope: BindScope, chosen: { address?: string }) => Promise<T>, target: BindTarget
): Promise<T> {
  const { scope, address } = target
  if (address === undefined) return await openAtScope(async (at) => await open(at, {}), scope)
  const opened = await open(scope, { address })
  if (sameAddress(opened.localAddress, address)) return opened
  await opened.close().catch(() => {})
  throw Object.assign(new Error('the browser opened another address'), { name: 'OrivonError', code: 'unreachable', platformCode: 'EADDRNOTAVAIL' })
}

/**
 * Whether the browser opens IPv6 listeners and sockets (`family`). An option cannot be asked about, so this reads
 * `orivon.net.localAddresses`, which came with it. A browser without it opens IPv4 and is asked nothing new.
 */
export function ipFamilies (): boolean {
  return typeof orivonIfAny()?.net?.localAddresses === 'function'
}

/**
 * The IP versions Node opens for a `listen` on `host`: with none, or `::`, both on one port unless `ipv6Only`; `::1`
 * IPv6 alone; any other host IPv4.
 */
export function familyForHost (host: string | undefined, ipv6Only: boolean): IpFamily {
  const name = host?.toLowerCase()
  if (name === '::1') return 'ipv6'
  if (name === undefined || (ANY_INTERFACE_HOSTS.has(name) && name !== '0.0.0.0')) return ipv6Only ? 'ipv6' : 'both'
  return 'ipv4'
}

/** The `family` to send for a `listen` on `host`: nothing for IPv4, the default, or in a browser without the option. */
export function familyOption (host: string | undefined, ipv6Only: boolean): { family?: IpFamily } {
  const family = familyForHost(host, ipv6Only)
  return family === 'ipv4' || !ipFamilies() ? {} : { family }
}

/** An IPv4 address as Node reports it on a listener or socket of both versions: `::ffff:a.b.c.d`. */
export function mappedIpv4 (address: string): string {
  return /^\d+\.\d+\.\d+\.\d+$/.test(address) ? `::ffff:${address}` : address
}

/**
 * Opens a listener or socket at `wanted`. A `'network'` ask the broker
 * refuses as `'denied'` is asked again as `'local'`, so an app holding only
 * the local grant still runs, on the narrower interface it can be given; the
 * caller reads the address it actually got from the handle. Every other
 * failure, and a `'local'` ask that is refused, is the caller's to report.
 * The fallback only ever narrows.
 */
export async function openAtScope<T> (open: (scope: BindScope) => Promise<T>, wanted: BindScope): Promise<T> {
  if (wanted === 'local') return await open('local')
  try {
    return await open('network')
  } catch (error) {
    if (typeof error !== 'object' || error === null || (error as { code?: unknown }).code !== 'denied') throw error
    return await open('local')
  }
}
