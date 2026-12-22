// `perf_hooks` module target (module-map.ts): the platform's own `performance` and entry classes, read from the global at
// load, with what Node adds to them built beside: `constants` (perf-constants.ts), `createHistogram` (perf-histogram.ts),
// `monitorEventLoopDelay` (perf-event-loop.ts) and the four members of `performance` Node adds, defined on the platform's
// `Performance` class where it has none (perf-timing.ts). A class the page lacks (a Worker without `Performance`) refuses by name.
// The observer also delivers Node's `http2` entries (perf-entries.ts).

import { refusingExport } from '../generated-refusal.js'
import { nodeModule, nodeModuleRefusal } from './module-proxy.js'
import { constants } from './perf-constants.js'
import './perf-entries.js'
import { monitorEventLoopDelay } from './perf-event-loop.js'
import { createHistogram } from './perf-histogram.js'
import { installNodeMembers } from './perf-timing.js'
import { pinNames } from '../pin-names.js'

/** A class of the page, or the refusal that stands where the page has none. */
function platformClass (name: string): typeof globalThis.Performance {
  const found = (globalThis as unknown as Record<string, unknown>)[name]
  if (typeof found === 'function') return found as typeof globalThis.Performance
  return refusingExport(name, (prop) => nodeModuleRefusal('perf_hooks', prop)) as unknown as typeof globalThis.Performance
}

export const performance = globalThis.performance
export const PerformanceObserver = globalThis.PerformanceObserver
export const PerformanceEntry = globalThis.PerformanceEntry
export const PerformanceMark = globalThis.PerformanceMark
export const PerformanceMeasure = globalThis.PerformanceMeasure
export const Performance = platformClass('Performance')
export const PerformanceObserverEntryList = platformClass('PerformanceObserverEntryList') as unknown as typeof globalThis.PerformanceObserverEntryList
export const PerformanceResourceTiming = platformClass('PerformanceResourceTiming') as unknown as typeof globalThis.PerformanceResourceTiming

installNodeMembers(typeof globalThis.Performance === 'function' ? globalThis.Performance : undefined)

export { constants } from './perf-constants.js'
export { createHistogram } from './perf-histogram.js'
export { monitorEventLoopDelay } from './perf-event-loop.js'

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/perf-hooks.js'

const known = {
  Performance, PerformanceEntry, PerformanceMark, PerformanceMeasure, PerformanceObserver, PerformanceObserverEntryList,
  PerformanceResourceTiming, monitorEventLoopDelay, createHistogram, performance
}

// Node defines `constants` read-only and permanent, enumerable like the rest; `known` is this module's own object.
// orivon:locked-global -- `known` is the `perf_hooks` module object an app imports, never a page global; Node defines `perf_hooks.constants` read-only and permanent
Object.defineProperty(known, 'constants', { value: constants, writable: false, enumerable: true, configurable: false })

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(nodeModule('perf_hooks', known as typeof known & { readonly constants: typeof constants }), {
  createHistogram: 'createHistogram',
  monitorEventLoopDelay: 'monitorEventLoopDelay'
})
