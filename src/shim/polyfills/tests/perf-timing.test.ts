// What the page's `performance` gains of Node's, held to Node's own `performance`: `timerify` (its wrapper, its errors, its results),
// `nodeTiming` (its shape), `markResourceTiming` (its assertion, then no entry) and the install that puts them on the platform's class.

import { createHistogram as nodeCreateHistogram, performance as nodePerformance, PerformanceEntry as NodePerformanceEntry } from 'node:perf_hooks'
import { inspect as nodeInspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHistogram } from '../perf-histogram.js'
import { createLoopStart, createNodeTiming, createTimerify, installNodeMembers, markResourceTiming, pageNodeMembers, type NodeMembers } from '../perf-timing.js'

// Node's own class, reached through its instance: the module's type declarations name `Performance` as a type only.
const NodePerformance = Object.getPrototypeOf(nodePerformance).constructor as { prototype: object }

function thrown (call: () => unknown): { name: string, code: unknown, message: string } | undefined {
  try {
    call()
  } catch (error) {
    const { name, code, message } = error as { name: string, code?: unknown, message: string }
    return { name, code, message }
  }
  return undefined
}

/** A clock that moves `step` milliseconds each time it is read. */
function steppingClock (step: number): () => number {
  let now = 100
  return () => { const read = now; now += step; return read }
}

const nodeTimerify = nodePerformance.timerify.bind(nodePerformance) as unknown as (fn: (...args: never[]) => unknown, options?: object) => (...args: unknown[]) => unknown

describe('timerify wraps a function as Node\'s does', () => {
  const timerify = createTimerify(steppingClock(0.5))

  it('is named and measured as Node\'s timerify is', () => {
    expect(timerify.length).toBe(nodePerformance.timerify.length)
    expect(timerify.name).toBe('timerify')
  })

  function add (a: number, b: number): number { return a + b }
  const descriptors = (fn: object): unknown => ({ keys: Reflect.ownKeys(fn), name: Object.getOwnPropertyDescriptor(fn, 'name'), length: Object.getOwnPropertyDescriptor(fn, 'length'), hasPrototype: 'prototype' in fn })

  it('gives the wrapper a name and a length that are read-only, enumerable and permanent', () => {
    expect(descriptors(timerify(add))).toEqual(descriptors(nodeTimerify(add)))
    expect(timerify(add).name).toBe('timerified add')
    expect(timerify(add).length).toBe(2)
    expect(timerify(() => {}).name).toBe(nodeTimerify(() => {}).name)
    expect(timerify(function () {}).name).toBe('timerified ')
  })

  it('calls the function with its arguments and `this`, and answers what it answers', () => {
    expect(timerify(add)(1, 2)).toBe(3)
    const owner = { method: timerify(function (this: unknown) { return this }) }
    expect(owner.method()).toBe(owner)
  })

  it('lets what the function throws through', () => {
    const boom = new Error('boom')
    expect(() => timerify(() => { throw boom })()).toThrow(boom)
  })

  it('constructs through `new`, with the function\'s own prototype and new.target', () => {
    class Box { value: number; constructor (value: number) { this.value = value } }
    const Timerified = timerify(Box as never) as unknown as new (value: number) => Box
    const box = new Timerified(5)
    expect(box).toBeInstanceOf(Box)
    expect(box.value).toBe(5)
    expect(box.constructor.name).toBe('Box')
    function Target (this: { sawTarget?: boolean }) { this.sawTarget = new.target === Target }
    const TimerifiedTarget = timerify(Target as never) as unknown as new () => { sawTarget: boolean }
    const nodeTimerified = nodeTimerify(Target as never) as unknown as new () => { sawTarget: boolean }
    expect(new TimerifiedTarget().sawTarget).toBe(new nodeTimerified().sawTarget)
  })

  it('records each call\'s duration, in nanoseconds rounded up, into the histogram', () => {
    const histogram = createHistogram()
    const wrapped = timerify(add, { histogram })
    wrapped(1, 2)
    wrapped(3, 4)
    expect(histogram.count).toBe(2)
    const node = nodeCreateHistogram()
    node.record(500000)
    expect(histogram.min).toBe(node.min)
    expect(histogram.max).toBe(node.max)
  })

  it('records a call the clock cannot tell from no time as one nanosecond, which a histogram holds', () => {
    const histogram = createHistogram()
    createTimerify(() => 42)(add, { histogram })(1, 2)
    expect(histogram.count).toBe(1)
    expect(histogram.min).toBe(1)
  })

  it('records an asynchronous function when it settles, answers its promise, and passes a rejection through', async () => {
    const histogram = createHistogram()
    const wrapped = timerify(async function slow (): Promise<number> { await Promise.resolve(); return 7 }, { histogram })
    const pending = wrapped() as Promise<number>
    expect(histogram.count).toBe(0)
    expect(await pending).toBe(7)
    expect(histogram.count).toBe(1)
    const failure = new Error('rejected')
    await expect(timerify(async () => { throw failure }, { histogram })()).rejects.toBe(failure)
    expect(histogram.count).toBe(2)
  })

  it('returns what a thenable\'s own `finally` answers, as Node does', () => {
    const make = () => function thenable () { return { finally: (settled: () => void) => { settled(); return 'finally!' } } }
    expect(timerify(make())()).toBe('finally!')
    expect(nodeTimerify(make())()).toBe('finally!')
  })

  const cases: [string, unknown[]][] = [
    ['no function', []], ['a number', [1]], ['null options', [() => {}, null]], ['a number as options', [() => {}, 1]],
    ['an empty object as the histogram', [() => {}, { histogram: {} }]], ['a number as the histogram', [() => {}, { histogram: 1 }]], ['null as the histogram', [() => {}, { histogram: null }]]
  ]
  it.each(cases)('refuses %s as Node does', (_label, args) => {
    const call = (fn: (...args: never[]) => unknown) => () => (fn as unknown as (...rest: unknown[]) => unknown)(...args)
    expect(thrown(call(timerify as never))).toEqual(thrown(call(nodeTimerify as never)))
    expect(thrown(call(timerify as never))).toBeDefined()
  })

  it('takes an undefined histogram, and refuses a histogram that is not the shim\'s own', () => {
    expect(thrown(() => timerify(add, { histogram: undefined }))).toBeUndefined()
    expect(thrown(() => nodeTimerify(add, { histogram: undefined }))).toBeUndefined()
    expect(thrown(() => timerify(add, { histogram: nodeCreateHistogram() }))?.code).toBe('ERR_INVALID_ARG_TYPE')
  })
})

