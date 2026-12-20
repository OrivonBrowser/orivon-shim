import { describe, expect, it } from 'vitest'
import timersPromises from '../../polyfills/timers-promises.js'
import { MockTracker } from '../mock.js'
import { MockTimers } from '../mock-timers.js'
import { PriorityQueue } from '../priority-queue.js'
import { nodeLog, scenarioNames, shimLog } from './support/mock-fixtures.js'

/**
 * `mock.timers` held to Node 24.11.1: each scenario of support/mock-scenarios.ts logs what a clock does (the order timers run
 * in, what `tick`, `runAll`, `setTime` and `reset` leave behind, the `Date` that stands in, every argument error), and the
 * shim's log is Node's. `timers/promises` of this base has neither `scheduler` nor `setInterval`, so the scenario that
 * replaces them runs with stand-ins for what that module will hold.
 */
describe('mock.timers held to Node', () => {
  for (const name of scenarioNames('timers-')) {
    if (name === 'timers-promises-extra') continue
    it(name, async () => {
      expect(await shimLog(name)).toEqual(nodeLog(name))
    })
  }

  it('timers-promises-extra, over timers/promises members the module does not have yet', async () => {
    const promises = timersPromises as unknown as Record<string, unknown>
    promises.scheduler = { wait: async () => {} }
    promises.setInterval = async function * () {}
    try {
      expect(await shimLog('timers-promises-extra')).toEqual(nodeLog('timers-promises-extra'))
    } finally {
      delete promises.scheduler
      delete promises.setInterval
    }
    expect(Object.hasOwn(promises, 'scheduler')).toBe(false)
    expect(Object.hasOwn(promises, 'setInterval')).toBe(false)
  })

  it('tracker-shape: Node\'s members, and mock.module besides', async () => {
    const log = await shimLog('tracker-shape') as { protoNames: string[] }
    expect(log.protoNames).toContain('module')
    log.protoNames = log.protoNames.filter((name) => name !== 'module')
    expect(log).toEqual(nodeLog('tracker-shape'))
  })
})

describe('MockTimers beyond the scenarios', () => {
  it('scheduler.wait is accepted, and replaces nothing when timers/promises has no scheduler', () => {
    const timers = new MockTimers()
    const before = globalThis.setTimeout
    timers.enable({ apis: ['scheduler.wait'] })
    expect(globalThis.setTimeout).toBe(before)
    timers.reset()
  })

  it('puts back a member that did not exist before, by removing it', () => {
    const promises = timersPromises as unknown as Record<string, unknown>
    expect(Object.hasOwn(promises, 'setInterval')).toBe(false)
    const timers = new MockTimers()
    timers.enable({ apis: ['setInterval'] })
    expect(typeof promises.setInterval).toBe('function')
    timers.reset()
    expect(Object.hasOwn(promises, 'setInterval')).toBe(false)
  })

  it('belongs to its tracker: a tracker resets its own timers only', () => {
    const one = new MockTracker()
    const two = new MockTracker()
    const real = globalThis.setTimeout
    one.timers.enable({ apis: ['setTimeout'] })
    two.reset()
    expect(globalThis.setTimeout).not.toBe(real)
    one.reset()
    expect(globalThis.setTimeout).toBe(real)
  })

  it('stays clear of the test runner\'s own timers: a test timeout fires on real time while the page\'s clock is mocked', async () => {
    const { runSuite, eventsOf } = await import('./support/run-suite.js')
    const outcome = await runSuite((harness) => {
      void harness.test('times out under mock timers', { timeout: 30 }, async (t: any) => {
        t.mock.timers.enable({ apis: ['setTimeout'] })
        await new Promise<void>(() => {})
      })
    })
    const failure = eventsOf(outcome, 'test:fail')[0]?.data.details.error
    expect(failure.failureType).toBe('testTimeoutFailure')
    expect(globalThis.setTimeout.name).not.toBe('bound createTimer')
  })
})

describe('the priority queue the clock keeps its timers in', () => {
  it('shifts in the order the comparator gives and tells a node where it sits', () => {
    const positions = new Map<number, number>()
    const queue = new PriorityQueue<number>((a, b) => a - b, (node, position) => { positions.set(node, position) })
    for (const value of [5, 3, 8, 1, 9, 2]) queue.insert(value)
    expect(queue.peek()).toBe(1)
    expect(positions.get(1)).toBe(1)
    queue.removeAt(positions.get(8) as number)
    const out: number[] = []
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) out.push(next)
    expect(out).toEqual([1, 2, 3, 5, 9])
    expect(queue.peek()).toBeUndefined()
    expect(queue.shift()).toBeUndefined()
  })
})

describe('an api named twice', () => {
  it('is replaced once and put back by reset (Node stores the replacement as the original and leaves it in place)', () => {
    const timers = new MockTimers()
    const real = globalThis.setTimeout
    timers.enable({ apis: ['setTimeout', 'setTimeout'] })
    expect(globalThis.setTimeout).not.toBe(real)
    timers.reset()
    expect(globalThis.setTimeout).toBe(real)
  })
})
