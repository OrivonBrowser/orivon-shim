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

// Node's `setTimeout` and `setImmediate` carry `util.promisify`'s form under its registry symbol: an enumerable getter that
// answers the `timers/promises` function of the same name. These two forwarders carry it as well, so `promisify(timers.setTimeout)`
// resolves with the value as Node's does; the page's own `setTimeout` and `setImmediate` carry it from globals.ts.
Object.defineProperty(setTimeout, Symbol.for('nodejs.util.promisify.custom'), { get: () => promises.setTimeout, enumerable: true, configurable: false })
Object.defineProperty(setImmediate, Symbol.for('nodejs.util.promisify.custom'), { get: () => promises.setImmediate, enumerable: true, configurable: false })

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
