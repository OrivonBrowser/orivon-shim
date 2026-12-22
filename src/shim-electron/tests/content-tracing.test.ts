// `contentTracing`: the trace file it writes from a realm's performance entries, what its category filter lets in, and
// the calls Electron refuses.

import { describe, expect, it, vi } from 'vitest'
import { categoryFilter, createContentTracing, profileEvents } from '../content-tracing.js'

function fakeRealm () {
  let clock = 100
  const entries: Array<Record<string, unknown>> = []
  const stamped = vi.fn()
  const observers: Array<{ type: string, tell: (entries: object[]) => void }> = []
  class PerformanceObserver {
    static supportedEntryTypes = ['longtask', 'mark']
    #tell: (list: { getEntries: () => object[] }) => void
    constructor (tell: (list: { getEntries: () => object[] }) => void) { this.#tell = tell }
    observe ({ type }: { type: string }): void { observers.push({ type, tell: (found) => { this.#tell({ getEntries: () => found }) } }) }
    disconnect (): void {}
  }
  const realm = {
    performance: { timeOrigin: 1000, now: () => clock, getEntriesByType: (type: string) => entries.filter((entry) => entry.entryType === type) },
    PerformanceObserver,
    console: { timeStamp: stamped },
    navigator: { userAgent: 'agent' }
  }
  return { realm, entries, observers, stamped, tick: (by: number) => { clock += by } }
}

function setup () {
  const page = fakeRealm()
  const files = new Map<string, string>()
  const tracing = createContentTracing({ realms: () => [page.realm], temporary: () => '/app/temp/', write: async (path, text) => { files.set(path, text) } })
  const trace = (path: string) => JSON.parse(files.get(path)!) as { traceEvents: Array<Record<string, any>>, metadata: Record<string, string> }
  return { ...page, files, tracing, trace }
}

describe('contentTracing', () => {
  it('writes what the page did since the start, in the trace event format', async () => {
    const { tracing, trace, entries, observers, stamped, realm, tick } = setup()
    entries.push({ entryType: 'mark', name: 'before', startTime: 1, duration: 0 })
    await tracing.startRecording({ included_categories: ['*'] })
    expect((await tracing.getTraceBufferUsage()).value).toBe(0)
    tick(10)
    entries.push({ entryType: 'mark', name: 'm1', startTime: 105, duration: 0 }, { entryType: 'measure', name: 'meas', startTime: 105, duration: 4 })
    observers.find((each) => each.type === 'longtask')!.tell([{ entryType: 'longtask', name: 'self', startTime: 106, duration: 60 }])
    realm.console.timeStamp('ts')
    const usage = await tracing.getTraceBufferUsage()
    expect(usage.value).toBe(5)
    expect(usage.percentage).toBeCloseTo(5 / 100_000)
    expect(await tracing.stopRecording('/t.json')).toBe('/t.json')
    expect(stamped).toHaveBeenCalledWith('ts')
    expect(realm.console.timeStamp).toBe(stamped)
    const file = trace('/t.json')
    expect(file.metadata['user-agent']).toBe('agent')
    const events = file.traceEvents.filter((event) => event.ph !== 'M')
    expect(events.map((event) => `${event.cat}/${event.name}/${event.ph}`)).toEqual([
      'blink.user_timing/m1/R', 'blink.user_timing/meas/b', 'toplevel/RunTask/X', 'blink.user_timing/meas/e', 'devtools.timeline/TimeStamp/I'])
    expect(events[0]!.ts).toBe(1_105_000)
    expect(events[2]!.dur).toBe(60_000)
    for (const event of file.traceEvents) expect(Object.keys(event)).toEqual(expect.arrayContaining(['name', 'cat', 'ph', 'ts', 'pid', 'tid', 'args']))
  })

  it('keeps to the categories asked for, and names a file where none is given', async () => {
    const { tracing, trace, entries } = setup()
    await tracing.startRecording({ categoryFilter: 'blink.*,-blink.console' })
    entries.push({ entryType: 'mark', name: 'm', startTime: 100, duration: 0 }, { entryType: 'resource', name: 'https://app.test/a.js', startTime: 100, duration: 1 })
    const path = await tracing.stopRecording()
    expect(path).toMatch(/^\/app\/temp\/\.org\.chromium\.Chromium\.\w+$/)
    expect(trace(path).traceEvents.filter((event) => event.ph !== 'M').map((event) => event.name)).toEqual(['m'])
    const all = categoryFilter(['*'])
    expect([all('loading'), all('disabled-by-default-v8.cpu_profiler'), categoryFilter(['disabled-by-default-v8.cpu_profiler'])('disabled-by-default-v8.cpu_profiler')]).toEqual([true, false, true])
  })

  it('refuses a second start, a stop with nothing running and a start with nothing to read', async () => {
    const { tracing } = setup()
    await expect(tracing.stopRecording('/t')).rejects.toThrow('Failed to stop tracing')
    await expect(tracing.startRecording()).rejects.toThrow('Invalid trace config')
    await tracing.startRecording([])
    await expect(tracing.startRecording([])).rejects.toThrow('Failed to start tracing')
    expect(await tracing.getCategories()).toContain('blink.user_timing')
    await expect(tracing.enableHeapProfiling()).resolves.toBeUndefined()
  })

  it('writes a self-profile as Profile and ProfileChunk', () => {
    const { realm } = fakeRealm()
    const [profile, chunk] = profileEvents(realm, {
      resources: ['app.js'], frames: [{ name: 'work', resourceId: 0, line: 3, column: 5 }], stacks: [{ frameId: 0 }], samples: [{ timestamp: 101, stackId: 0 }, { timestamp: 102 }]
    }, 100, 1)
    expect(profile!.name).toBe('Profile')
    const data = (chunk!.args as any).data
    expect(data.cpuProfile.samples).toEqual([2, 1])
    expect(data.timeDeltas).toEqual([1000, 1000])
    expect(data.cpuProfile.nodes[1]).toMatchObject({ parent: 1, callFrame: { functionName: 'work', url: 'app.js', lineNumber: 2 } })
  })
})
