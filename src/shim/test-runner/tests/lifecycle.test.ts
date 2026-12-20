import { describe, expect, it } from 'vitest'
import { eventsOf, runSuite, trace } from './support/run-suite.js'

describe('a test that passes', () => {
  it('reports its start, its pass and the root summary, and writes the spec line', async () => {
    const outcome = await runSuite((h) => { void h.test('first', () => {}) })
    expect(trace(outcome)).toEqual(['start first', 'pass first'])
    const summary = eventsOf(outcome, 'test:summary')[0]?.data
    expect(summary.success).toBe(true)
    expect(summary.counts).toMatchObject({ tests: 1, passed: 1, failed: 0 })
    expect(outcome.output).toContain('✔ first')
    expect(outcome.exitCodes).toEqual([])
  })

  it('asks for exit code 1 when a test fails, as Node sets process.exitCode', async () => {
    const outcome = await runSuite((h) => { void h.test('bad', () => { throw new Error('x') }) })
    expect(outcome.exitCodes).toEqual([1])
    expect(outcome.output).toContain('✖ failing tests:')
  })

  it('knows where it was declared', async () => {
    const outcome = await runSuite((h) => { void h.test('here', () => {}) })
    const pass = eventsOf(outcome, 'test:pass')[0]?.data
    expect(pass.file).toMatch(/lifecycle\.test\.ts$/)
    expect(pass.line).toBeTypeOf('number')
    expect(pass.column).toBeTypeOf('number')
  })

  it('lets two harnesses run side by side without sharing a root', async () => {
    const [a, b] = await Promise.all([
      runSuite((h) => { void h.test('only in a', () => {}) }),
      runSuite((h) => { void h.test('only in b', () => { throw new Error('b') }) })
    ])
    expect(trace(a)).toEqual(['start only in a', 'pass only in a'])
    expect(trace(b)).toEqual(['start only in b', 'fail only in b'])
  })
})

describe('what a page cannot follow', () => {
  it('a suite body that declares a test after an await declares it into the root, where Node follows the await into the suite', async () => {
    const outcome = await runSuite((h) => {
      h.describe('async body', async () => {
        await new Promise((resolve) => { setTimeout(resolve, 5) })
        h.it('declared after an await', () => {})
      })
    })
    const enqueued = eventsOf(outcome, 'test:enqueue').map((event) => `${event.data.nesting as number} ${event.data.name as string}`)
    expect(enqueued).toContain('0 declared after an await')
  })

  it('a test declared by a timer after every test settled is never run, where Node waits for the timer', async () => {
    const outcome = await runSuite((h) => {
      void h.test('only test', () => { setTimeout(() => { void h.test('declared by a timer', () => {}) }, 20) })
    })
    expect(trace(outcome)).toEqual(['start only test', 'pass only test'])
  })
})
