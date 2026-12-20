import { describe, expect, it } from 'vitest'
import { eventsOf, runSuite } from './support/run-suite.js'

const failure = async (declare: (h: any) => void): Promise<{ failureType: string, message: string } | undefined> => {
  const outcome = await runSuite((h) => { declare(h) })
  const error = eventsOf(outcome, 'test:fail')[0]?.data.details.error
  return error === undefined ? undefined : { failureType: error.failureType, message: error.message }
}

describe('t.plan', () => {
  it('passes when exactly the planned number of assertions ran', async () => {
    expect(await failure((h) => { void h.test('met', (t: any) => { t.plan(2); t.assert.ok(true); t.assert.strictEqual(1, 1) }) })).toBeUndefined()
  })

  it('fails with Node\'s words when there were too few or too many', async () => {
    expect(await failure((h) => { void h.test('few', (t: any) => { t.plan(2); t.assert.ok(true) }) })).toEqual({ failureType: 'testCodeFailure', message: 'plan expected 2 assertions but received 1' })
    expect(await failure((h) => { void h.test('many', (t: any) => { t.plan(1); t.assert.ok(true); t.assert.ok(true) }) })).toEqual({ failureType: 'testCodeFailure', message: 'plan expected 1 assertions but received 2' })
  })

  it('counts a subtest as one planned step', async () => {
    expect(await failure((h) => { void h.test('sub', async (t: any) => { t.plan(1); await t.test('inner', () => {}) }) })).toBeUndefined()
  })

  it('cannot be set twice', async () => {
    expect(await failure((h) => { void h.test('twice', (t: any) => { t.plan(1); t.plan(1) }) })).toEqual({ failureType: 'testCodeFailure', message: 'cannot set plan more than once' })
  })

  it('waits for late assertions with wait, up to the time given', async () => {
    expect(await failure((h) => { void h.test('waits', async (t: any) => { t.plan(2, { wait: true }); setTimeout(() => { t.assert.ok(true); t.assert.ok(true) }, 10) }) })).toBeUndefined()
    expect(await failure((h) => { void h.test('gives up', async (t: any) => { t.plan(2, { wait: 20 }); t.assert.ok(true) }) })).toEqual({ failureType: 'testTimeoutFailure', message: 'plan timed out after 20ms with 1 assertions when expecting 2' })
  })

  it('takes the plan from the test option', async () => {
    expect(await failure((h) => { void h.test('option', { plan: 2 }, (t: any) => { t.assert.ok(true) }) })).toEqual({ failureType: 'testCodeFailure', message: 'plan expected 2 assertions but received 1' })
  })

  it('refuses a plan that is not an unsigned integer, and a wait that is neither boolean nor number', async () => {
    const messages: string[] = []
    await runSuite((h) => {
      void h.test('bad', (t: any) => {
        for (const attempt of [() => { t.plan(-1) }, () => { t.plan(1, { wait: 'x' }) }]) {
          try { attempt() } catch (error) { messages.push((error as Error).message) }
        }
      })
    })
    expect(messages).toEqual([
      'The value of "count" is out of range. It must be >= 0 && <= 4294967295. Received -1',
      'The "options.wait" property must be one of type boolean or number. Received type string (\'x\')'
    ])
  })
})
