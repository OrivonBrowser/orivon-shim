// `dns` module target (module-map.ts), over orivon.net.lookup (d-0030),
// merged since this file's earlier NOT-BUILT header was written. The one
// confirmed caller in the target graph is k-rpc-socket's `_resolveAndQuery`,
// which calls `dns.lookup(host, cb)` -- hostname and callback only, no
// options -- only for a bootstrap peer named by hostname (e.g.
// 'router.bittorrent.com') rather than an IP literal; `net.isIP()`
// (net/isip.ts) is what routes a query there in the first place.
//
// A152's LESSON: a real denial must surface as `err.code === 'denied'`, not
// a generic 'internal' one a ported app cannot branch on -- toNodeError
// (node-errors.ts, already reused by every other capability here)
// already gives 'denied' exactly that treatment, so this file does not
// reinvent it.
//
// d-0031/A193: a lookup denied because only https.connect is held now
// NAMES that reason too, without the broker's own 'denied' reply saying
// anything new -- see describeLookupDenial in dns-broker.ts for how and why.
//
// NO SECOND ROUND TRIP: orivon.net.lookup returns every resolved address
// in resolver order (capability-api.ts's own doc on this). `{ all: true }`
// is that array, filtered by `family` when asked; the default single-result
// shape is its first entry.

import { systemError, toNodeError } from '../node-errors.js'
import { isIP } from './isip.js'
import { refusingProxy } from '../unimplemented.js'
import { refuseShim } from '../errors.js'
import type { LookupAddress } from '../../contracts/handles.js'
import { fromEventLoop } from '../uncaught.js'
import { brokerAddresses } from './dns-broker.js'
import { DNS_CONSTANTS, ERROR_CODES } from './dns-constants.js'
import { getDefaultResultOrder, inOrder, lookupOrder, setDefaultResultOrder } from './dns-order.js'
import type { ResultOrder } from './dns-order.js'
import { resolve, resolve4, resolve4Promise, resolve6, resolve6Promise, resolvePromise } from './dns-resolve.js'

export { ADDRCONFIG, ALL, V4MAPPED, NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADQUERY, BADNAME, BADFAMILY, BADRESP, CONNREFUSED, TIMEOUT, EOF, FILE, NOMEM, DESTRUCTION, BADSTR, BADFLAGS, NONAME, BADHINTS, NOTINITIALIZED, LOADIPHLPAPI, ADDRGETNETWORKPARAMS, CANCELLED } from './dns-constants.js'
export { getDefaultResultOrder, setDefaultResultOrder } from './dns-order.js'
export { resolve, resolve4, resolve6 } from './dns-resolve.js'

/** `hints` is accepted and ignored: the broker's resolver is what answers. `order` and `verbatim` arrange the answers (dns-order.ts). */
export interface LookupOptions {
  family?: number | 'IPv4' | 'IPv6'
  all?: boolean
  hints?: number
  verbatim?: boolean
  order?: string
}

export interface LookupResult { address: string, family: number }

type LookupCallback = (error: Error | null, address: string, family: number) => void
type LookupAllCallback = (error: Error | null, addresses: LookupResult[]) => void

function toNodeFamily (family: LookupAddress['family']): number { return family === 'IPv6' ? 6 : 4 }

function notFoundError (hostname: string): Error & { code: string } {
  return systemError('ENOTFOUND', 'getaddrinfo', { hostname })
}

/** Node's family option: 4, 6, 0, or the 'IPv4'/'IPv6' strings it accepts for backward compatibility. */
function familyNumber (family: LookupOptions['family']): 0 | 4 | 6 {
  if (family === 4 || family === 'IPv4') return 4
  if (family === 6 || family === 'IPv6') return 6
  return 0
}

/** `lookup(host, 6, cb)` and `lookup(host, { family: 6 }, cb)` are the same call in Node. */
function normaliseOptions (options: unknown): LookupOptions {
  if (typeof options === 'number') return { family: options }
  if (typeof options === 'object' && options !== null) return options as LookupOptions
  return {}
}

/** orivon.net.lookup's own resolved order, narrowed to `options.family` when given -- no second round trip either way (this file's own header). */
async function resolveAddresses (hostname: string, options: LookupOptions): Promise<readonly LookupAddress[]> {
  const addresses = await brokerAddresses(hostname, 'getaddrinfo')
  const family = familyNumber(options.family)
  if (family === 0) return addresses
  const wanted: LookupAddress['family'] = family === 6 ? 'IPv6' : 'IPv4'
  return addresses.filter((address) => address.family === wanted)
}

