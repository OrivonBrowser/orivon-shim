// The error `node:test` fails a test with, and the other error shapes the runner builds. Node's `ERR_TEST_FAILURE` is
// a NodeError: its `name` is `Error`, its stack reads `Error [ERR_TEST_FAILURE]: <message>`, `code`, `failureType` and
// `cause` are own enumerable properties, and the NodeError mark sits on its prototype, which is how a reporter tells
// the runner's own failure from an error a test threw.

import { codedError } from '../node-errors.js'
import { inspect } from '../polyfills/util.js'

/** Node's `kIsNodeError`: present on every error the runtime itself builds. */
export const kIsNodeError = Symbol('kIsNodeError')

/** What a test failure reports of the error that caused it: its message, or the inspected value when it is not an error. */
function describeCause (error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message ?? error
  return typeof message === 'string' ? message : inspect(message)
}

export class TestFailureError extends Error {
  declare readonly [kIsNodeError]: true
  declare code: string
  declare failureType: string | symbol
  declare cause: unknown

  constructor (error: unknown, failureType: string | symbol) {
    if (typeof failureType !== 'string' && typeof failureType !== 'symbol') {
      throw new TypeError("The 'failureType' argument must be of type string or symbol.")
    }
    super(describeCause(error))
    this.code = 'ERR_TEST_FAILURE'
    this.failureType = failureType
    this.cause = error
    if (typeof this.stack === 'string') this.stack = this.stack.replace(/^[^\n]*/, `Error [ERR_TEST_FAILURE]: ${this.message}`)
  }
}
// orivon:locked-global -- the target is the prototype of the runner's own error class, never a page global; the mark is a symbol, so it needs a computed name
Object.defineProperty(TestFailureError.prototype, kIsNodeError, { value: true, configurable: true })
// The class is `Error` to anything that reads its name, as Node's NodeError is.
Object.defineProperty(TestFailureError, 'name', { value: 'Error', configurable: true })

/** `ERR_TEST_FAILURE`, as Node's code table names it. */
export const ERR_TEST_FAILURE = TestFailureError

/** Node's `AbortError`: what a test that was aborted fails with. */
export class AbortError extends Error {
  declare code: string

  constructor (message = 'The operation was aborted', options?: { cause?: unknown }) {
    super(message, options)
    this.code = 'ABORT_ERR'
    this.name = 'AbortError'
  }
}

/** Node's `ERR_INVALID_STATE`: a call the state of the runner does not allow, or a file it cannot use. */
export function invalidState (message: string): Error & { code: string } {
  return codedError(Error, 'ERR_INVALID_STATE', `Invalid state: ${message}`)
}
