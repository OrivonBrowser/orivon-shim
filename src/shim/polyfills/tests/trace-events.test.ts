// `trace_events`: each scenario, run on the shim, must give the string `node:trace_events` gives. Node's strings are
// kept in trace-events-results.generated.ts, written by ORIVON_WRITE_V8_FIXTURES=1 from the Node that runs the test (24).
// The live module is read only then: enabling one of Node's own tracings makes it write a `node_trace.1.log` at exit,
// which the generating run sends to a scratch folder. Nothing is traced by the shim: what a Tracing changes is what
// `getEnabledCategories` reports.

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import { loadBuiltin } from '../cjs-builtins.js'
import * as shimTraceEvents from '../trace-events.js'
import { TRACE_RESULTS } from './trace-events-results.generated.js'

interface Api {
  createTracing: (options: unknown) => any
  getEnabledCategories: () => string | undefined
}

function attempt (run: () => unknown): string {
  try { return inspect(run(), { depth: 3, breakLength: Infinity }) } catch (thrown) { return `threw ${(thrown as Error).constructor.name}[${String((thrown as { code?: unknown }).code)}]: ${(thrown as Error).message}` }
}

const using = (api: Api, categoriesList: string[][], inside: (tracings: any[]) => unknown): string => {
  const tracings = categoriesList.map((categories) => api.createTracing({ categories }))
  try { return attempt(() => inside(tracings)) } finally { for (const tracing of tracings) tracing.disable() }
}

const SCENARIOS: ReadonlyArray<readonly [string, (api: Api) => unknown]> = [
  ['the surface', (api) => JSON.stringify([Object.keys(api), api.createTracing.length, api.getEnabledCategories.length, api.getEnabledCategories.name, api.createTracing.name])],
  ['nothing enabled', (api) => attempt(() => api.getEnabledCategories())],
  ['options that are not an object', (api) => [undefined, null, [], 1, 'a', () => 1, true].map((options) => attempt(() => api.createTracing(options))).join('\n')],
  ['categories that are not an array', (api) => [undefined, null, 'a', {}, new Uint8Array(2), new Set(['a']), 1].map((categories) => attempt(() => api.createTracing({ categories }))).join('\n')],
  ['categories that are not strings', (api) => [['a', 1], [null], [undefined], [[]], [{}], [Symbol('x')], [, 'a'], [true], [1n]].map((categories) => attempt(() => api.createTracing({ categories }))).join('\n')],
  ['no category', (api) => attempt(() => api.createTracing({ categories: [] }))],
  ['an empty string is a category', (api) => using(api, [['', 'a']], ([tracing]) => [tracing.categories, tracing.enable(), api.getEnabledCategories()])],
  ['a Tracing and its inspect form', (api) => {
    const tracing = api.createTracing({ categories: ['node.perf', 'v8'] })
    const before = inspect(tracing)
    tracing.enable()
    const during = inspect(tracing)
    tracing.disable()
    return [before, during, inspect({ nested: tracing }), inspect(tracing, { depth: -1 }), JSON.stringify(tracing), String(tracing), Object.prototype.toString.call(tracing)].join('\n')
  }],
  ['the shape of a Tracing', (api) => {
    const tracing = api.createTracing({ categories: ['a'] })
    const prototype = Object.getPrototypeOf(tracing)
    return JSON.stringify([
      Object.getOwnPropertyNames(tracing), Object.getOwnPropertyNames(prototype), Object.getOwnPropertySymbols(prototype).map(String),
      Object.entries(Object.getOwnPropertyDescriptors(prototype)).map(([key, d]) => [key, d.enumerable, d.writable, d.configurable, typeof d.get, d.value?.length]),
      prototype.constructor.name, prototype.constructor.length, Object.isFrozen(tracing), Object.isExtensible(tracing)
    ])
  }],
  ['categories as given and as enabled', (api) => using(api, [['z', 'a', 'm', 'a']], ([tracing]) => { tracing.enable(); return [tracing.categories, api.getEnabledCategories()] })],
  ['sorted by code point', (api) => using(api, [['b', 'B', 'a', 'A', '1', '_', 'é', 'z', '\u{1F600}', '￮']], ([tracing]) => { tracing.enable(); return api.getEnabledCategories() })],
  ['commas stay inside a category', (api) => using(api, [['b,a', 'c'], ['a']], ([first, second]) => { first.enable(); second.enable(); const both = api.getEnabledCategories(); first.disable(); return [both, api.getEnabledCategories(), first.categories] })],
  ['a NUL ends a category', (api) => using(api, [['a\0b', 'c', '\0d']], ([tracing]) => { tracing.enable(); return [tracing.categories.length, api.getEnabledCategories()] })],
  ['the array is read when it is enabled and when it was made', (api) => {
    const categories = ['a']
    const tracing = api.createTracing({ categories })
    tracing.enable()
    categories.push('b')
    const result = [tracing.categories, api.getEnabledCategories()]
    tracing.disable()
    return result
  }],
  ['options.categories is read three times', (api) => {
    let reads = 0
    const tracing = api.createTracing({ get categories () { reads++; return ['a'] } })
    return [tracing.categories, reads]
  }],
  ['an inherited categories property', (api) => attempt(() => api.createTracing(Object.create({ categories: ['inh'] })).categories)],
  ['two Tracings sharing a category', (api) => using(api, [['b', 'a'], ['c', 'a']], ([first, second]) => {
    first.enable(); second.enable()
    const both = api.getEnabledCategories()
    first.disable()
    const one = api.getEnabledCategories()
    second.disable()
    return [both, one, api.getEnabledCategories()]
  })],
  ['enable and disable twice', (api) => using(api, [['a']], ([tracing]) => [tracing.enable(), tracing.enable(), api.getEnabledCategories(), tracing.disable(), tracing.disable(), tracing.enabled, api.getEnabledCategories()])],
  ['a Tracing that holds a category twice', (api) => using(api, [['a', 'a'], ['a']], ([first, second]) => {
    first.enable(); second.enable(); first.disable()
    const rest = api.getEnabledCategories()
    second.disable()
    return [rest, api.getEnabledCategories()]
  })],
  ['members called on another object', (api) => {
    const prototype = Object.getPrototypeOf(api.createTracing({ categories: ['a'] }))
    return [
      attempt(() => prototype.enable.call({})), attempt(() => prototype.disable.call({})), attempt(() => Object.getOwnPropertyDescriptor(prototype, 'enabled')!.get!.call({})),
      attempt(() => Object.getOwnPropertyDescriptor(prototype, 'categories')!.get!.call({}))
    ].join('\n')
  }],
  ['getEnabledCategories without a receiver', (api) => attempt(() => (0, api.getEnabledCategories)())]
]

