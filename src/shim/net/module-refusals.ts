// What `net`, `dns` and `tls` answer for a member of Node's module that this shim does not build: the refusal each default
// export names it with, and each generated file of stand-ins (generated/<module>.ts) throws. They live here, not in the
// module, so that the module's namespace holds Node's names alone.

import { refuseShim, type OrivonShimError } from '../errors.js'

/** A135: every OTHER net member -- `_setSimultaneousAccepts`, ... -- is real Node net surface this shim has not implemented and has not decided whether it will (compatibility-matrix.md Table 3). `connect`/`createServer`/`Socket`/`Server` are the decided, built surface; this is everything else. */
export function otherNetMember (prop: string): OrivonShimError {
  return refuseShim(
    `net.${prop}`, 'unimplemented',
    `net.${prop} is real Node net surface this shim has not implemented and has not decided ` +
    'whether it will. See docs/planning/compatibility-matrix.md Table 3.'
  )
}

/** A name `dns` does not hold: Node's own `dns` has no such member either, so a read of it is named, as every unknown member of a built module is. */
export function otherDnsMember (prop: string): OrivonShimError {
  return refuseShim(
    `dns.${prop}`, 'unimplemented',
    `dns.${prop} is not a member of Node's dns: the module holds every member Node's does, and this name is none of them.`
  )
}

/** Every `tls` member Node has and this shim does not build. */
export function otherTlsMember (prop: string): OrivonShimError {
  return refuseShim(`tls.${prop}`, 'unimplemented',
    `tls.${prop} is real Node tls surface this shim has not implemented; tls.connect, TLSSocket and ` +
    'checkServerIdentity are built over orivon.net.connectSecure and the shim\'s own TLS, and tls.createServer and ' +
    'tls.Server over that TLS and orivon.net.listen. See docs/planning/compatibility-matrix.md Table 3.')
}
