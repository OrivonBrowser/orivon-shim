// `sys` module target (module-map.ts): Node's deprecated name for `util`, the same object (`require('sys') === require('util')`)
// with each member as a named export. Node prints DEP0025 as the module loads; this one is evaluated as an app loads,
// whoever asks for it, so it prints nothing.

import util from './util.js'

export * from './util.js'

export default util
