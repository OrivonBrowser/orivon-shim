// `trace_events` module target (module-map.ts): Node's `createTracing` and `Tracing` over a counted set of enabled
// categories, and `getEnabledCategories` reading it back. Nothing is traced: a page has no trace sink for Node's
// categories, so an enabled `Tracing` only changes what `getEnabledCategories` reports.

import { codedError } from '../node-errors.js'
import { invalidArgType, invalidOption } from '../arg-errors.js'
import { registerBuiltin } from './cjs-builtins.js'
import { nodeModule } from './module-proxy.js'
import { format } from './util.js'
import { pinNames } from '../pin-names.js'

const MAX_TRACING_COUNT = 10

/** How many enabled `Tracing` objects hold each category. */
const enabledCounts = new Map<string, number>()
const enabledTracingObjects = new Set<Tracing>()

/** Code point order, which is the byte order of the UTF-8 text Node sorts. */
function byCodePoint (a: string, b: string): number {
  const left = Array.from(a)
  const right = Array.from(b)
  const shared = Math.min(left.length, right.length)
  for (let index = 0; index < shared; index++) {
    const difference = (left[index] as string).codePointAt(0)! - (right[index] as string).codePointAt(0)!
    if (difference !== 0) return difference
  }
  return left.length - right.length
}

/** A category as the C++ side holds it: the text up to its first NUL; one left empty is dropped. */
function categorySet (categories: readonly string[]): string[] {
  const kept = new Set<string>()
  for (const category of categories) {
    const end = category.indexOf('\0')
    const text = end === -1 ? category : category.slice(0, end)
    if (text !== '') kept.add(text)
  }
  return [...kept]
}

function addCounts (categories: readonly string[]): void {
  for (const category of categories) enabledCounts.set(category, (enabledCounts.get(category) ?? 0) + 1)
}

function removeCounts (categories: readonly string[]): void {
  for (const category of categories) {
    const count = (enabledCounts.get(category) ?? 0) - 1
    if (count > 0) enabledCounts.set(category, count)
    else enabledCounts.delete(category)
  }
}

const customInspect = Symbol.for('nodejs.util.inspect.custom')

class Tracing {
  #held: string[]
  #categories: string[]
  #enabled = false

  constructor (categories: string[]) {
    this.#held = categorySet(categories)
    this.#categories = categories
  }

  enable (): void {
    if (!this.#enabled) {
      this.#enabled = true
      addCounts(this.#held)
      enabledTracingObjects.add(this)
      if (enabledTracingObjects.size > MAX_TRACING_COUNT) {
        globalThis.process.emitWarning(
          'Possible trace_events memory leak detected. There are more than ' +
          `${MAX_TRACING_COUNT} enabled Tracing objects.`
        )
      }
    }
  }

  disable (): void {
    if (this.#enabled) {
      this.#enabled = false
      removeCounts(this.#held)
      enabledTracingObjects.delete(this)
    }
  }

  get enabled (): boolean {
    return this.#enabled
  }

  get categories (): string {
    return this.#categories.join(',')
  }

  [customInspect] (depth: unknown): unknown {
    if (typeof depth === 'number' && depth < 0) return this
    return `Tracing ${format({ enabled: this.enabled, categories: this.categories })}`
  }
}

export function createTracing (options: unknown): Tracing {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) throw invalidArgType('options', 'of type object', options)
  const read = (): unknown => (options as { categories?: unknown }).categories
  const listed = read()
  if (!Array.isArray(listed)) throw invalidOption('categories', 'an instance of Array', listed)
  for (let index = 0; index < listed.length; index++) {
    const category: unknown = listed[index]
    if (typeof category !== 'string') throw invalidOption(`categories[${index}]`, 'of type string', category)
  }
  if ((read() as unknown[]).length <= 0) throw codedError(TypeError, 'ERR_TRACE_EVENTS_CATEGORY_REQUIRED', 'At least one category is required')
  return new Tracing(read() as string[])
}

/** The categories any enabled `Tracing` holds, sorted and joined by commas; `undefined` when none is enabled. */
export function getEnabledCategories (): string | undefined {
  if (enabledCounts.size === 0) return undefined
  return [...enabledCounts.keys()].sort(byCodePoint).join(',')
}

const traceEvents = nodeModule('trace_events', { createTracing, getEnabledCategories })
registerBuiltin('trace_events', traceEvents)

// A bundle renames a binding (`ok` becomes `ok2`, a letter when minified), so each name is pinned as Node has it.
export default pinNames(traceEvents, {
  createTracing: 'createTracing',
  getEnabledCategories: 'getEnabledCategories'
})
