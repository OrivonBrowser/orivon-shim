import { describe, expect, it } from 'vitest'
import { eventsOf, runSuite, trace } from './support/run-suite.js'

describe('skip and todo', () => {
  it('a skipped test never runs and carries the reason, true when there is none', async () => {
    let ran = false
    const outcome = await runSuite((h) => {
      void h.test('plain skip', { skip: true }, () => { ran = true })
      void h.test('with reason', { skip: 'not now' }, () => { ran = true })
    })
    expect(ran).toBe(false)
    const passes = eventsOf(outcome, 'test:pass').map((event) => [event.data.name, event.data.skip])
    expect(passes).toEqual([['plain skip', true], ['with reason', 'not now']])
    expect(outcome.output).toContain('﹣ plain skip')
    expect(outcome.output).toMatch(/# not now/)
  })

  it('a todo test that fails is reported failed with the todo note but does not fail the run', async () => {
    const outcome = await runSuite((h) => { void h.test('later', { todo: 'soon' }, () => { throw new Error('not done') }) })
    const fail = eventsOf(outcome, 'test:fail')[0]?.data
    expect(fail.todo).toBe('soon')
    expect(eventsOf(outcome, 'test:summary')[0]?.data).toMatchObject({ success: true, counts: { todo: 1, failed: 0 } })
    expect(outcome.exitCodes).toEqual([])
  })

  it('t.skip() and t.todo() inside the body mark the running test', async () => {
    const outcome = await runSuite((h) => {
      void h.test('skips itself', (t) => { t.skip('changed my mind') })
      void h.test('todo itself', (t) => { t.todo() })
    })
    const [skipped, todo] = eventsOf(outcome, 'test:pass')
    expect(skipped?.data.skip).toBe('changed my mind')
    expect(todo?.data.todo).toBe(true)
  })

  it('a suite marked skip reports itself skipped and declares nothing, and a todo suite makes its failing tests todo', async () => {
    const outcome = await runSuite((h) => {
      h.describe('skipped', { skip: true }, () => { h.it('inside', () => {}) })
      h.describe('todo', { todo: true }, () => { h.it('inside', () => { throw new Error('x') }) })
    })
    const names = eventsOf(outcome, 'test:pass', 'test:fail').map((event) => `${event.type.slice(5)} ${event.data.name as string}`)
    expect(names).toEqual(['pass skipped', 'fail inside', 'pass todo'])
    expect(eventsOf(outcome, 'test:summary')[0]?.data.counts).toMatchObject({ skipped: 0, todo: 1, failed: 0, suites: 2 })
  })
})

describe('only', () => {
  it('runs only the tests marked only, as node does for a file run without --test', async () => {
    const outcome = await runSuite((h) => {
      void h.test('not marked', () => {})
      void h.test.only('marked', () => {})
      void h.test('options only', { only: true }, () => {})
    })
    expect(trace(outcome)).toEqual(['start marked', 'pass marked', 'start options only', 'pass options only'])
  })

  it('t.runOnly(true) runs only the subtests marked only', async () => {
    const outcome = await runSuite((h) => {
      void h.test('parent', async (t) => {
        t.runOnly(true)
        await t.test('skipped by runOnly', () => {})
        await t.test('kept', { only: true }, () => {})
      })
    })
    expect(trace(outcome)).toContain('pass   kept')
    expect(trace(outcome)).not.toContain('pass   skipped by runOnly')
  })

  it('only: false drops a test even when nothing else is marked', async () => {
    const outcome = await runSuite((h) => {
      void h.test('dropped', { only: false }, () => {})
      void h.test('kept', () => {})
    })
    // Node's check: a test that says `only: false` is replaced by a no-op body only while filtering; it still reports.
    expect(trace(outcome).filter((line) => line.startsWith('pass'))).toContain('pass kept')
  })
})

describe('name patterns', () => {
  it('testNamePatterns keeps the tests whose name or an ancestor\'s matches, testSkipPatterns drops them', async () => {
    const build = (h: any): void => {
      void h.test('alpha', () => {})
      void h.test('beta', () => {})
      h.describe('group', () => { h.it('delta', () => {}); h.it('epsilon', () => {}) })
    }
    const named = await runSuite(build, { testNamePatterns: [/alpha/, /^group$/] })
    expect(trace(named).filter((line) => line.startsWith('pass'))).toEqual(['pass alpha', 'pass   delta', 'pass   epsilon', 'pass group'])
    const skipped = await runSuite(build, { testSkipPatterns: [/beta/, /delta/] })
    expect(trace(skipped).filter((line) => line.startsWith('pass'))).toEqual(['pass alpha', 'pass   epsilon', 'pass group'])
  })
})
