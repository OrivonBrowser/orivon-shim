// `timers` module target (module-map.ts): the page's own timer functions,
// read at call time so the preload-installed setImmediate is found even when
// this module loads first. `promises` is timers/promises.

import { pinNames } from '../pin-names.js'
import { nodeModule } from './module-proxy.js'
import promises from './timers-promises.js'

type TimerName = 'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'setImmediate' | 'clearImmediate'

function current<Name extends TimerName> (name: Name): (typeof globalThis)[Name] {
  const forward = (...args: unknown[]): unknown => (globalThis[name] as (...forwarded: unknown[]) => unknown)(...args)
  return forward as unknown as (typeof globalThis)[Name]
}

export const setTimeout = current('setTimeout')
export const clearTimeout = current('clearTimeout')
export const setInterval = current('setInterval')
export const clearInterval = current('clearInterval')
export const setImmediate = current('setImmediate')
export const clearImmediate = current('clearImmediate')
export { promises }

// `util.promisify` of the module's own two answers the `timers/promises` functions, through a getter as Node's does.
for (const [timer, value] of [[setTimeout, promises.setTimeout], [setImmediate, promises.setImmediate]] as const) {
  // orivon:locked-global -- `timer` is this module's own wrapper, no page global
  Object.defineProperty(timer, Symbol.for('nodejs.util.promisify.custom'), { get: () => value, enumerable: true, configurable: false })
}

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/timers.js'

// A bundle renames bindings, so the forwarders carry Node's names as strings; `promises` pins its own in timers-promises.ts.
export default pinNames(nodeModule('timers', { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate, promises }), {
  clearImmediate: 'clearImmediate',
  clearInterval: 'clearInterval',
  clearTimeout: 'clearTimeout',
  setImmediate: 'setImmediate',
  setInterval: 'setInterval',
  setTimeout: 'setTimeout'
})