describe('nodeTiming has the shape of Node\'s', () => {
  const source = { now: () => 1234.5, bootstrapComplete: () => 12, loopStart: () => 30, idleTime: () => 4.5 }
  const timing = createNodeTiming(source, NodePerformanceEntry as unknown as { prototype: object })
  const node = nodePerformance.nodeTiming as unknown as Record<string, unknown>
  const flags = (value: object): Record<string, unknown> => Object.fromEntries(Reflect.ownKeys(value).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key) as PropertyDescriptor
    return [String(key), { enumerable: descriptor.enumerable, configurable: descriptor.configurable, writable: descriptor.writable, accessor: descriptor.get !== undefined }]
  }))

  it('has Node\'s own properties in Node\'s order, each as Node defines it', () => {
    expect(Reflect.ownKeys(timing)).toEqual(Reflect.ownKeys(node))
    expect(flags(timing)).toEqual(flags(node))
  })

  it('is an entry of its own class, named as Node\'s is, with the same toJSON keys', () => {
    expect(timing).toBeInstanceOf(NodePerformanceEntry)
    expect((timing as { constructor: { name: string } }).constructor.name).toBe('PerformanceNodeTiming')
    expect(Reflect.ownKeys(Object.getPrototypeOf(timing) as object).map(String)).toEqual(Reflect.ownKeys(Object.getPrototypeOf(node) as object).map(String))
    expect(Object.keys((timing as { toJSON: () => object }).toJSON())).toEqual(Object.keys((node as { toJSON?: () => object }).toJSON!()))
  })

  it('reads its milestones off the source, and has no libuv to count', () => {
    const read = timing as Record<string, unknown>
    expect(read.name).toBe('node')
    expect(read.entryType).toBe('node')
    expect(read.startTime).toBe(0)
    expect(read.duration).toBe(1234.5)
    expect(read.nodeStart).toBe(0)
    expect(read.v8Start).toBe(0)
    expect(read.environment).toBe(12)
    expect(read.bootstrapComplete).toBe(12)
    expect(read.loopStart).toBe(30)
    expect(read.loopExit).toBe(node.loopExit)
    expect(read.idleTime).toBe(4.5)
    expect(read.uvMetricsInfo).toEqual({ loopCount: 0, events: 0, eventsWaiting: 0 })
    expect(Object.keys(read.uvMetricsInfo as object)).toEqual(Object.keys(node.uvMetricsInfo as object))
  })

  it('prints as Node\'s does, field by field', () => {
    const fields = (text: string): string[] => [...text.matchAll(/^\s+(\w+):/gm)].map((match) => match[1] as string)
    expect(nodeInspect(timing).startsWith('PerformanceNodeTiming {')).toBe(true)
    expect(fields(nodeInspect(timing))).toEqual(fields(nodeInspect(node)))
    expect(JSON.parse(JSON.stringify(timing))).toEqual({ name: 'node', entryType: 'node', startTime: 0, duration: 1234.5, nodeStart: 0, v8Start: 0, bootstrapComplete: 12, environment: 12, loopStart: 30, loopExit: -1, idleTime: 4.5 })
  })

  it('stands as a plain object when the page has no PerformanceEntry', () => {
    const bare = createNodeTiming(source, null) as Record<string, unknown>
    expect(bare.name).toBe('node')
    expect(Object.getPrototypeOf(Object.getPrototypeOf(bare) as object)).toBe(Object.prototype)
  })
})

