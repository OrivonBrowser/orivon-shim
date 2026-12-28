// `contextBridge`: how a preload hands the page an API.

import { refuse } from './errors.js'
import type { ModuleFactory, RealmGlobal } from './seams.js'

export interface ContextBridge {
  exposeInMainWorld: (apiKey: string, api: unknown) => void
  exposeInIsolatedWorld: (worldId: number, apiKey: string, api: unknown) => void
  executeInMainWorld: (script: MainWorldScript) => unknown
}

export interface MainWorldScript {
  readonly func: (...args: never[]) => unknown
  readonly args?: readonly unknown[]
}

/** Data as the other world would receive it: arrays and plain objects copied, anything else as it is. */
function copied (value: unknown, seen = new Map<object, unknown>()): unknown {
  if (typeof value !== 'object' || value === null) return value
  const prototype = Object.getPrototypeOf(value) as object | null
  if (!Array.isArray(value) && prototype !== null && Object.getPrototypeOf(prototype) !== null) return value
  const held = seen.get(value)
  if (held !== undefined) return held
  const copy = (Array.isArray(value) ? [] : {}) as Record<string, unknown>
  seen.set(value, copy)
  // Defined, not assigned: an own `__proto__` key stays data and never sets the copy's prototype.
  // orivon:locked-global -- the fresh copy made above, never a page global
  for (const [key, each] of Object.entries(value)) Object.defineProperty(copy, key, { value: copied(each, seen), writable: true, enumerable: true, configurable: true })
  return copy
}

/**
 * `func` built again from its source in the page's global scope, so it sees what the page sees and closes over nothing,
 * as in Electron. A page whose policy forbids `eval` runs the function itself.
 */
function inMainWorld (global: RealmGlobal, func: MainWorldScript['func']): MainWorldScript['func'] {
  const evaluate = (global as { eval?: (code: string) => unknown }).eval
  if (typeof evaluate !== 'function') return func
  const source = String(func)
  for (const code of [`(${source})`, `({${source}})[${JSON.stringify(func.name)}]`]) {
    try {
      return evaluate.call(global, code) as MainWorldScript['func']
    } catch (error) {
      if ((error as Error | null)?.name !== 'SyntaxError') break
    }
  }
  return func
}

/**
 * The `contextBridge` of the realm whose `globalThis` is `global`.
 *
 * There is no isolation here. In Electron a preload runs in a world of its own and the bridge copies what it
 * exposes into the page's world, freezing the copy. In a tab the preload and the page are scripts of one world, so
 * `exposeInMainWorld(key, api)` assigns `api` itself to `window[key]`: the page gets the same object, live and
 * unfrozen, with its prototype, and could have reached everything else the preload defined just as well. An app must
 * not count on the bridge to keep anything from its page. `exposeInIsolatedWorld` does the same whatever the world
 * id, there being one world.
 *
 * A key exposed twice throws, as Electron's does. A key the page already has as a global is another matter: in
 * Electron the page's world has no `process`, `require` or `Buffer`, so a preload may expose a name that is taken
 * here. That global is replaced, and the console says so once.
 */
export function createContextBridge (global: RealmGlobal): ContextBridge {
  const exposed = new Set<string>()
  const expose = (member: 'exposeInMainWorld' | 'exposeInIsolatedWorld', apiKey: string, api: unknown): void => {
    const key = String(apiKey)
    if (exposed.has(key)) {
      throw refuse(`contextBridge.${member}`, 'invalid-usage',
        `Cannot bind an API on top of an existing property on the window object: '${key}' has been exposed already.`)
    }
    const taken = key in global
    try {
      global[key] = api
    } catch (error) {
      throw refuse(`contextBridge.${member}`, 'invalid-usage',
        `Cannot bind an API on top of an existing property on the window object: the page does not let '${key}' be replaced ` +
        `(${error instanceof Error ? error.message : String(error)}).`)
    }
    exposed.add(key)
    if (taken) {
      console.warn(`contextBridge.${member}('${key}') replaced a global the page already had. In Electron the page's world ` +
        `has no '${key}' of its own; here the preload and the page share one world, so all of the page's code now reads the exposed value.`)
    }
  }
  return {
    exposeInMainWorld: (apiKey, api) => { expose('exposeInMainWorld', apiKey, api) },
    exposeInIsolatedWorld: (_worldId, apiKey, api) => { expose('exposeInIsolatedWorld', apiKey, api) },
    executeInMainWorld: (script) => {
      if (typeof script?.func !== 'function') throw new TypeError('Function provided to executeInMainWorld must be a function')
      const args = (script.args ?? []).map((each) => copied(each))
      return (inMainWorld(global, script.func) as (...all: unknown[]) => unknown)(...args)
    }
  }
}

/** `electron.contextBridge`, over the realm the runtime is composed in. */
export const contextBridgeModule: ModuleFactory = (parts) => ({ contextBridge: createContextBridge(parts.global) })
