import { describe, expect, it, vi } from 'vitest'
import { AsyncResource } from '../../polyfills/async-hooks.js'
import { createHarness } from '../harness.js'
import { type PageEventTarget, type TestRunnerOptions } from '../options.js'
import { eventsOf, runSuite, sink, type Outcome } from './support/run-suite.js'

/**
 * What an error a running test did not catch does, as Node 24.11.1 does it: the test fails with `ERR_TEST_FAILURE` whose
 * `failureType` is `uncaughtException` or `unhandledRejection` and whose `cause` is the error, and an error that belongs to a
 * test that has already ended is a diagnostic of the run and fails nothing (measured with `node --test-reporter=tap`). A page
 * learns of a timer's throw and of an unhandled rejection through its `error` and `unhandledrejection` events, which these
 * tests send to a stand-in for the page the way the browser does: a throw is reported once the callback has returned.
 */

interface FakePage extends PageEventTarget {
  /** Listeners now registered, as `type` names. */
  listening: () => string[]
  dispatch: (type: 'error' | 'unhandledrejection', props: object) => Event
}

function fakePage (): FakePage {
  const target = new EventTarget()
  const listening: string[] = []
  return {
    addEventListener: (type, listener) => { listening.push(type); target.addEventListener(type, listener) },
    removeEventListener: (type, listener) => {
      const at = listening.indexOf(type)
      if (at !== -1) listening.splice(at, 1)
      target.removeEventListener(type, listener)
    },
    listening: () => [...listening],
    dispatch: (type, props) => {
      const event = Object.assign(new Event(type, { cancelable: true }), props)
      target.dispatchEvent(event)
      return event
    }
  }
}

/** A callback scheduled from the code that runs now, as the page's wrapped `setTimeout` makes one: a resource of the running test. */
const scheduleTimer = (): AsyncResource => new AsyncResource('Timeout')

/** What the browser does when that callback throws: the callback ends, then the page reports the error. */
function throwFrom (timer: AsyncResource, page: FakePage, error: unknown): Event {
  try {
    timer.runInAsyncScope(() => { throw error })
  } catch { /* the browser catches it and reports it */ }
  return page.dispatch('error', { error, message: String(error) })
}

const nextTask = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 5)) }

/** Past a timer and the microtask checkpoint after it, where the page has no callback to say whose it is: where an unhandled rejection is reported. */
const idle = async (): Promise<void> => {
  await nextTask()
  await Promise.resolve()
  await Promise.resolve()
}

async function run (page: FakePage, declare: Parameters<typeof runSuite>[0], concurrency?: number): Promise<Outcome> {
  return await runSuite(declare, { pageEvents: page, ...(concurrency === undefined ? {} : { concurrency }) })
}

const failures = (outcome: Outcome): Array<{ name: string, failureType: unknown, cause: unknown }> =>
  eventsOf(outcome, 'test:fail').map((event) => ({ name: event.data.name as string, failureType: event.data.details.error.failureType, cause: event.data.details.error.cause }))

/** The run asked for exit code 1, as Node's sets `process.exitCode` for a diagnostic of this kind and again for the summary. */
const failedExit = (outcome: Outcome): boolean => outcome.exitCodes.length > 0 && outcome.exitCodes.every((code) => code === 1)

const diagnostics = (outcome: Outcome): string[] => eventsOf(outcome, 'test:diagnostic').map((event) => event.data.message as string)