describe('markResourceTiming asserts as Node\'s does, then adds no entry', () => {
  it('has Node\'s length, and a name', () => {
    expect(markResourceTiming.length).toBe(nodePerformance.markResourceTiming.length)
    expect(markResourceTiming.name).toBe('markResourceTiming')
  })

  it.each([['no arguments', []], ['a bad cache mode', [{}, 'x', 'fetch', globalThis, 'bad']], ['a cache mode that is a number', [{}, 'x', 'fetch', globalThis, 1]]])('asserts the cache mode for %s as Node does', (_label, args) => {
    const call = (fn: (...rest: unknown[]) => unknown) => () => fn(...args)
    const node = thrown(call(nodePerformance.markResourceTiming as never))
    expect(node?.code).toBe('ERR_INTERNAL_ASSERTION')
    expect(thrown(call(markResourceTiming as never))).toEqual(node)
  })

  it.each([[''], ['local']])('answers undefined and throws nothing for the cache mode %j, which Node takes', (mode) => {
    const timing = { startTime: 1, endTime: 2 }
    expect(markResourceTiming(timing, 'http://x/', 'fetch', globalThis, mode as '' | 'local', {}, 200)).toBeUndefined()
    expect(thrown(() => markResourceTiming(timing, 'http://x/', 'fetch', globalThis, mode as '' | 'local', {}, 200))).toBeUndefined()
    expect(() => nodePerformance.markResourceTiming(timing as never, 'http://x/', 'fetch', globalThis, mode as '' | 'local', {} as never, 200)).not.toThrow()
  })

  it('adds no entry to the platform\'s timeline', () => {
    const before = globalThis.performance.getEntriesByType('resource').length
    markResourceTiming({ startTime: 1, endTime: 2 }, 'http://x/not-an-entry', 'fetch', globalThis, '', {}, 200)
    expect(globalThis.performance.getEntriesByType('resource')).toHaveLength(before)
    expect(globalThis.performance.getEntriesByName('http://x/not-an-entry')).toEqual([])
  })

  it('lets a fetch implementation that read it once at load call it when each response body ends, as undici does, with nothing thrown', async () => {
    // undici reads `performance.markResourceTiming` once when it loads, then calls the bare function from the end of each body.
    class Performance {}
    installNodeMembers(Performance, pageNodeMembers())
    const read = (Performance.prototype as unknown as { markResourceTiming: typeof markResourceTiming }).markResourceTiming
    const bodyEnds = (): Promise<unknown> => new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(read({ startTime: 1, endTime: 2 }, 'http://x/', 'fetch', globalThis, '', { encodedBodySize: 5, decodedBodySize: 5 }, 200))
        } catch (error) {
          reject(error)
        }
      }, 0)
    })
    await expect(bodyEnds()).resolves.toBeUndefined()
    await expect(bodyEnds()).resolves.toBeUndefined()
  })
})

