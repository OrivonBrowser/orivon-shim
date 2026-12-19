// `vm` module target (module-map.ts): the assembly of the module's parts. Code run in the page's own
// context, as an indirect eval and `new Function` run it, which an app's served CSP admits ('unsafe-eval').
// A context of its own needs a second realm, so every call that makes or enters one refuses by name.

import { nodeModule } from './module-proxy.js'
import { compileFunction } from './vm-function.js'
import { createContext, isContext, runInContext, runInNewContext } from './vm-context.js'
import { runInThisContext, Script } from './vm-script.js'

export { compileFunction, createContext, isContext, runInContext, runInNewContext, runInThisContext, Script }

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/vm.js'

export default nodeModule('vm', { runInThisContext, compileFunction, isContext, Script, createContext, runInContext, runInNewContext })
