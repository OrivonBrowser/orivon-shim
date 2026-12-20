// `readline` module target (module-map.ts): it loads, so a library that only
// requires it at the top (`read`, which asks for a password on a terminal)
// evaluates; every function names why it refuses. An app has no terminal, and
// line-splitting a stream is a few lines of a caller's own.

import { otherReadlineMember } from './module-refusals.js'
import { nodeModule } from './module-proxy.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/readline.js'

export default nodeModule('readline', {}, otherReadlineMember)
