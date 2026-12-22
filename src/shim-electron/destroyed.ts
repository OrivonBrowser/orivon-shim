// What a window, or its `webContents`, is once it has been destroyed: as in Electron, `isDestroyed()` answers `true`,
// the object is still an emitter, and every other method throws `TypeError: Object has been destroyed`. Its values
// (`id`, `webContents`, `session`) are still read.

import { EventEmitter } from './emitter.js'

const KEPT = new Set(['constructor', 'isDestroyed', 'destroy'])

function gone (): never { throw new TypeError('Object has been destroyed') }

export function refuseDestroyed (object: object, also: readonly string[] = []): void {
  const refused: Record<string, () => never> = {}
  for (let prototype = Object.getPrototypeOf(object) as object | null; prototype !== null && prototype !== EventEmitter.prototype && prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype) as object | null) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (KEPT.has(name) || also.includes(name) || name in EventEmitter.prototype) continue
      if (typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === 'function') refused[name] = gone
    }
  }
  Object.assign(object, refused)
}
