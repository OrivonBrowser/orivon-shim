// `https` module target (module-map.ts). The same client as http/http.ts, with `https.Agent` (https-agent.ts) making the
// connections: `tls.connect`, port 443, over net/tls.ts's TLSSocket -- the browser makes the TLS connection and hands back
// a plaintext socket. TLS options come from the request and its agent's options, merged as Node merges them, and go to
// net/tls.ts, which honours them or refuses by name as the request's 'error'. The server half is ./https-server.ts, over
// the shim's own TLS on `orivon.net.listen`.

import { createHttpModule } from './client.js'
import { otherHttpMember } from './unsupported.js'
import { Server, createServer } from './https-server.js'
import { HttpsAgent as Agent, httpsGlobalAgent as globalAgent } from './https-agent.js'
import { REFUSED_NAMES } from '../refused-names.generated.js'
import { refusingProxy } from '../unimplemented.js'
import type { Agent as HttpAgent } from './agent.js'
import { pinNames } from '../pin-names.js'

export { Server, createServer, Agent, globalAgent }

const { request, get } = createHttpModule({
  defaultPort: 443,
  protocol: 'https:',
  // Read at each request: a program may assign `https.globalAgent`.
  defaultAgent: () => (moduleExports as unknown as { globalAgent: HttpAgent }).globalAgent
})

// A bundle renames a function or class whose name `http` also declares; Node's names stay.
for (const [exported, name] of [[request, 'request'], [get, 'get'], [createServer, 'createServer'], [Agent, 'Agent']] as const) {
  Object.defineProperty(exported, 'name', { value: name, configurable: true })
}

export { request, get }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/https.js'

// A135: anything else read off this default export names the gap instead of
// reading `undefined` -- see http/unsupported.ts.
// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
const moduleExports = pinNames(refusingProxy({ request, get, Server, createServer, Agent, globalAgent }, otherHttpMember('https'), REFUSED_NAMES.https ?? []), {
  Agent: 'Agent',
  Server: 'Server',
  createServer: 'createServer',
  get: 'get',
  request: 'request'
})
export default moduleExports
