// What `_http_common` and `_http_server` say of a member they have no value for. The two functions sit apart from those
// modules so that neither module's namespace lists a name Node's does not have.

import { refuseShim, type OrivonShimError } from '../../errors.js'

export function otherHttpCommonMember (prop: string): OrivonShimError {
  return refuseShim(`_http_common.${prop}`, 'not-applicable',
    `_http_common.${prop} is part of Node's llhttp parser: http/ reads messages with a parser of its own that has no HTTPParser callback protocol, ` +
    'so a program that drives a parser itself cannot run here.')
}

export function otherHttpServerMember (prop: string): OrivonShimError {
  return refuseShim(`_http_server.${prop}`, 'unimplemented',
    `_http_server.${prop} is real Node _http_server surface this shim has not implemented: http.createServer and http.Server ` +
    'are built over orivon.net.listen with a connection loop of their own, which cannot be driven as Node\'s connection listener is.')
}
