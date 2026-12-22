// `_http_outgoing` module target (module-map.ts): `OutgoingMessage`, `validateHeaderName` and `validateHeaderValue` as
// `http` exports them, the two symbols the message keeps its options under, and Node's `parseUniqueHeadersOption`.

import { OutgoingMessage } from '../../http/outgoing-message.js'
import { validateHeaderName, validateHeaderValue } from '../../http/header-validation.js'
import { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption } from '../../http/outgoing-options.js'
import { pinNames } from '../../pin-names.js'

export { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption, validateHeaderName, validateHeaderValue, OutgoingMessage }

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames({ kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption, validateHeaderName, validateHeaderValue, OutgoingMessage }, {
  OutgoingMessage: 'OutgoingMessage',
  parseUniqueHeadersOption: 'parseUniqueHeadersOption',
  validateHeaderName: 'validateHeaderName',
  validateHeaderValue: 'validateHeaderValue'
})
