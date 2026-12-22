// The performance entry types Node records and a page does not (`http2`): the shim's modules record them, and the
// PerformanceObserver installed here delivers them beside the platform's own. It replaces the global, so the global and
// the `perf_hooks` export stay one class, as in Node.

import { fromEventLoop } from '../uncaught.js'
import { setImmediate } from './timers.js'
import { pinNames } from '../pin-names.js'

const NODE_TYPES = new Set(['http2'])
const Native = globalThis.PerformanceObserver as typeof globalThis.PerformanceObserver | undefined
const observing = new Map<NodeObserver, Set<string>>()

interface NodeObserver {
  push: (entry: PerformanceEntry) => void
}

/** True when an observer asked for `type`: an entry is only built then. */
export function observed (type: string): boolean {
  for (const types of observing.values()) if (types.has(type)) return true
  return false
}

/** Delivers one entry of a Node type, on a later turn, as Node does. */
export function record (name: string, entryType: string, startTime: number, duration: number, detail: Record<string, unknown>): void {
  const fields = { name, entryType, startTime, duration, detail }
  // Node's entry also answers the detail's fields itself.
  const values: Record<string, unknown> = { ...detail, ...fields, toJSON: () => ({ ...fields }) }
  const entry = Object.create(globalThis.PerformanceEntry.prototype, Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, { value, enumerable: key !== 'toJSON', configurable: true }]))) as PerformanceEntry
  setImmediate(() => {
    for (const [observer, types] of observing) if (types.has(entryType)) observer.push(entry)
  })
}

const byStart = (a: PerformanceEntry, b: PerformanceEntry): number => a.startTime - b.startTime

function listOf (entries: PerformanceEntry[]): PerformanceObserverEntryList {
  return {
    getEntries: () => [...entries],
    getEntriesByType: (type: string) => entries.filter((entry) => entry.entryType === type),
    getEntriesByName: (name: string, type?: string) => entries.filter((entry) => entry.name === name && (type === undefined || entry.entryType === type))
  }
}

function withNodeTypes (Base: typeof globalThis.PerformanceObserver): typeof globalThis.PerformanceObserver {
  return class PerformanceObserver extends Base implements NodeObserver {
    #callback: PerformanceObserverCallback
    #waiting: PerformanceEntry[] = []

    constructor (callback: PerformanceObserverCallback) {
      super(typeof callback === 'function' ? (list, observer) => { callback.call(observer, list, observer) } : callback)
      this.#callback = callback
    }

    static override get supportedEntryTypes (): readonly string[] {
      return [...new Set([...Base.supportedEntryTypes, ...NODE_TYPES])].sort()
    }

    override observe (options?: PerformanceObserverInit): void {
      const asked = options?.entryTypes ?? (options?.type === undefined ? [] : [options.type])
      const own = asked.filter((type) => NODE_TYPES.has(type))
      if (own.length === 0) {
        super.observe(options)
        return
      }
      // entryTypes replaces what was observed, type adds to it.
      const types = options?.entryTypes === undefined ? observing.get(this) ?? new Set<string>() : new Set<string>()
      for (const type of own) types.add(type)
      observing.set(this, types)
      const rest = asked.filter((type) => !NODE_TYPES.has(type) || Base.supportedEntryTypes.includes(type))
      if (rest.length === 0) return
      super.observe(options?.entryTypes === undefined ? options : { ...options, entryTypes: rest })
    }

    override disconnect (): void {
      observing.delete(this)
      this.#waiting = []
      super.disconnect()
    }

    override takeRecords (): PerformanceEntryList {
      return [...super.takeRecords(), ...this.#waiting.splice(0)].sort(byStart)
    }

    push (entry: PerformanceEntry): void {
      if (this.#waiting.push(entry) > 1) return
      setImmediate(() => {
        const entries = this.#waiting.splice(0).sort(byStart)
        if (entries.length > 0) fromEventLoop(() => { this.#callback.call(this, listOf(entries), this) })
      })
    }
  }
}

// A minified bundle drops the class's name, so it is pinned as Node has it.
if (Native !== undefined) globalThis.PerformanceObserver = pinNames(withNodeTypes(Native), { '(default)': 'PerformanceObserver' })
