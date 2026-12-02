// One error for the http/https members this shim does not build, shared by
// http/http.ts and http/https.ts so both name the same reason the same way
// rather than drifting into two slightly different messages for one gap.

import { type OrivonShimError, refuseShim } from '../errors.js'

/**
 * A135: every OTHER http/https member (`setMaxIdleHTTPParsers`, `WebSocket`, ...)
 * names the gap on the default export -- the shape a bundled CJS
 * `require('http'|'https')` resolves to -- instead of reading `undefined`.
 * Shared by http/http.ts and http/https.ts so both name it the same way.
 */
export function otherHttpMember (moduleName: 'http' | 'https') {
  return (prop: string): OrivonShimError => refuseShim(
    `${moduleName}.${prop}`, 'unimplemented',
    `${moduleName}.${prop} is real Node ${moduleName} surface this shim has not implemented -- ` +
    `this module builds ${moduleName === 'http' ? 'the client (request()/get(), Agent, globalAgent) and the server (createServer, Server, ServerResponse)' : 'the client (request()/get(), Agent, globalAgent) and the server (createServer, Server)'} only ` +
    `(docs/planning/compatibility-matrix.md Table 3).`
  )
}