describe('an error thrown from a test\'s timer', () => {
  it('fails the test that scheduled it, with Node\'s failure type, and the next test passes', async () => {
    const page = fakePage()
    const late = new Error('late')
    const outcome = await run(page, (h) => {
      void h.test('throws from its timer', async () => {
        const timer = scheduleTimer()
        await nextTask()
        throwFrom(timer, page, late)
        await nextTask()
      })
      void h.test('after', () => {})
    })
    expect(failures(outcome)).toEqual([{ name: 'throws from its timer', failureType: 'uncaughtException', cause: late }])
    expect(eventsOf(outcome, 'test:pass').map((event) => event.data.name)).toEqual(['after'])
    expect(outcome.exitCodes).toEqual([1])
  })

  it('names a test that has ended in a diagnostic, and fails neither it nor the test that is running', async () => {
    const page = fakePage()
    let timerOfA: AsyncResource | undefined
    const outcome = await run(page, (h) => {
      void h.test('A sync, timer throws later', () => { timerOfA = scheduleTimer() })
      void h.test('B waits', async () => {
        await nextTask()
        throwFrom(timerOfA as AsyncResource, page, new Error('t'))
        await nextTask()
      })
    })
    expect(failures(outcome)).toEqual([])
    const [message] = diagnostics(outcome).filter((text) => text.includes('asynchronous activity'))
    expect(message).toMatch(/^Error: Test "A sync, timer throws later" at .*uncaught\.test\.ts:\d+:\d+ generated asynchronous activity after the test ended\. This activity created the error "Error: t" and would have caused the test to fail, but instead triggered an uncaughtException event\.$/)
    expect(failedExit(outcome)).toBe(true)
  })

  it('fails the subtest that scheduled it, not the test that holds it', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      void h.test('parent', async (t: any) => {
        await t.test('sub1', async () => {
          const timer = scheduleTimer()
          await nextTask()
          throwFrom(timer, page, new Error('in sub'))
          await nextTask()
        })
        await t.test('sub2', () => {})
      })
    })
    expect(failures(outcome).map((entry) => `${entry.name} ${String(entry.failureType)}`)).toEqual(['sub1 uncaughtException', 'parent subtestsFailed'])
  })

  it('leaves the event to the page: the runner neither cancels it nor stops it', async () => {
    const page = fakePage()
    let event: Event | undefined
    await run(page, (h) => {
      void h.test('throws', async () => {
        const timer = scheduleTimer()
        event = throwFrom(timer, page, new Error('seen by the page too'))
        await nextTask()
      })
    })
    expect(event?.defaultPrevented).toBe(false)
  })

  it('says "Script error." when the page withholds the error', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      void h.test('cross origin', async () => {
        await idle()
        page.dispatch('error', { error: null, message: 'Script error.' })
        await nextTask()
      })
    })
    const [failure] = failures(outcome)
    expect(failure?.failureType).toBe('uncaughtException')
    expect((failure?.cause as Error).message).toBe('Script error.')
  })
})

describe('a rejection a test leaves unhandled', () => {
  it('fails the test that is running, with Node\'s failure type, and the next test passes', async () => {
    const page = fakePage()
    const reason = new Error('unhandled')
    const outcome = await run(page, (h) => {
      void h.test('rejects unhandled', async () => {
        await idle()
        page.dispatch('unhandledrejection', { reason })
        await nextTask()
      })
      void h.test('after', () => {})
    })
    expect(failures(outcome)).toEqual([{ name: 'rejects unhandled', failureType: 'unhandledRejection', cause: reason }])
    expect(eventsOf(outcome, 'test:pass').map((event) => event.data.name)).toEqual(['after'])
    expect(outcome.exitCodes).toEqual([1])
  })

  it('fails with a reason that is not an error as Node does: the value is the failure', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      void h.test('string', async () => { await idle(); page.dispatch('unhandledrejection', { reason: 'plain string' }); await nextTask() })
      void h.test('undefined', async () => { await idle(); page.dispatch('unhandledrejection', { reason: undefined }); await nextTask() })
    })
    expect(failures(outcome).map((entry) => [entry.name, entry.failureType, entry.cause])).toEqual([
      ['string', 'unhandledRejection', 'plain string'],
      ['undefined', 'unhandledRejection', undefined]
    ])
  })

  it('fails the innermost test that is running', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      void h.test('parent', async (t: any) => {
        await t.test('child', async () => {
          await idle()
          page.dispatch('unhandledrejection', { reason: new Error('inside the child') })
          await nextTask()
        })
      })
    })
    expect(failures(outcome).map((entry) => `${entry.name} ${String(entry.failureType)}`)).toEqual(['child unhandledRejection', 'parent subtestsFailed'])
  })

  it('is a diagnostic when several tests run at once, since the page cannot say which one made it', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      void h.test('a', async () => { await idle(); await idle() })
      void h.test('b', async () => {
        await idle()
        page.dispatch('unhandledrejection', { reason: new Error('which one') })
        await nextTask()
      })
    }, 2)
    expect(failures(outcome)).toEqual([])
    expect(diagnostics(outcome)).toContain('Error: A resource generated asynchronous activity while 2 tests were running, so the runner cannot tell which one it came from. This activity created the error "Error: which one" which triggered an unhandledRejection event, caught by the test runner.')
    expect(failedExit(outcome)).toBe(true)
  })

  it('is left to the page as well', async () => {
    const page = fakePage()
    let event: Event | undefined
    await run(page, (h) => { void h.test('rejects', async () => { await idle(); event = page.dispatch('unhandledrejection', { reason: new Error('x') }); await nextTask() }) })
    expect(event?.defaultPrevented).toBe(false)
  })
})

