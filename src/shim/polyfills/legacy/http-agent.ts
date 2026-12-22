// `_http_agent` module target (module-map.ts): Node's legacy name for the module that holds `Agent` and `globalAgent`.
// Both are the objects `http` exports, so `require('_http_agent').Agent === require('http').Agent`.

import { Agent, globalAgent } from '../../http/agent.js'
import { pinNames } from '../../pin-names.js'

export { Agent, globalAgent }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ Agent, globalAgent }, {
  Agent: 'Agent'
})
