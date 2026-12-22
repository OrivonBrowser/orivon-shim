// `vm` module target (module-map.ts): the assembly of the module's parts. Code strings run in the page's own realm,
// as an indirect eval and `new Function` run them, which an app's served CSP admits ('unsafe-eval'); a context
// (`createContext`) is a scope in front of that realm, not a second one: vm-context.ts says what that is and is not.

import { pinNames } from '../pin-names.js'
import { nodeModule } from './module-proxy.js'
import { contextRecordOf, createContext, isContext } from './vm-context.js'
import { constants } from './vm-constants.js'
import { compileFunction } from './vm-function.js'
import { measureMemory } from './vm-memory.js'
import { registerContextLookup } from './vm-registry.js'
import { createScript, runInContext, runInNewContext, runInThisContext, Script } from './vm-script.js'

export { compileFunction, createContext, createScript, isContext, runInContext, runInNewContext, runInThisContext, Script }
export { constants }
export { measureMemory }

// A bundle renames a function that shares its name with one of the app's, so each export is pinned as Node names it.
pinNames({ compileFunction, createContext, createScript, isContext, measureMemory, runInContext, runInNewContext, runInThisContext, Script }, {
  Script: 'Script',
  compileFunction: 'compileFunction',
  createContext: 'createContext',
  createScript: 'createScript',
  isContext: 'isContext',
  measureMemory: 'measureMemory',
  runInContext: 'runInContext',
  runInNewContext: 'runInNewContext',
  runInThisContext: 'runInThisContext'
})

// `worker_threads.moveMessagePortToContext` asks which objects are contexts without importing the engine (vm-registry.ts).
registerContextLookup(contextRecordOf)

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/vm.js'

export default nodeModule('vm', {
  runInThisContext, compileFunction, isContext, Script, createContext, createScript, runInContext, runInNewContext,
  measureMemory,
  constants
})