/**
 * Every address a lookup yields, in resolver order. An IP literal is its
 * own answer and 'localhost' is loopback, both without a capability call,
 * as Node's lookup never asks a resolver about a literal either.
 */
async function lookupAll (hostname: string, options: LookupOptions, order: ResultOrder): Promise<LookupResult[]> {
  const literal = isIP(hostname)
  if (literal !== 0) return [{ address: hostname, family: literal }]
  if (hostname.toLowerCase() === 'localhost') {
    return familyNumber(options.family) === 6 ? [{ address: '::1', family: 6 }] : [{ address: '127.0.0.1', family: 4 }]
  }
  let addresses: readonly LookupAddress[]
  try {
    addresses = await resolveAddresses(hostname, options)
  } catch (error) {
    throw toNodeError(error, { syscall: 'getaddrinfo', hostname })
  }
  if (addresses.length === 0) throw notFoundError(hostname)
  return inOrder(addresses, order).map((address) => ({ address: address.address, family: toNodeFamily(address.family) }))
}

/** dns.lookup(hostname[, options], callback) -- `options` an object or a bare family number, as in Node. */
export function lookup (hostname: string, callback: LookupCallback): void
export function lookup (hostname: string, options: number | (LookupOptions & { all?: false }), callback: LookupCallback): void
export function lookup (hostname: string, options: LookupOptions & { all: true }, callback: LookupAllCallback): void
export function lookup (
  hostname: string,
  optionsOrCallback: number | LookupOptions | LookupCallback | LookupAllCallback,
  callback?: LookupCallback | LookupAllCallback
): void {
  const options = normaliseOptions(optionsOrCallback)
  const cb = typeof optionsOrCallback === 'function' ? optionsOrCallback : callback
  if (cb === undefined) return
  const order = lookupOrder(options)
  lookupAll(hostname, options, order).then((results) => {
    fromEventLoop(() => {
      if (options.all === true) { (cb as LookupAllCallback)(null, results); return }
      const picked = results[0] as LookupResult
      ;(cb as LookupCallback)(null, picked.address, picked.family)
    })
  }, (error: unknown) => {
    fromEventLoop(() => {
      if (options.all === true) (cb as LookupAllCallback)(error as Error, []); else (cb as LookupCallback)(error as Error, '', 0)
    })
  })
}

/** dns.promises.lookup(hostname[, options]) -- `options` may also be a bare family number, matching real Node's own overload. A bad `order` or `verbatim` throws at the call, as Node's does, and every other failure rejects. */
export function lookupPromise (hostname: string, options: LookupOptions | number = {}): Promise<LookupResult | LookupResult[]> {
  const opts = normaliseOptions(options)
  const order = lookupOrder(opts)
  return lookupAll(hostname, opts, order).then((results) => opts.all === true ? results : results[0] as LookupResult)
}

function otherDnsPromisesMember (prop: string) {
  return refuseShim(
    `dns.promises.${prop}`, 'unimplemented',
    `dns.promises.${prop} is real Node dns surface this shim has not implemented and has not ` +
    'decided whether it will -- distinct from the members dns.promises holds, which are built. See ' +
    'docs/planning/compatibility-matrix.md Table 3.'
  )
}

/** What `dns.promises` and `dns/promises` hold: `lookup`, the address resolvers, the result order and the error codes (the hint flags are `dns`'s alone, as in Node). */
export const promises = refusingProxy({
  lookup: lookupPromise,
  resolve: resolvePromise,
  resolve4: resolve4Promise,
  resolve6: resolve6Promise,
  getDefaultResultOrder,
  setDefaultResultOrder,
  ...ERROR_CODES
}, otherDnsPromisesMember)

/** Every other dns.* member -- `reverse`, `setServers`, ... -- is real Node dns surface this shim has not implemented and has not decided whether it will (compatibility-matrix.md Table 3), distinct from the members built above. */
export function otherDnsMember (prop: string) {
  return refuseShim(
    `dns.${prop}`, 'unimplemented',
    `dns.${prop} is real Node dns surface this shim has not implemented and has not decided ` +
    'whether it will. See docs/planning/compatibility-matrix.md Table 3.'
  )
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/dns.js'

export default refusingProxy({ lookup, promises, resolve, resolve4, resolve6, getDefaultResultOrder, setDefaultResultOrder, ...DNS_CONSTANTS }, otherDnsMember)
