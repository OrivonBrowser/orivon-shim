// What `_http_common` and `_http_server` say of a member they have no value for. The two functions sit apart from those
// modules so that neither module's namespace lists a name Node's does not have.

import { refuseShim, type OrivonShimError } from '../../errors.js'

export function otherHttpCommonMember (prop: string): OrivonShimError {
  return refuseShim(`_http_common.${prop}`, 'unimplemented', `_http_common.${prop} is not a member of Node's _http_common this shim has.`)
}

export function otherHttpServerMember (prop: string): OrivonShimError {
  return refuseShim(`_http_server.${prop}`, 'unimplemented', `_http_server.${prop} is not a member of Node's _http_server this shim has.`)
}
