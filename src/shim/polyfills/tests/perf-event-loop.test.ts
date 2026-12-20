// `monitorEventLoopDelay` and `eventLoopUtilization` against Node's: the histogram's class, members, errors and sampling are held to
// Node's own, and the utilization's shape and arithmetic to what Node answers for the same objects. What a page cannot know, the time
// its loop idled, is held to the estimate's own promise: it never reads busier than the loop was.

import { createHistogram as nodeCreateHistogram, monitorEventLoopDelay as nodeMonitor, performance as nodePerformance } from 'node:perf_hooks'
import { inspect as nodeInspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEventLoopUtilization, ELDHistogram, monitorEventLoopDelay, SAMPLE_MS, SLACK_MS, type LoopEnvironment } from '../perf-event-loop.js'

const nodeUtilization = nodePerformance.eventLoopUtilization.bind(nodePerformance)
const sleep = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

afterEach(() => { vi.restoreAllMocks() })

describe('monitorEventLoopDelay is shaped as Node\'s is', () => {
  const node = nodeMonitor()
  const shim = monitorEventLoopDelay()

  const chain = (value: object): string[] => {
    const names: string[] = []
    for (let proto = Object.getPrototypeOf(value) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) names.push((proto as { constructor: { name: string } }).constructor.name)
    return names
  }
  const members = (proto: object): Record<string, unknown> => Object.fromEntries(Reflect.ownKeys(proto).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key) as PropertyDescriptor
    return [String(key), { enumerable: descriptor.enumerable, configurable: descriptor.configurable, writable: descriptor.writable, accessor: descriptor.get !== undefined, name: typeof descriptor.value === 'function' ? (descriptor.value as { name: string }).name : undefined, length: typeof descriptor.value === 'function' ? (descriptor.value as { length: number }).length : undefined }]
  }))

  it('has the prototype chain, members and own keys of Node\'s ELDHistogram, and no record, recordDelta or add', () => {
    expect(chain(shim)).toEqual(chain(node))
    expect(chain(shim)[0]).toBe('ELDHistogram')
    const own = members(Object.getPrototypeOf(shim) as object)
    expect(own).toEqual(members(Object.getPrototypeOf(node) as object))
    expect(Object.keys(own)).toEqual(['constructor', 'enable', 'disable', 'Symbol(Symbol.dispose)'])
    expect(Reflect.ownKeys(shim).map(String)).toEqual(Reflect.ownKeys(node).map(String))
    expect(shim instanceof ELDHistogram).toBe(true)
    for (const name of ['record', 'recordDelta', 'add']) expect((shim as unknown as Record<string, unknown>)[name]).toBeUndefined()
  })

  it('cannot be constructed, and enable and disable refuse a `this` that is not one', () => {
    expect(thrown(() => new (Object.getPrototypeOf(shim).constructor as new () => unknown)())).toEqual(thrown(() => new (Object.getPrototypeOf(node).constructor as new () => unknown)()))
    for (const method of ['enable', 'disable']) {
      const call = (histogram: object) => () => (Object.getPrototypeOf(histogram) as Record<string, (this: unknown) => unknown>)[method]!.call({})
      expect(thrown(call(shim)), method).toEqual(thrown(call(node)))
    }
  })

  it('answers enable and disable with whether the state changed, in Node\'s order', () => {
    const a = monitorEventLoopDelay()
    const b = nodeMonitor()
    const calls = ['enable', 'enable', 'disable', 'disable', 'enable', 'disable'] as const
    expect(calls.map((method) => a[method]())).toEqual(calls.map((method) => b[method]()))
  })

  it('reads as Node\'s does before a sample: empty, with the same Map class', () => {
    expect(nodeInspect(shim)).toBe(nodeInspect(node))
    expect(shim.count).toBe(0)
    expect(shim.percentiles).toBeInstanceOf(Map)
    expect(shim.percentiles.constructor.name).toBe(node.percentiles.constructor.name)
    expect(JSON.stringify(shim)).toBe(JSON.stringify(node))
  })

  const options: [string, unknown][] = [
    ['null', null], ['a number', 1], ['an array', []], ['a function', () => {}], ['resolution 0', { resolution: 0 }], ['resolution -1', { resolution: -1 }],
    ['resolution 1.5', { resolution: 1.5 }], ['resolution a string', { resolution: '5' }], ['resolution NaN', { resolution: NaN }], ['resolution null', { resolution: null }],
    ['resolution 2^53', { resolution: 2 ** 53 }]
  ]
  it.each(options)('refuses %s as Node does', (_label, value) => {
    expect(thrown(() => nodeMonitor(value as object))).toBeDefined()
    expect(thrown(() => monitorEventLoopDelay(value))).toEqual(thrown(() => nodeMonitor(value as object)))
  })

  it.each([['no options', undefined], ['empty options', {}], ['resolution undefined', { resolution: undefined }], ['resolution 2^31', { resolution: 2 ** 31 }], ['the largest resolution', { resolution: Number.MAX_SAFE_INTEGER }]])('accepts %s as Node does', (_label, value) => {
    expect(thrown(() => nodeMonitor(value as object))).toBeUndefined()
    expect(thrown(() => monitorEventLoopDelay(value))).toBeUndefined()
  })
})

