// `events` module target (module-map.ts): Node 24.11.1's `EventEmitter`, hand-written to what Node's does
// (events-emitter.ts), `events.once` (events-once.ts), `events.on` (events-on.ts), `addAbortListener`
// (events-abort.ts), the listener and max-listener helpers (events-listeners.ts) and `EventEmitterAsyncResource`
// (events-async-resource.ts). The module is `EventEmitter` itself, as in Node:
// `require('events') === require('events').EventEmitter`, so an app subclasses it and compares it by identity.
//
// `errorMonitor` is the symbol `emit` itself listens for (events-emitter.ts), published here as the static; the default
// of `captureRejections` is the accessor on the function over the prototype's slot, which `init` reads.

import { EventEmitter, kCapture, kErrorMonitor, type EmitterFunction } from './events-emitter.js'
import { addAbortListener } from './events-abort.js'
import { lazyEventEmitterAsyncResource, type EventEmitterAsyncResourceClass } from './events-async-resource.js'
import { getEventListeners, getMaxListeners, kMaxEventTargetListeners, kMaxEventTargetListenersWarned, setMaxListeners } from './events-listeners.js'
import { on } from './events-on.js'
import { once } from './events-once.js'
import { validateBoolean } from './events-validate.js'
import { pinNames } from '../pin-names.js'

interface Statics {
  once: typeof once
  on: typeof on
  getEventListeners: typeof getEventListeners
  getMaxListeners: typeof getMaxListeners
  setMaxListeners: typeof setMaxListeners
  addAbortListener: typeof addAbortListener
  usingDomains: boolean
  captureRejectionSymbol: symbol
  captureRejections: boolean
  EventEmitterAsyncResource: EventEmitterAsyncResourceClass
  errorMonitor: symbol
}

const Events = EventEmitter as EmitterFunction & Statics

Events.addAbortListener = addAbortListener
Events.once = once
Events.on = on
Events.getEventListeners = getEventListeners
Events.getMaxListeners = getMaxListeners

Events.usingDomains = false

Events.captureRejectionSymbol = Symbol.for('nodejs.rejection')

// orivon:locked-global -- the target is the emitter's own constructor, never a page global
Object.defineProperty(Events, 'captureRejections', {
  get () {
    return Events.prototype[kCapture]
  },
  set (value: unknown) {
    validateBoolean(value, 'EventEmitter.captureRejections')
    Events.prototype[kCapture] = value
  },
  enumerable: true
})

// orivon:locked-global -- the target is the emitter's own constructor, never a page global
Object.defineProperty(Events, 'EventEmitterAsyncResource', {
  enumerable: true,
  get: lazyEventEmitterAsyncResource,
  configurable: true
})

Events.errorMonitor = kErrorMonitor

// orivon:locked-global -- the target is the emitter's own constructor, never a page global
Object.defineProperties(Events, {
  kMaxEventTargetListeners: { value: kMaxEventTargetListeners, enumerable: false, configurable: false, writable: false },
  kMaxEventTargetListenersWarned: { value: kMaxEventTargetListenersWarned, enumerable: false, configurable: false, writable: false }
})

Events.setMaxListeners = setMaxListeners

export { Events as EventEmitter, once, on, getEventListeners, getMaxListeners, setMaxListeners, addAbortListener }
export const { init, listenerCount, defaultMaxListeners, usingDomains, captureRejectionSymbol, captureRejections, EventEmitterAsyncResource, errorMonitor } = Events

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(Events, {
  '(default)': 'EventEmitter',
  EventEmitterAsyncResource: 'EventEmitterAsyncResource',
  addAbortListener: 'addAbortListener',
  getEventListeners: 'getEventListeners',
  getMaxListeners: 'getMaxListeners',
  on: 'on',
  once: 'once',
  'prototype.addListener': 'addListener',
  'prototype.emit': 'emit',
  'prototype.eventNames': 'eventNames',
  'prototype.getMaxListeners': 'getMaxListeners',
  'prototype.listenerCount': 'listenerCount',
  'prototype.listeners': 'listeners',
  'prototype.off': 'removeListener',
  'prototype.on': 'addListener',
  'prototype.once': 'once',
  'prototype.prependListener': 'prependListener',
  'prototype.prependOnceListener': 'prependOnceListener',
  'prototype.rawListeners': 'rawListeners',
  'prototype.removeAllListeners': 'removeAllListeners',
  'prototype.removeListener': 'removeListener',
  'prototype.setMaxListeners': 'setMaxListeners'
})
