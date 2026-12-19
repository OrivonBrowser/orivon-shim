// `events` module target (module-map.ts): Node 24.11.1's `EventEmitter`, hand-written to what Node's does
// (events-emitter.ts), and `events.once` (events-once.ts). The module is `EventEmitter` itself, as in Node:
// `require('events') === require('events').EventEmitter`, so an app subclasses it and compares it by identity.
//
// A Node name no part of the shim has built yet is held by `EventEmitter` as `undefined` and exported as that, so an
// `import { on } from 'events'` bundles, the shared runtime's object owns every name of the module, and the name reads
// as a missing member does (support.json says which).

import { EventEmitter, type EmitterFunction } from './events-emitter.js'
import { once } from './events-once.js'

const Events = EventEmitter as EmitterFunction & { once: typeof once }
Events.once = once

export { Events as EventEmitter, once }
export const { init, listenerCount, defaultMaxListeners } = Events

/** The names of Node's module that stand on `EventEmitter` beside the ones above, as that function holds them. */
type Others = 'on' | 'getEventListeners' | 'getMaxListeners' | 'setMaxListeners' | 'addAbortListener' | 'EventEmitterAsyncResource' | 'errorMonitor' | 'captureRejections' | 'captureRejectionSymbol' | 'usingDomains'
const OTHERS: readonly Others[] = ['on', 'getEventListeners', 'getMaxListeners', 'setMaxListeners', 'addAbortListener', 'EventEmitterAsyncResource', 'errorMonitor', 'captureRejections', 'captureRejectionSymbol', 'usingDomains']
for (const name of OTHERS) (Events as unknown as Record<Others, undefined>)[name] = undefined
export const { on, getEventListeners, getMaxListeners, setMaxListeners, addAbortListener, EventEmitterAsyncResource, errorMonitor, captureRejections, captureRejectionSymbol, usingDomains } = Events as unknown as Record<Others, undefined>

export default Events
