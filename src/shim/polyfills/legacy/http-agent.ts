// `_http_agent` module target (module-map.ts): Node's legacy name for the module that holds `Agent` and `globalAgent`.
// Both are the objects `http` exports, so `require('_http_agent').Agent === require('http').Agent`.

import { Agent, globalAgent } from '../../http/agent.js'

export { Agent, globalAgent }

export default { Agent, globalAgent }
