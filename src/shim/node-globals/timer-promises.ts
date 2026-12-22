// Node's `util.promisify(setTimeout)` and `util.promisify(setImmediate)` are the functions of `timers/promises`, held
// on the global functions under `util.promisify.custom`. A bundle that names `promisify` beside one of them loads this
// (bundler/named-features.ts). Enumerable, as Node's are, so a wrapper that copies the function's properties keeps it.
import { setImmediate, setTimeout } from '../polyfills/timers-promises.js'

const CUSTOM = Symbol.for('nodejs.util.promisify.custom')

export function addTimerPromises (timeout: object | undefined, immediate: object | undefined): void {
  for (const [timer, value] of [[timeout, setTimeout], [immediate, setImmediate]] as const) {
    if (timer === undefined || Object.hasOwn(timer, CUSTOM)) continue
    // orivon:locked-global -- `timer` is a timer function, given a property Node's has; writable and configurable
    Object.defineProperty(timer, CUSTOM, { value, writable: true, enumerable: true, configurable: true })
  }
}

addTimerPromises(globalThis.setTimeout, globalThis.setImmediate)