describe('monitorEventLoopDelay samples as Node\'s does', () => {
  /** Node's own histogram after the same values were recorded: the arithmetic the shim's is held to value for value in perf-histogram.test.ts. */
  function recorded (...values: number[]): ReturnType<typeof nodeCreateHistogram> {
    const histogram = nodeCreateHistogram()
    for (const value of values) histogram.record(value)
    return histogram
  }
  const reads = (histogram: { count: number, min: number, max: number, mean: number, stddev: number, exceeds: number }): object => ({
    count: histogram.count, min: histogram.min, max: histogram.max, mean: histogram.mean, stddev: histogram.stddev, exceeds: histogram.exceeds
  })

  // Node guarantees no number of samples in a time, nor a minimum between two (it re-arms a timer from the loop's cached time), so a
  // count is held on a clock the test drives: the page's `setInterval`, `clearInterval` and `performance.now` are faked, and every tick
  // lands exactly one resolution after the one before it.
  describe('on a clock the test drives', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] }) })
    afterEach(() => { vi.useRealTimers() })

    it('records the interval between ticks, in nanoseconds: one sample for each tick after the first, so its mean is the resolution and not the lateness', () => {
      const shim = monitorEventLoopDelay({ resolution: 10 })
      shim.enable()
      vi.advanceTimersByTime(10 * 12)
      shim.disable()
      expect(shim.count).toBe(11)
      expect(shim.exceeds).toBe(0)
      expect(reads(shim)).toEqual(reads(recorded(...Array<number>(11).fill(10e6))))
      expect(shim.mean).toBeGreaterThan(9e6)
      expect(shim.mean).toBeLessThan(11e6)
    })

    it('records nothing before it is enabled and nothing after it is disabled', () => {
      const shim = monitorEventLoopDelay({ resolution: 2 })
      vi.advanceTimersByTime(20)
      expect(shim.count).toBe(0)
      shim.enable()
      vi.advanceTimersByTime(40)
      shim.disable()
      expect(shim.count).toBe(19)
      vi.advanceTimersByTime(30)
      expect(shim.count).toBe(19)
    })

    it('counts the time a disable left out in the first sample after the next enable, and a reset forgets it', () => {
      const histogram = monitorEventLoopDelay({ resolution: 5 })
      histogram.enable()
      vi.advanceTimersByTime(30)
      histogram.disable()
      vi.advanceTimersByTime(120)
      histogram.enable()
      vi.advanceTimersByTime(30)
      histogram.disable()
      // The last tick before the disable was at 30 ms and the first after the enable at 155 ms.
      expect(histogram.max).toBe(recorded(125e6).max)
      histogram.reset()
      histogram.enable()
      vi.advanceTimersByTime(30)
      histogram.disable()
      expect(histogram.max).toBe(recorded(5e6).max)
      expect(histogram.count).toBe(5)
    })
  })

  it('fills from the page\'s own timer while enabled, and stops when disabled', async () => {
    const shim = monitorEventLoopDelay({ resolution: 2 })
    shim.enable()
    // However slow the runner is, one sample is what the timer owes: wait for it, and for no number of them.
    while (shim.count < 1) await sleep(5)
    shim.disable()
    const taken = shim.count
    expect(shim.min).toBeGreaterThan(0)
    await sleep(20)
    expect(shim.count).toBe(taken)
  })

  it('on Node, counts the time a disable left out in the first sample after the next enable', async () => {
    const node = nodeMonitor({ resolution: 5 })
    node.enable()
    while (node.count < 1) await sleep(5)
    node.disable()
    await sleep(120)
    const before = node.count
    node.enable()
    while (node.count <= before) await sleep(5)
    node.disable()
    expect(node.max).toBeGreaterThanOrEqual(100e6)
  })

  it('keeps nothing alive, and stops its timer when disabled', () => {
    const unref = vi.fn()
    const timer = { unref }
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => timer) as unknown as typeof setInterval)
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => {})
    const shim = monitorEventLoopDelay({ resolution: 25 })
    shim.enable()
    expect(setIntervalSpy).toHaveBeenCalledTimes(1)
    expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(25)
    expect(unref).toHaveBeenCalledTimes(1)
    shim.disable()
    expect(clearIntervalSpy).toHaveBeenCalledWith(timer)
  })

  it('disables through Symbol.dispose', () => {
    const shim = monitorEventLoopDelay()
    shim.enable()
    ;(shim as unknown as Record<symbol, () => void>)[Symbol.dispose]!()
    expect(shim.disable()).toBe(false)
  })

  it('cannot be posted: a structured clone of it is a plain object with none of its members, where Node clones a histogram', () => {
    const clone = structuredClone(monitorEventLoopDelay()) as { count?: unknown, enable?: unknown }
    expect(Object.getPrototypeOf(clone)).toBe(Object.prototype)
    expect(clone.count).toBeUndefined()
    expect(clone.enable).toBeUndefined()
  })
})

