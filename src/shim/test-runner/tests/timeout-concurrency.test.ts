import { describe, expect, it } from 'vitest'
import { eventsOf, runSuite } from './support/run-suite.js'

describe('timeouts', () => {
  it('a test that outlives its timeout fails with Node\'s message and is cancelled', async () => {
    const outcome = await runSuite((h) => { void h.test('slow', { timeout: 20 }, () => new Promise(() => {})) })
    const fail = eventsOf(outcome, 'test:fail')[0]?.data
    expect(fail.details.error.failureType).toBe('testTimeoutFailure')
    expect(fail.details.error.message).toBe('test timed out after 20ms')
    expect(eventsOf(outcome, 'test:summary')[0]?.data.counts.cancelled).toBe(1)
  })

  it('aborts the test\'s signal when it times out', async () => {
    let aborted = false
    await runSuite((h) => { void h.test('slow', { timeout: 15 }, (t) => { t.signal.addEventListener('abort', () => { aborted = true }); return new Promise(() => {}) }) })
    expect(aborted).toBe(true)
  })

  it('a timeout on the harness is every test\'s default, and one of Infinity means none', async () => {
    const outcome = await runSuite((h) => {
      void h.test('inherits', () => new Promise(() => {}))
      void h.test('opts out', { timeout: Infinity }, () => {})
    }, { timeout: 15 })
    const results = eventsOf(outcome, 'test:pass', 'test:fail').map((event) => `${event.type} ${event.data.name as string}`)
    expect(results).toEqual(['test:fail inherits', 'test:pass opts out'])
  })

  it('refuses a timeout outside 0 to 2147483647, as Node words it', async () => {
    const outcome = await runSuite((h) => {
      let message = ''
      try { void h.test('bad', { timeout: -1 }, () => {}) } catch (error) { message = (error as Error).message }
      void h.test('records', (t) => { t.diagnostic(message) })
    })
    expect(eventsOf(outcome, 'test:diagnostic').some((event) => event.data.message === 'The value of "options.timeout" is out of range. It must be >= 0 && <= 2147483647. Received -1')).toBe(true)
  })
})

describe('concurrency', () => {
  const run = async (concurrency: number | boolean | undefined): Promise<string[]> => {
    const log: string[] = []
    // With more than one at once, `a` is held until `c` has ended: no timer decides which of the two ends first.
    let cEnded = (): void => {}
    const afterC = new Promise<void>((resolve) => { cEnded = resolve })
    await runSuite((h) => {
      void h.test('parent', concurrency === undefined ? {} : { concurrency }, async (t) => {
        const sub = (name: string): Promise<void> => t.test(name, async () => {
          log.push(`start ${name}`)
          await (name === 'a' && concurrency !== undefined ? afterC : new Promise((resolve) => { setTimeout(resolve, 2) }))
          log.push(`end ${name}`)
          if (name === 'c') cEnded()
        })
        await Promise.all([sub('a'), sub('b'), sub('c')])
      })
    })
    return log
  }

  it('runs subtests one at a time by default', async () => {
    expect(await run(undefined)).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
  })

  it('runs as many at once as concurrency says, the next starting when one ends', async () => {
    expect(await run(2)).toEqual(['start a', 'start b', 'end b', 'start c', 'end c', 'end a'])
  })

  it('reports in declaration order however they finish', async () => {
    const outcome = await runSuite((h) => {
      void h.test('parent', { concurrency: 2 }, async (t) => {
        await Promise.all([t.test('slow', () => new Promise((resolve) => { setTimeout(resolve, 20) })), t.test('fast', () => {})])
      })
    })
    expect(eventsOf(outcome, 'test:pass').map((event) => event.data.name)).toEqual(['slow', 'fast', 'parent'])
  })

  it('refuses a concurrency that is not a positive integer or a boolean', async () => {
    await runSuite((h) => {
      expect(() => { void h.test('x', { concurrency: 'many' as never }, () => {}) }).toThrow('The "options.concurrency" property must be one of type boolean or number. Received type string (\'many\')')
      expect(() => { void h.test('x', { concurrency: 1.5 }, () => {}) }).toThrow('The value of "options.concurrency" is out of range. It must be an integer. Received 1.5')
      expect(() => { void h.test('x', { concurrency: -1 }, () => {}) }).toThrow('The value of "options.concurrency" is out of range. It must be >= 1 && <= 4294967295. Received -1')
      void h.test('ok', () => {})
    })
  })
})
