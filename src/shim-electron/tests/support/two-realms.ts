// Two realms for a test of what a frame takes from its tab: each a `vm` context of Node, which has every built-in
// class of its own, as a frame of a browser has. `tabRealm` is given what the browser gives an app tab before any of
// its scripts run; a frame is given nothing, as a browser gives a frame nothing.

import vm from 'node:vm'
import type { RealmGlobal } from '../../seams.js'

export interface TestRealm {
  /** The realm's global object. */
  readonly global: RealmGlobal
  /** Evaluates `source` as a script of the realm, and answers its value. */
  run: (source: string) => unknown
}

/** A realm with nothing in it but what the engine gives every realm. */
export function bareRealm (): TestRealm {
  const context = vm.createContext({})
  const run = (source: string): unknown => vm.runInContext(source, context)
  return { global: run('globalThis') as RealmGlobal, run }
}

/**
 * The tab's realm with Node's globals in it, each held as the browser installs it: `process`, `global`,
 * `setImmediate` and `clearImmediate` by plain assignment, and `Buffer`, a class of the tab's own that extends its
 * `Uint8Array`, under Node's descriptor.
 */
export function tabRealm (): TestRealm {
  const tab = bareRealm()
  tab.run(`
    globalThis.process = { versions: { node: '24.11.1' }, env: {}, argv: [], execPath: '', platform: 'linux' }
    globalThis.global = globalThis
    globalThis.ran = []
    globalThis.setImmediate = (run, ...args) => { ran.push(() => run(...args)); return ran.length }
    globalThis.clearImmediate = (handle) => { ran[handle - 1] = () => {} }
    class Buffer extends Uint8Array {
      static from (bytes) { return new Buffer(bytes) }
      static isBuffer (value) { return value instanceof Buffer }
      static concat (list) {
        for (const part of list) if (!(part instanceof Uint8Array)) throw new TypeError('"list" argument must be an Array of Buffers')
        const joined = new Buffer(list.reduce((length, part) => length + part.length, 0))
        let at = 0
        for (const part of list) { joined.set(part, at); at += part.length }
        return joined
      }
    }
    Object.defineProperty(globalThis, 'Buffer', { value: Buffer, writable: true, configurable: true, enumerable: false })
  `)
  return tab
}
