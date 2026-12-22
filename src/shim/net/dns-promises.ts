// `dns/promises` module target: the same object net/dns.ts exports as
// `dns.promises`, so `import { lookup } from 'dns/promises'` and
// `require('dns').promises.lookup` are one implementation. A named import is
// each member the object holds, which is every member of Node's `dns/promises`.

import { promises } from './dns.js'
import { pinNames } from '../pin-names.js'

export { NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADQUERY, BADNAME, BADFAMILY, BADRESP, CONNREFUSED, TIMEOUT, EOF, FILE, NOMEM, DESTRUCTION, BADSTR, BADFLAGS, NONAME, BADHINTS, NOTINITIALIZED, LOADIPHLPAPI, ADDRGETNETWORKPARAMS, CANCELLED } from './dns-constants.js'

export const lookup = promises.lookup
export const lookupService = promises.lookupService
export const Resolver = promises.Resolver
export const getDefaultResultOrder = promises.getDefaultResultOrder
export const setDefaultResultOrder = promises.setDefaultResultOrder
export const setServers = promises.setServers
export const getServers = promises.getServers
export const resolve = promises.resolve
export const resolve4 = promises.resolve4
export const resolve6 = promises.resolve6
export const resolveAny = promises.resolveAny
export const resolveCaa = promises.resolveCaa
export const resolveCname = promises.resolveCname
export const resolveMx = promises.resolveMx
export const resolveNaptr = promises.resolveNaptr
export const resolveNs = promises.resolveNs
export const resolvePtr = promises.resolvePtr
export const resolveSoa = promises.resolveSoa
export const resolveSrv = promises.resolveSrv
export const resolveTlsa = promises.resolveTlsa
export const resolveTxt = promises.resolveTxt
export const reverse = promises.reverse
// A bundle renames a binding (`lookupPromise`, or `a`), so the lookups and the result order are pinned as Node names them.
export default pinNames(promises, { getDefaultResultOrder: 'getDefaultResultOrder', lookup: 'lookup', setDefaultResultOrder: 'setDefaultResultOrder' })
