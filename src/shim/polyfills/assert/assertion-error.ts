// `assert`'s AssertionError, with Node's shape (code ERR_ASSERTION, actual/expected/operator). It sits in a file
// of its own so the files that raise it (`assert.ts`, `expected-error.ts`) import it without importing each other.

import { inspect } from '../util.js'

export interface AssertionErrorOptions {
  message?: unknown
  actual?: unknown
  expected?: unknown
  operator?: string | undefined
  stackStartFn?: Function | undefined
  diff?: 'simple' | 'full' | undefined
  details?: readonly unknown[] | undefined
}

export class AssertionError extends Error {
  readonly code = 'ERR_ASSERTION'
  readonly actual: unknown
  readonly expected: unknown
  readonly operator: string | undefined
  readonly generatedMessage: boolean

  constructor (options: AssertionErrorOptions) {
    super(options.message === undefined || options.message === null ? `${inspect(options.actual)} ${options.operator ?? '=='} ${inspect(options.expected)}` : String(options.message))
    this.name = 'AssertionError'
    this.actual = options.actual
    this.expected = options.expected
    this.operator = options.operator
    this.generatedMessage = options.message === undefined
  }
}
