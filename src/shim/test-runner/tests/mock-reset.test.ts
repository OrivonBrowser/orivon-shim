import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHarness } from '../harness.js'
import { sink } from './support/run-suite.js'

/**
 * What the module's own `mock` leaves in the page. Node's process exits where a run ends, so a mock a failing test never reset
 * (`mock.timers.reset()` comes after the assertion that threw) dies with it; a page goes on running, so the run resets the
 * module's tracker as it ends. A test's `t.mock` is reset when the test ends and needs nothing here.
 */

describe('the end of a run', () => {
  it('calls afterRun once, after the summary and before finished() resolves, whether or not a test failed', async () => {
    const calls: string[] = []
    const harness = createHarness({
      processEvents: false,
      setExitCode: () => {},
      reporters: [{ reporter: 'spec', destination: sink() }],
      afterRun: () => { calls.push('afterRun') }
    })
    harness.reporter.on('data', (event: { type: string }) => { if (event.type === 'test:summary') calls.push('summary') })
    void harness.test('fails', () => { throw new Error('x') })
    await harness.finished()
    expect(calls).toEqual(['summary', 'afterRun'])
  })
})

describe('the module\'s own mock', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.resetModules(); process.exitCode = undefined })

  it('gives the page its own setTimeout and methods back when the run ends, though the test threw before mock.timers.reset()', async () => {
    vi.resetModules()
    // The default harness reports to process.stdout and sets process.exitCode, as it does in a page.
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const realSetTimeout = globalThis.setTimeout
    const target = { greet: () => 'real' }
    const realGreet = target.greet
    const { default: nodeTest } = await import('../index.js')
    const { defaultHarness } = await import('../harness.js')
    const test = nodeTest as unknown as (name: string, fn: () => void) => void
    const { mock } = nodeTest as unknown as { mock: { reset: () => void, timers: { enable: (options: object) => void }, method: (object: object, name: string, fn: () => string) => void } }
    const during: boolean[] = []
    test('mocks, then throws before it can reset', () => {
      mock.timers.enable({ apis: ['setTimeout'] })
      mock.method(target, 'greet', () => 'mocked')
      during.push(globalThis.setTimeout !== realSetTimeout, target.greet() === 'mocked')
      throw new Error('an assertion failed first')
    })
    try {
      await defaultHarness.finished()
      expect(during).toEqual([true, true])
      expect(globalThis.setTimeout).toBe(realSetTimeout)
      expect(target.greet).toBe(realGreet)
      let fired = false
      await new Promise<void>((resolve) => { setTimeout(() => { fired = true; resolve() }, 5) })
      expect(fired).toBe(true)
    } finally {
      // Whatever the run left, the rest of this file's tests (and vitest's own timers) get the real functions back.
      mock.reset()
    }
  })
})