describe('the page listeners', () => {
  it('are added when the first test is declared and removed when the run ends', async () => {
    const page = fakePage()
    const harness = createHarness({ processEvents: false, pageEvents: page, reporters: [{ reporter: 'spec', destination: sink() }] })
    expect(page.listening()).toEqual([])
    void harness.test('first', () => {})
    expect(page.listening()).toEqual(['error', 'unhandledrejection'])
    await harness.finished()
    expect(page.listening()).toEqual([])
  })

  it('default to the global object of a page, unless process events are off or the page is not to be heard', async () => {
    const page = fakePage()
    vi.stubGlobal('addEventListener', page.addEventListener)
    vi.stubGlobal('removeEventListener', page.removeEventListener)
    try {
      const heard = async (options: TestRunnerOptions): Promise<string[]> => {
        const seen: string[] = []
        await runSuite((h) => { void h.test('t', () => { seen.push(...page.listening()) }) }, options)
        return seen
      }
      expect(await heard({ processEvents: true })).toEqual(['error', 'unhandledrejection'])
      expect(await heard({ processEvents: true, pageEvents: false })).toEqual([])
      expect(await heard({ processEvents: false })).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('hear an error that no running test owns as a diagnostic of the run', async () => {
    const page = fakePage()
    const outcome = await run(page, (h) => {
      // A callback scheduled before the run, by no test.
      const stranger = scheduleTimer()
      void h.test('only', async () => {
        await nextTask()
        throwFrom(stranger, page, new Error('from nobody'))
        await nextTask()
      })
    })
    expect(failures(outcome)).toEqual([])
    expect(diagnostics(outcome)).toContain('Error: A resource generated asynchronous activity after the test ended. This activity created the error "Error: from nobody" which triggered an uncaughtException event, caught by the test runner.')
  })
})

describe('an error from setImmediate or process.nextTick', () => {
  it('fails the test that scheduled the callback, as the process\'s uncaughtException does', async () => {
    const before = new Set(process.listeners('uncaughtException'))
    const late = new Error('from nextTick')
    const outcome = await runSuite((h) => {
      void h.test('nextTick throws', async () => {
        const tick = scheduleTimer()
        await nextTask()
        // The shim reports a callback's throw to the process's listeners once it has returned.
        const [listener] = process.listeners('uncaughtException').filter((entry) => !before.has(entry))
        try { tick.runInAsyncScope(() => { throw late }) } catch (error) { (listener as (error: unknown) => void)(error) }
        await nextTask()
      })
      void h.test('after', () => {})
    }, { processEvents: true })
    expect(failures(outcome)).toEqual([{ name: 'nextTick throws', failureType: 'uncaughtException', cause: late }])
    expect(eventsOf(outcome, 'test:pass').map((event) => event.data.name)).toEqual(['after'])
  })
})
