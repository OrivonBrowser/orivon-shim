// `_http_client` module target (module-map.ts): Node's legacy name for the module that holds `ClientRequest`, the class
// `http` exports.

import { ClientRequest } from '../../http/client.js'
import { pinNames } from '../../pin-names.js'

export { ClientRequest }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ ClientRequest }, {
  ClientRequest: 'ClientRequest'
})
