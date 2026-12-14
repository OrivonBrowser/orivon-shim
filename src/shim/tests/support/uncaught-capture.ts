// What reaches the process as Node's uncaught exception, and what is left as an unhandled rejection, while a test
// runs. Under vitest the process is Node's: a listener of 'uncaughtException' a test adds is what tells vitest the
// test handles it (vitest's own listener stands down when there is another), and the same holds for
// 'unhandledRejection'. In the page the shim's process takes the place of Node's (../../globals.ts).
//
// Node also reports a throw of a microtask or a timer as an uncaught exception, and the page does not: the page's
// process hears only what leaves `process.nextTick` (../../globals.ts), and anything else thrown outside a promise
// reaches only the window's 'error' event. So the capture also records which uncaught values left through
// `process.nextTick`, and `windowOnly` is the rest: what an app's `process.on('uncaughtException')` would not hear.

import { expect } from 'vitest'

export interface UncaughtCapture {
  /** Every value the process reported as an uncaught exception, in order. */
  readonly uncaught: unknown[]
  /** Every reason the process reported as an unhandled rejection, in order. */
  readonly rejected: unknown[]
  /** The uncaught values that did not leave through `process.nextTick`: in the page, only the window's 'error' hears them. */
  readonly windowOnly: unknown[]
  /** Waits for what was thrown or rejected in this turn to have been reported. */
  settle: () => Promise<void>
  /** Removes the listeners; call it in a `finally`. */
  dispose: () => void
}

export function captureUncaught (): UncaughtCapture {
  const uncaught: unknown[] = []
  const rejected: unknown[] = []
  const viaNextTick = new Set<unknown>()
  const onUncaught = (error: unknown): void => { uncaught.push(error) }
  const onRejected = (reason: unknown): void => { rejected.push(reason) }
  // Vitest swaps `process.nextTick` for its real one while it talks to its runner, and puts back, a tick later, what it
  // found: an assignment would be undone in the middle of a test. So the wrapper is an accessor that keeps whatever is
  // assigned underneath it.
  const shape = Object.getOwnPropertyDescriptor(process, 'nextTick')
  let underlying = process.nextTick
  let active = true
  const wrapper = function (this: unknown, callback: (...args: unknown[]) => void, ...args: unknown[]): void {
    if (!active) { underlying.call(process, callback, ...args); return }
    underlying.call(process, (...rest: unknown[]) => {
      try { callback(...rest) } catch (error) { viaNextTick.add(error); throw error }
    }, ...args)
  } as typeof process.nextTick
  Object.defineProperty(process, 'nextTick', {
    configurable: true,
    enumerable: shape?.enumerable ?? true,
    get: () => wrapper,
    set: (value: typeof process.nextTick) => { if (value !== wrapper) underlying = value }
  })
  process.on('uncaughtException', onUncaught)
  process.on('unhandledRejection', onRejected)
  return {
    uncaught,
    rejected,
    get windowOnly () { return uncaught.filter((error) => !viaNextTick.has(error)) },
    // Node reports an unhandled rejection once the microtask queue has drained: two tasks are past that.
    settle: async () => {
      for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
    },
    dispose: () => {
      active = false
      Object.defineProperty(process, 'nextTick', { configurable: true, enumerable: shape?.enumerable ?? true, writable: true, value: underlying })
      process.off('uncaughtException', onUncaught)
      process.off('unhandledRejection', onRejected)
    }
  }
}

/**
 * What an app hears of throws it made: the messages, in order, of the values the process reported as uncaught, none
 * of them left as a rejection, and none of them reaching only the window (a throw outside `process.nextTick`).
 */
export function expectUncaught (capture: UncaughtCapture, messages: readonly string[]): void {
  expect(capture.rejected).toEqual([])
  expect(capture.windowOnly).toEqual([])
  expect((capture.uncaught as Error[]).map((error) => error.message)).toEqual(messages)
}

/** Runs `body` with the reports captured, and returns them once the turn after it has been reported. */
export async function capturing (body: () => void | Promise<void>): Promise<UncaughtCapture> {
  const capture = captureUncaught()
  try {
    await body()
    await capture.settle()
    return capture
  } finally {
    capture.dispose()
  }
}
