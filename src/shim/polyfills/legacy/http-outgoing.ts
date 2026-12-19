// `_http_outgoing` module target (module-map.ts): `OutgoingMessage`, `validateHeaderName` and `validateHeaderValue` as
// `http` exports them, the two symbols the message keeps its options under, and Node's `parseUniqueHeadersOption`.

import { OutgoingMessage } from '../../http/outgoing-message.js'
import { validateHeaderName, validateHeaderValue } from '../../http/header-validation.js'
import { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption } from '../../http/outgoing-options.js'

export { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption, validateHeaderName, validateHeaderValue, OutgoingMessage }

export default { kHighWaterMark, kUniqueHeaders, parseUniqueHeadersOption, validateHeaderName, validateHeaderValue, OutgoingMessage }
