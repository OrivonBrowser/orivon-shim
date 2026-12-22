import { describe, expect, it } from 'vitest'
import { getAssertionMap, register } from '../assert.js'
import { eventsOf, runSuite } from './support/run-suite.js'

describe('t.assert', () => {
  it('carries the assert module\'s own assertions under the names Node copies, and ok', async () => {
    let names: string[] = []
    await runSuite((h) => { void h.test('names', (t) => { names = Object.keys(t.assert) }) })
    // Node 24.11.1 gives a test context these seventeen, then `snapshot` and `fileSnapshot` (lazyAssertObject in snapshot.ts adds them), then `ok`, which it builds itself.
    expect(names).toEqual([
      'deepEqual', 'deepStrictEqual', 'doesNotMatch', 'doesNotReject', 'doesNotThrow', 'equal', 'fail', 'ifError', 'match',
      'notDeepEqual', 'notDeepStrictEqual', 'notEqual', 'notStrictEqual', 'partialDeepStrictEqual', 'rejects', 'strictEqual', 'throws', 'snapshot', 'fileSnapshot', 'ok'
    ])
  })

  it('fails the test with the assertion error, named by its code and operator', async () => {
    const outcome = await runSuite((h) => { void h.test('fails', (t) => { t.assert.strictEqual(1, 2) }) })
    const error = eventsOf(outcome, 'test:fail')[0]?.data.details.error
    expect(error.failureType).toBe('testCodeFailure')
    expect(error.cause.code).toBe('ERR_ASSERTION')
    expect(error.cause.operator).toBe('strictEqual')
    expect(error.cause.actual).toBe(1)
    expect(error.cause.expected).toBe(2)
  })

  it('t.assert.ok() with no argument says so, as Node\'s does', async () => {
    const outcome = await runSuite((h) => { void h.test('empty', (t) => { t.assert.ok() }) })
    expect(eventsOf(outcome, 'test:fail')[0]?.data.details.error.cause.message).toBe('No value argument passed to `assert.ok()`')
  })
})

describe('assert.register', () => {
  it('adds an assertion to every test context made afterwards, run with the context as `this`', async () => {
    let context: unknown
    register('isOdd', function (this: unknown, value: unknown) { context = this; if ((value as number) % 2 === 0) throw new Error('even') })
    try {
      const outcome = await runSuite((h) => {
        void h.test('odd', (t) => { t.assert.isOdd(3) })
        void h.test('even', (t) => { t.assert.isOdd(2) })
      })
      expect(eventsOf(outcome, 'test:pass').map((event) => event.data.name)).toEqual(['odd'])
      expect(eventsOf(outcome, 'test:fail').map((event) => event.data.name)).toEqual(['even'])
      expect(context).toBeDefined()
    } finally {
      getAssertionMap().delete('isOdd')
    }
  })

  it('counts a registered assertion toward the plan', async () => {
    register('always', () => {})
    try {
      const outcome = await runSuite((h) => { void h.test('plan', (t) => { t.plan(2); t.assert.always(); t.assert.always() }) })
      expect(eventsOf(outcome, 'test:fail')).toEqual([])
    } finally {
      getAssertionMap().delete('always')
    }
  })

  it('refuses a name that is not a string and a function that is not one, as Node words it', () => {
    expect(() => { register(1 as never, () => {}) }).toThrow('The "name" argument must be of type string. Received type number (1)')
    expect(() => { register('x', 'y' as never) }).toThrow('The "fn" argument must be of type function. Received type string (\'y\')')
  })
})
