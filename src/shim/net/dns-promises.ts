// `dns/promises` module target: the same object net/dns.ts exports as
// `dns.promises`, so `import { lookup } from 'dns/promises'` and
// `require('dns').promises.lookup` are one implementation. A named import is
// each member the object holds; the others are not exported, so a build that
// imports one fails by name.

import { promises } from './dns.js'

export { NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADQUERY, BADNAME, BADFAMILY, BADRESP, CONNREFUSED, TIMEOUT, EOF, FILE, NOMEM, DESTRUCTION, BADSTR, BADFLAGS, NONAME, BADHINTS, NOTINITIALIZED, LOADIPHLPAPI, ADDRGETNETWORKPARAMS, CANCELLED } from './dns-constants.js'

export const lookup = promises.lookup
export const resolve = promises.resolve
export const resolve4 = promises.resolve4
export const resolve6 = promises.resolve6
export const getDefaultResultOrder = promises.getDefaultResultOrder
export const setDefaultResultOrder = promises.setDefaultResultOrder
export default promises