/** A page that a test drives: a clock, the timers the meter sets, and whether the tab is shown. */
function fakeLoop (): { loop: LoopEnvironment, advance: (ms: number) => void, fire: () => void, setHidden: (hidden: boolean) => void, show: () => void, timers: number } {
  let clock = 1000
  let pending: (() => void) | undefined
  let hidden = false
  let listener: (() => void) | undefined
  const state = { timers: 0 }
  const loop: LoopEnvironment = {
    now: () => clock,
    setTimeout (callback, ms) {
      state.timers += 1
      pending = callback
      expect(ms).toBe(SAMPLE_MS)
      return {}
    },
    onVisibility (onChange) { listener = onChange },
    hidden: () => hidden
  }
  return {
    loop,
    advance (ms) { clock += ms },
    fire () { const callback = pending; pending = undefined; callback!() },
    setHidden (value) { hidden = value; listener?.() },
    show () { listener?.() },
    get timers () { return state.timers }
  }
}

describe('eventLoopUtilization', () => {
  it('answers all idle at the first call, and starts one timer, whatever it is asked', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    expect(eventLoopUtilization()).toEqual({ idle: 0, active: 0, utilization: 0 })
    expect(page.timers).toBe(1)
    expect(eventLoopUtilization()).not.toBeUndefined()
    expect(page.timers).toBe(1)
    const other = createEventLoopUtilization(fakeLoop().loop)
    expect(other.eventLoopUtilization({ idle: 1, active: 2, utilization: 3 }, { idle: 1, active: 1, utilization: 0 })).toEqual({ idle: 0, active: 0, utilization: 0 })
  })

  it('counts how late the timer fires, beyond the slack, as active time, and the rest of the time as idle', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    eventLoopUtilization()
    page.advance(SAMPLE_MS)
    page.fire()
    expect(eventLoopUtilization()).toEqual({ idle: SAMPLE_MS, active: 0, utilization: 0 })
    page.advance(SAMPLE_MS + 54)
    page.fire()
    const read = eventLoopUtilization()
    expect(read.active).toBe(54 - SLACK_MS)
    expect(read.idle).toBe(2 * SAMPLE_MS + 54 - (54 - SLACK_MS))
    expect(read.utilization).toBeCloseTo(read.active / (read.active + read.idle), 12)
  })

  it('reads a stall that the timer has not yet reported as idle, so it never reads busier than the loop was', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    eventLoopUtilization()
    page.advance(5000)
    expect(eventLoopUtilization()).toEqual({ idle: 5000, active: 0, utilization: 0 })
    page.fire()
    const read = eventLoopUtilization()
    expect(read.active).toBeLessThanOrEqual(5000 - SAMPLE_MS)
    expect(read.active + read.idle).toBe(5000)
    expect(read.utilization).toBeLessThanOrEqual(1)
  })

  it('counts nothing for lateness while the tab is hidden, or when it was hidden at any time since the last tick', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    eventLoopUtilization()
    page.setHidden(true)
    page.advance(SAMPLE_MS + 900)
    page.fire()
    expect(eventLoopUtilization().active).toBe(0)
    page.setHidden(false)
    page.advance(SAMPLE_MS + 900)
    page.fire()
    expect(eventLoopUtilization().active).toBe(0)
    page.advance(SAMPLE_MS + 54)
    page.fire()
    expect(eventLoopUtilization().active).toBe(54 - SLACK_MS)
  })

  it('answers the difference from an earlier reading, with the shape and arithmetic Node uses', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    eventLoopUtilization()
    page.advance(SAMPLE_MS + 54)
    page.fire()
    const first = eventLoopUtilization()
    page.advance(SAMPLE_MS + 20)
    page.fire()
    const second = eventLoopUtilization()
    const delta = eventLoopUtilization(first)
    expect(delta.idle).toBeCloseTo(second.idle - first.idle, 9)
    expect(delta.active).toBeCloseTo(second.active - first.active, 9)
    expect(delta.utilization).toBeCloseTo(delta.active / (delta.idle + delta.active), 9)
    expect(Object.keys(delta)).toEqual(['idle', 'active', 'utilization'])
  })

  it('subtracts two readings as Node does, NaN included', () => {
    const page = fakeLoop()
    const { eventLoopUtilization } = createEventLoopUtilization(page.loop)
    eventLoopUtilization()
    nodeUtilization()
    const pairs: [{ idle: number, active: number, utilization: number }, { idle: number, active: number, utilization: number }][] = [
      [{ idle: 10, active: 5, utilization: 0.3 }, { idle: 4, active: 1, utilization: 0.2 }],
      [{ idle: 3, active: 3, utilization: 0.5 }, { idle: 3, active: 3, utilization: 0.5 }],
      [{ idle: 1e9, active: 1e-3, utilization: 0 }, { idle: 0, active: 0, utilization: 0 }],
      [{ idle: 2, active: 8, utilization: 0 }, { idle: 20, active: 80, utilization: 0 }]
    ]
    for (const [first, second] of pairs) expect(eventLoopUtilization(first, second)).toEqual(nodeUtilization(first, second))
    expect(thrown(() => eventLoopUtilization(undefined, pairs[0]![0])) !== undefined).toBe(thrown(() => nodeUtilization(undefined, pairs[0]![0])) !== undefined)
  })

  it('has the length and name Node gives it, and answers the same keys as Node does', () => {
    const { eventLoopUtilization } = createEventLoopUtilization(fakeLoop().loop)
    expect(eventLoopUtilization.length).toBe(nodePerformance.eventLoopUtilization.length)
    expect(Object.keys(eventLoopUtilization())).toEqual(Object.keys(nodePerformance.eventLoopUtilization()))
  })

  it('reads a loop the page really blocked as busy, from the page\'s own timer', async () => {
    const real = createEventLoopUtilization()
    real.eventLoopUtilization()
    await sleep(30)
    const blockedUntil = performance.now() + 200
    while (performance.now() < blockedUntil) { /* the page's loop is busy */ }
    await sleep(120)
    const read = real.eventLoopUtilization()
    expect(read.active).toBeGreaterThan(60)
    expect(read.active).toBeLessThanOrEqual(read.active + read.idle)
    expect(read.utilization).toBeGreaterThan(0.15)
    expect(read.utilization).toBeLessThan(1)
    expect(real.idleTime()).toBeCloseTo(read.idle, -2)
  })
})
