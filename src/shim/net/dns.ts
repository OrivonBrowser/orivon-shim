// `dns` module target (module-map.ts): `lookup` over orivon.net.lookup (dns-lookup.ts, d-0030), the resolver and its
// calls over a DNS client in the shim (dns-resolver.ts), the result order and the constants. The confirmed caller of
// `lookup` in the target graph is k-rpc-socket's `_resolveAndQuery`. `lookup` lives in its own file so that dgram, whose
// sends resolve a name with it, and the resolver, whose client sends over dgram, do not import each other.

import { refusingProxy } from '../unimplemented.js'
import { pinNames } from '../pin-names.js'
import { refuseShim } from '../errors.js'
import { DNS_CONSTANTS, ERROR_CODES } from './dns-constants.js'
import { getDefaultResultOrder, setDefaultResultOrder } from './dns-order.js'
import { lookup, lookupPromise } from './dns-lookup.js'
import { PromisesResolver, Resolver, callbackMembers, lookupService, lookupServicePromise, promiseMembers, promisesSetServers, setServers } from './dns-resolver.js'

export { ADDRCONFIG, ALL, V4MAPPED, NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADQUERY, BADNAME, BADFAMILY, BADRESP, CONNREFUSED, TIMEOUT, EOF, FILE, NOMEM, DESTRUCTION, BADSTR, BADFLAGS, NONAME, BADHINTS, NOTINITIALIZED, LOADIPHLPAPI, ADDRGETNETWORKPARAMS, CANCELLED } from './dns-constants.js'
export { getDefaultResultOrder, setDefaultResultOrder } from './dns-order.js'
export { Resolver, lookupService, setServers } from './dns-resolver.js'
export { lookup, lookupPromise } from './dns-lookup.js'
export type { LookupOptions, LookupResult } from './dns-lookup.js'

/** The module's own `getServers`, `resolve`, `resolve4`, ..., `reverse`: each is the call of a resolver made on the default resolver, which has no server until `setServers`. */
export const { getServers, resolve, resolve4, resolve6, resolveAny, resolveCaa, resolveCname, resolveMx, resolveNaptr, resolveNs, resolvePtr, resolveSoa, resolveSrv, resolveTlsa, resolveTxt, reverse } = callbackMembers

function otherDnsPromisesMember (prop: string) {
  return refuseShim(
    `dns.promises.${prop}`, 'unimplemented',
    `dns.promises.${prop} is not a member of Node's dns.promises: the module holds every member Node's does, and ` +
    'this name is none of them.'
  )
}

/** What `dns.promises` and `dns/promises` hold: every member of Node's, the lookups, the resolver and its calls, the result order and the error codes (the hint flags are `dns`'s alone, as in Node). */
export const promises = refusingProxy({
  lookup: lookupPromise,
  lookupService: lookupServicePromise,
  Resolver: PromisesResolver,
  getDefaultResultOrder,
  setDefaultResultOrder,
  setServers: promisesSetServers,
  ...ERROR_CODES,
  ...promiseMembers
}, otherDnsPromisesMember)

/** A name `dns` does not hold: Node's own `dns` has no such member either, so a read of it is named, as every unknown member of a built module is. */
export function otherDnsMember (prop: string) {
  return refuseShim(
    `dns.${prop}`, 'unimplemented',
    `dns.${prop} is not a member of Node's dns: the module holds every member Node's does, and this name is none of them.`
  )
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/dns.js'

// A bundle renames a binding (`lookupPromise`, or `a`), so the lookups and the result order are pinned as Node names them.
export default pinNames(
  refusingProxy({ lookup, lookupService, Resolver, promises, getDefaultResultOrder, setDefaultResultOrder, setServers, ...DNS_CONSTANTS, ...callbackMembers }, otherDnsMember),
  {
    getDefaultResultOrder: 'getDefaultResultOrder',
    lookup: 'lookup',
    'promises.getDefaultResultOrder': 'getDefaultResultOrder',
    'promises.lookup': 'lookup',
    'promises.setDefaultResultOrder': 'setDefaultResultOrder',
    setDefaultResultOrder: 'setDefaultResultOrder'
  }
)
