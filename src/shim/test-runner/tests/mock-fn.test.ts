import { describe, expect, it } from 'vitest'
import { MockTracker } from '../mock.js'
import { nodeLog, scenarioNames, shimLog } from './support/mock-fixtures.js'
import { eventsOf, runSuite } from './support/run-suite.js'

/**
 * `mock.fn()` and the mock function's `mock` context, held to Node 24.11.1: each scenario of support/mock-scenarios.ts
 * returns a log of what a tracker did, and the shim's log is Node's, field for field: the recorded calls, the
 * `onCall` counting, `times`, `restore`, the proxy's own keys and every argument error's code and message.
 */
describe('mock.fn() held to Node', () => {
  for (const name of scenarioNames('fn-')) {
    it(name, async () => {
      expect(await shimLog(name)).toEqual(nodeLog(name))
    })
  }
})

describe('the mock function, beyond the scenarios', () => {
  it('records a call that was made by an async function with its promise as the result', async () => {
    const tracker = new MockTracker()
    const spy = tracker.fn(async (value: number) => value * 2)
    const result = spy(21)
    expect(result).toBeInstanceOf(Promise)
    expect(await result).toBe(42)
    expect(spy.mock.calls[0].result).toBe(result)
    tracker.reset()
  })

  it('hides trackCall and nextImpl, which only the proxy calls', () => {
    const tracker = new MockTracker()
    const spy = tracker.fn()
    expect('trackCall' in spy.mock).toBe(false)
    expect('nextImpl' in spy.mock).toBe(false)
    tracker.reset()
  })

  it('runs the implementation with the call\'s own this and arguments', () => {
    const tracker = new MockTracker()
    const seen: unknown[] = []
    const spy = tracker.fn(function (this: unknown, ...args: unknown[]) { seen.push(this, args) })
    const self = {}
    spy.call(self, 1, 2)
    expect(seen).toEqual([self, [1, 2]])
    tracker.reset()
  })
})

describe('t.mock', () => {
  it('is a tracker of the test\'s own, made on first use and reset when the test ends', async () => {
    const object = { run: () => 'original' }
    const original = object.run
    let during = ''
    let tracker: unknown
    const outcome = await runSuite((harness) => {
      void harness.test('mocks', (t: any) => {
        tracker = t.mock
        t.mock.method(object, 'run', () => 'mocked')
        during = object.run()
      })
    })
    expect(eventsOf(outcome, 'test:fail')).toEqual([])
    expect(tracker).toBeInstanceOf(MockTracker)
    expect(during).toBe('mocked')
    expect(object.run).toBe(original)
  })
})
