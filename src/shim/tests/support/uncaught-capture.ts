// What reaches the process as Node's uncaught exception, and what is left as an unhandled rejection, while a test
// runs. Under vitest the process is Node's: a listener of 'uncaughtException' a test adds is what tells vitest the
// test handles it (vitest's own listener stands down when there is another), and the same holds for
// 'unhandledRejection'. In the page the shim's process takes the place of Node's (../../globals.ts).

export interface UncaughtCapture {
  /** Every value the process reported as an uncaught exception, in order. */
  readonly uncaught: unknown[]
  /** Every reason the process reported as an unhandled rejection, in order. */
  readonly rejected: unknown[]
  /** Waits for what was thrown or rejected in this turn to have been reported. */
  settle: () => Promise<void>
  /** Removes the listeners; call it in a `finally`. */
  dispose: () => void
}

export function captureUncaught (): UncaughtCapture {
  const uncaught: unknown[] = []
  const rejected: unknown[] = []
  const onUncaught = (error: unknown): void => { uncaught.push(error) }
  const onRejected = (reason: unknown): void => { rejected.push(reason) }
  process.on('uncaughtException', onUncaught)
  process.on('unhandledRejection', onRejected)
  return {
    uncaught,
    rejected,
    // Node reports an unhandled rejection once the microtask queue has drained: two tasks are past that.
    settle: async () => {
      for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
    },
    dispose: () => {
      process.off('uncaughtException', onUncaught)
      process.off('unhandledRejection', onRejected)
    }
  }
}