describe('installNodeMembers defines the members on a class that lacks them', () => {
  const members = (): NodeMembers => ({ timerify: (() => 'timerify') as never, eventLoopUtilization: () => 'elu', nodeTiming: { fake: true }, markResourceTiming: (() => { throw new Error('mark') }) as never })
  const NAMES = ['timerify', 'eventLoopUtilization', 'nodeTiming', 'markResourceTiming'] as const

  it('defines each as Node does: writable, configurable and not enumerable', () => {
    class Fake { now (): number { return 0 } }
    installNodeMembers(Fake, members())
    for (const name of NAMES) {
      const own = Object.getOwnPropertyDescriptor(Fake.prototype, name) as PropertyDescriptor
      const node = Object.getOwnPropertyDescriptor(NodePerformance.prototype, name) as PropertyDescriptor
      expect({ writable: own.writable, enumerable: own.enumerable, configurable: own.configurable }, name).toEqual({ writable: node.writable, enumerable: node.enumerable, configurable: node.configurable })
    }
    expect(Object.keys(Fake.prototype)).toEqual([])
    expect((new Fake() as unknown as Record<string, () => string>).timerify!()).toBe('timerify')
    expect((new Fake() as unknown as Record<string, { fake: boolean }>).nodeTiming).toEqual({ fake: true })
  })

  it('leaves a member the class has, and a class that has them all', () => {
    class Partial { timerify (): string { return 'its own' } }
    installNodeMembers(Partial, members())
    expect(new Partial().timerify()).toBe('its own')
    expect(Object.getOwnPropertyDescriptor(Partial.prototype, 'eventLoopUtilization')).toBeDefined()
    const before = NAMES.map((name) => Object.getOwnPropertyDescriptor(NodePerformance.prototype, name))
    installNodeMembers(NodePerformance, members())
    expect(NAMES.map((name) => Object.getOwnPropertyDescriptor(NodePerformance.prototype, name))).toEqual(before)
  })

  it('leaves a page without the class alone', () => {
    expect(() => installNodeMembers(undefined, members())).not.toThrow()
  })

  it('builds the page\'s own members over its clock, with Node\'s names and lengths', () => {
    const page = pageNodeMembers()
    expect(page.timerify.length).toBe(1)
    expect(page.eventLoopUtilization.length).toBe(2)
    expect(page.markResourceTiming.length).toBe(7)
    expect(typeof page.nodeTiming).toBe('object')
    const wrapped = page.timerify(function sample () { return 9 })
    expect(wrapped()).toBe(9)
  })
})

describe('loopStart is read, not scheduled at load', () => {
  afterEach(() => { vi.restoreAllMocks() })

  /** A loop whose timers wait for the test to fire them. */
  function steppedLoop (): { loop: Parameters<typeof createLoopStart>[0], scheduled: Array<() => void>, clock: { ms: number } } {
    const clock = { ms: 10 }
    const scheduled: Array<() => void> = []
    return { loop: { now: () => clock.ms, setTimeout: (callback) => { scheduled.push(callback); return undefined } }, scheduled, clock }
  }

  it('schedules nothing until it is first read, then one timer, and answers -1 until that timer ran', () => {
    const { loop, scheduled, clock } = steppedLoop()
    const loopStart = createLoopStart(loop)
    expect(scheduled).toHaveLength(0)
    expect(loopStart()).toBe(-1)
    expect(scheduled).toHaveLength(1)
    expect(loopStart()).toBe(-1)
    expect(scheduled).toHaveLength(1)
    clock.ms = 42
    scheduled[0]!()
    expect(loopStart()).toBe(42)
    clock.ms = 90
    expect(loopStart()).toBe(42)
    expect(scheduled).toHaveLength(1)
  })

  it('answers -1 until the first task after the first read has run, then that task\'s time, on the page\'s own timers', async () => {
    const loopStart = createLoopStart()
    expect(loopStart()).toBe(-1)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(loopStart()).toBeGreaterThan(0)
    expect(loopStart()).toBeLessThan(globalThis.performance.now())
  })

  it('is read through the page\'s nodeTiming, field and toJSON alike', () => {
    const { loop, scheduled } = steppedLoop()
    const loopStart = createLoopStart(loop)
    const timing = createNodeTiming({ now: () => 1, bootstrapComplete: () => 2, loopStart, idleTime: () => 0 }, null) as { loopStart: number, toJSON: () => { loopStart: number } }
    expect(scheduled).toHaveLength(0)
    expect(timing.toJSON().loopStart).toBe(-1)
    expect(scheduled).toHaveLength(1)
    expect(timing.loopStart).toBe(-1)
    expect(scheduled).toHaveLength(1)
  })

  it('schedules no timer when perf_hooks, or the page\'s own members, are loaded', async () => {
    vi.resetModules()
    const timers = [vi.spyOn(globalThis, 'setTimeout'), vi.spyOn(globalThis, 'setInterval'), vi.spyOn(globalThis, 'setImmediate')]
    const perfHooks = await import('../perf-hooks.js')
    const fresh = await import('../perf-timing.js')
    const members = fresh.pageNodeMembers()
    expect(typeof perfHooks.createHistogram).toBe('function')
    expect(typeof members.timerify).toBe('function')
    expect(timers.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0])
    const timing = members.nodeTiming as { bootstrapComplete: number, environment: number, duration: number }
    expect(timing.bootstrapComplete).toBeGreaterThan(0)
    expect(timing.environment).toBe(timing.bootstrapComplete)
    expect(timing.duration).toBeGreaterThan(timing.bootstrapComplete)
    expect(timers.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0])
    expect((members.nodeTiming as { loopStart: number }).loopStart).toBe(-1)
    expect(timers[0]!.mock.calls).toHaveLength(1)
  })
})
