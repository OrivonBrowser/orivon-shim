// What the `perf_hooks` rows of support.json say, held to what can be run here. The unit suite runs under Node, so a row cannot be held
// to a Chromium fact: those were measured in headless Chromium 151 on Linux and are written into the row's note. What the note says
// of Node's side is held to Node 24.11.1's own `perf_hooks` below, and the level the row is filed at is pinned.

import { readFileSync } from 'node:fs'
import { performance as nodePerformance, PerformanceObserver as NodePerformanceObserver } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SupportTable } from '../../support-table.js'
import { createEventLoopUtilization } from '../perf-event-loop.js'
import { pageNodeMembers } from '../perf-timing.js'

const table = JSON.parse(readFileSync(fileURLToPath(new URL('../../support.json', import.meta.url)), 'utf8')) as SupportTable
const rowOf = (member: string): { level: string, note: string, report: string, members: readonly string[] } | undefined =>
  table.modules.find((module) => module.runtime === 'node' && module.name === 'perf_hooks')?.rows.find((row) => row.members.includes(member))

/** The resource entry keys Chromium's `toJSON` adds to Node's. */
const CHROMIUM_EXTRA_KEYS = [
  'navigationId', 'renderBlockingStatus', 'contentType', 'contentEncoding', 'workerRouterEvaluationStart', 'workerCacheLookupStart',
  'workerMatchedSourceType', 'workerFinalSourceType', 'firstInterimResponseStart', 'finalResponseHeadersStart', 'serverTiming'
]

describe('the row of PerformanceObserverEntryList and PerformanceResourceTiming', () => {
  const row = rowOf('PerformanceObserverEntryList')

  it('is filed with both classes at `different`, since Chromium\'s classes answer differently', () => {
    expect(row?.level).toBe('different')
    expect(row?.members).toEqual(['PerformanceObserverEntryList', 'PerformanceResourceTiming'])
    expect(rowOf('PerformanceResourceTiming')).toBe(row)
  })

  it('names what was measured, and in which engine, never a documented list', () => {
    expect(row?.note).toContain('headless Chromium 151 on Linux')
    expect(row?.note).toContain('Electron\'s own Chromium was not run')
    expect(row?.note).not.toMatch(/documented|not measured|read here/)
    for (const word of ['ERR_ILLEGAL_CONSTRUCTOR', 'ERR_INVALID_THIS', 'ERR_MISSING_ARGS', 'getEntriesByName(name, null)', 'toJSON', 'util.inspect', '34 keys', '23']) {
      expect(row?.note, word).toContain(word)
    }
    for (const key of CHROMIUM_EXTRA_KEYS) expect(row?.note, key).toContain(key)
  })

  it('holds what it says of Node to Node: coded errors, a null type ignored, 23 keys in a resource entry\'s toJSON', async () => {
    const { PerformanceObserverEntryList: ListClass } = await import('node:perf_hooks')
    const codeOf = (call: () => unknown): unknown => { try { call() } catch (error) { return (error as { code?: unknown }).code } return undefined }
    expect(codeOf(() => new (ListClass as unknown as new () => unknown)())).toBe('ERR_ILLEGAL_CONSTRUCTOR')
    expect(codeOf(() => (ListClass.prototype.getEntries as () => unknown).call({}))).toBe('ERR_INVALID_THIS')

    const list = await new Promise<InstanceType<typeof ListClass>>((resolve) => {
      const observer = new NodePerformanceObserver((entries) => { observer.disconnect(); resolve(entries) })
      observer.observe({ entryTypes: ['mark'] })
      nodePerformance.mark('support-rows-m1')
    })
    expect(codeOf(() => (list.getEntriesByType as unknown as () => unknown)())).toBe('ERR_MISSING_ARGS')
    expect(list.getEntriesByName('support-rows-m1', null as never)).toHaveLength(1)

    const entry = nodePerformance.markResourceTiming({ startTime: 1, endTime: 2, finalServiceWorkerStartTime: 0, redirectStartTime: 0, redirectEndTime: 0, postRedirectStartTime: 0, finalConnectionTimingInfo: null, finalNetworkRequestStartTime: 0, finalNetworkResponseStartTime: 0, encodedBodySize: 0, decodedBodySize: 0 } as never, 'http://x/', 'fetch', globalThis, '', { encodedBodySize: 1, decodedBodySize: 1 } as never, 200)
    const keys = Object.keys((entry as unknown as { toJSON: () => object }).toJSON())
    expect(keys).toHaveLength(23)
    for (const key of CHROMIUM_EXTRA_KEYS) expect(keys, key).not.toContain(key)
  })

  it('has a report line that says the classes are the page\'s own', () => {
    expect(row?.report).toMatch(/^the page's own classes/)
  })
})

describe('the rows of performance and Performance', () => {
  const rows = [rowOf('performance'), rowOf('Performance')]

  it('are filed at `different`, each as a row of its own', () => {
    expect(rows.map((row) => row?.level)).toEqual(['different', 'different'])
    expect(rows[0]).not.toBe(rows[1])
  })

  it.each([0, 1])('row %i names what a caller meets of the members Node adds and of the page\'s own performance', (at) => {
    const note = rows[at]?.note ?? ''
    expect(note).toContain('adds no entry to the timeline and answers `undefined`')
    expect(note).toContain('where Node answers the entry')
    expect(note).toContain('`performance.toJSON()` and `JSON.stringify(performance)` answer Chromium\'s `timeOrigin`, `timing` and `navigation`')
    expect(note).toContain('where Node answers `nodeTiming`, `timeOrigin` and `eventLoopUtilization`')
    expect(note).toContain('`nodeTiming.idleTime` reads 0 until `eventLoopUtilization` is first called')
    expect(note).toContain('`nodeStart` and `v8Start` read 0')
    expect(note).not.toContain('refuses')
  })

  it('holds what the note says of Node to Node: toJSON answers nodeTiming, timeOrigin and eventLoopUtilization, and the two starts are real times', () => {
    expect(Object.keys(nodePerformance.toJSON())).toEqual(['nodeTiming', 'timeOrigin', 'eventLoopUtilization'])
    expect(nodePerformance.nodeTiming.nodeStart).toBeGreaterThan(0)
    expect(nodePerformance.nodeTiming.v8Start).toBeGreaterThan(0)
  })

  it('holds what the note says of the shim to the shim: idleTime is 0 until the first eventLoopUtilization call, and the starts are 0', () => {
    const meter = createEventLoopUtilization()
    expect(meter.idleTime()).toBe(0)
    meter.eventLoopUtilization()
    expect(meter.idleTime()).toBeGreaterThanOrEqual(0)
    const timing = pageNodeMembers().nodeTiming as { nodeStart: number, v8Start: number }
    expect(timing.nodeStart).toBe(0)
    expect(timing.v8Start).toBe(0)
  })
})
