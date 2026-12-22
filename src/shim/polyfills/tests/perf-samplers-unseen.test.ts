// The shim's own samplers, held to what Node does with its libuv ones: `eventLoopUtilization`'s meter, `monitorEventLoopDelay`'s
// interval and `loopStart`'s timer are no resource an enabled hook hears, and none captures the `AsyncLocalStorage` store of the code
// that first asked. Node's samplers are native timers that no hook reports and that carry no context.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { AsyncLocalStorage, createHook } from '../async-hooks.js'
import { createEventLoopUtilization, monitorEventLoopDelay, SAMPLE_MS } from '../perf-event-loop.js'
import { createLoopStart } from '../perf-timing.js'

const live: Array<{ disable: () => unknown }> = []
afterEach(() => {
  for (const each of live.splice(0)) each.disable()
  vi.useRealTimers()
})

/** Fake timers installed before the hook, so the hook's wrappers sit over them and come off before they do. */
/** `skipPromises` leaves out the promises the test's own `await` makes, which Node's hooks hear too. */
function listening (): { als: AsyncLocalStorage<{ request: number }>, heard: string[], stores: unknown[], skipPromises: () => void } {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const als = new AsyncLocalStorage<{ request: number }>()
  const heard: string[] = []
  const stores: unknown[] = []
  let skipping = false
  const promises = new Set<number>()
  live.push(createHook({
    init (id, type) {
      if (skipping && type === 'PROMISE') { promises.add(id); return }
      heard.push(`init ${type}`); stores.push(als.getStore())
    },
    before (id) { if (!promises.has(id)) heard.push('before') },
    after (id) { if (!promises.has(id)) heard.push('after') },
    destroy (id) { if (!promises.has(id)) heard.push('destroy') }
  }).enable())
  live.push(als)
  return { als, heard, stores, skipPromises: () => { skipping = true } }
}

describe('the shim\'s own samplers are no resource of an async hook', () => {
  it('lets the utilization meter run for many samples with no hook hearing a timer and no store held', async () => {
    const { als, heard, stores, skipPromises } = listening()
    const meter = createEventLoopUtilization()
    als.run({ request: 1 }, () => { meter.eventLoopUtilization() })
    vi.advanceTimersByTime(SAMPLE_MS * 5)
    expect(heard).toEqual([])
    expect(stores).toEqual([])
    // The page's own timers are still reported, with the store of the code that scheduled them.
    als.run({ request: 2 }, () => { setTimeout(() => {}, 1) })
    expect(heard).toEqual(['init Timeout'])
    expect(stores).toEqual([{ request: 2 }])
    skipPromises()
    await vi.advanceTimersByTimeAsync(SAMPLE_MS)
    expect(heard).toEqual(['init Timeout', 'before', 'after', 'destroy'])
  })

  it('lets the delay monitor tick with no hook hearing its interval, then stop with no destroy', () => {
    const { als, heard, stores } = listening()
    const monitor = als.run({ request: 3 }, () => { const histogram = monitorEventLoopDelay({ resolution: 20 }); histogram.enable(); return histogram })
    vi.advanceTimersByTime(20 * 5)
    expect(monitor.count).toBeGreaterThan(0)
    monitor.disable()
    expect(heard).toEqual([])
    expect(stores).toEqual([])
  })

  it('lets the first read of loopStart ask for its timer with no hook hearing it', () => {
    const { als, heard, stores } = listening()
    const loopStart = createLoopStart()
    expect(als.run({ request: 4 }, () => loopStart())).toBe(-1)
    vi.advanceTimersByTime(1)
    expect(loopStart()).toBeGreaterThanOrEqual(0)
    expect(heard).toEqual([])
    expect(stores).toEqual([])
  })
})