/** What a scenario answered, as lines of text. */
const render = (value: unknown): string[] => (typeof value === 'string' ? value : inspect(value, { depth: 4, breakLength: Infinity })).split('\n')

const shimApi = shimTraceEvents.default as unknown as Api
if (process.env.ORIVON_WRITE_V8_FIXTURES === '1') {
  process.chdir(mkdtempSync(join(tmpdir(), 'orivon-trace-')))
  const nodeApi = (await import('node:trace_events')).default as unknown as Api
  const lines = SCENARIOS.map(([name, run]) => `  ${JSON.stringify(name)}: ${JSON.stringify(render(run(nodeApi)).join('\n'))}`)
  writeFileSync(new URL('./trace-events-results.generated.ts', import.meta.url), [
    '// Generated by trace-events.test.ts from node:trace_events: ORIVON_WRITE_V8_FIXTURES=1 npx vitest run src/shim/polyfills/tests/trace-events.test.ts',
    `export const TRACE_RESULTS: Readonly<Record<string, string>> = {\n${lines.join(',\n')}\n}`,
    ''
  ].join('\n'))
}

describe('trace_events behaves as Node\'s does', () => {
  for (const [name, run] of SCENARIOS) {
    it(name, () => {
      expect(TRACE_RESULTS[name], 'the kept result lacks this scenario: regenerate it').toBeDefined()
      expect(render(run(shimApi))).toEqual(TRACE_RESULTS[name]!.split('\n'))
    })
  }

  it('warns once more than ten Tracings are enabled, as Node does', async () => {
    const warnings: Array<{ name: string, message: string }> = []
    const listener = (warning: Error): void => { warnings.push({ name: warning.name, message: warning.message }) }
    process.on('warning', listener)
    const tracings = Array.from({ length: 12 }, (_, index) => shimTraceEvents.createTracing({ categories: [`c${index}`] }))
    try {
      for (const tracing of tracings) tracing.enable()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(warnings).toEqual(Array.from({ length: 2 }, () => ({ name: 'Warning', message: 'Possible trace_events memory leak detected. There are more than 10 enabled Tracing objects.' })))
    } finally {
      process.off('warning', listener)
      for (const tracing of tracings) tracing.disable()
    }
  })

  it('is what require returns, and holds no state before it is used', () => {
    expect(loadBuiltin('trace_events')).toBe(shimTraceEvents.default)
    expect(loadBuiltin('node:trace_events')).toBe(shimTraceEvents.default)
    expect(shimTraceEvents.default.getEnabledCategories()).toBeUndefined()
  })
})
