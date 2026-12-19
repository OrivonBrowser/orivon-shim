// `assert`'s AssertionError: Node 24.11.1's `internal/assert/assertion_error`, with the layouts of every operator's
// message (the one-line `a !== b`, the stacked `+`/`-` pair, the line diff over myers-diff.ts, the `simple` and `full`
// modes, the lines cut at 50 and 1024 and 512 characters), the fields Node sets (`generatedMessage`, `code`, `actual`,
// `expected`, `operator`, `diff`), the stack whose first line reads `AssertionError [ERR_ASSERTION]: message`, `toString`
// and the custom inspection that prints long strings short. Node's primordials are the methods they call, and its
// internal errors are this package's argument errors. A page has no terminal, so Node's colour table (which is empty
// while stderr is not one, and `process.stderr.isTTY` is false here) is empty here too: no message carries an escape.
//
// It sits in a file of its own so the files that raise it (`equality.ts`, `expected-error.ts`) import it without
// importing each other.
//
// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

import { myersDiff, printMyersDiff, printSimpleMyersDiff } from '../myers-diff.js'
import { validateObject } from '../util-argument-checks.js'
import { isError } from '../util-inspect-bindings.js'
import { inspect } from '../util-inspect.js'
import { nullPrototype } from './argument-checks.js'
import type { DiffMode } from './options.js'

/** One recorded failure of an `AssertionError`'s `details` option: the fields Node copies under numbered names. */
export interface AssertionDetail { message?: unknown, actual?: unknown, expected?: unknown, operator?: string, stack?: unknown }

/** What `new AssertionError(options)` reads. `stackStartFunction` is the name older code gives `stackStartFn`. */
export interface AssertionErrorOptions {
  message?: unknown
  actual?: unknown
  expected?: unknown
  operator?: string | undefined
  stackStartFn?: Function | undefined
  stackStartFunction?: Function | undefined
  details?: readonly AssertionDetail[] | undefined
  diff?: DiffMode | undefined
}

/** Node's colour table with no terminal behind it: every escape is empty, and `hasColors` is false. */
const colors = {
  blue: '',
  green: '',
  white: '',
  red: '',
  gray: '',
  hasColors: false
}

const kReadableOperator: Record<string, string> = {
  deepStrictEqual: 'Expected values to be strictly deep-equal:',
  partialDeepStrictEqual: 'Expected values to be partially and strictly deep-equal:',
  strictEqual: 'Expected values to be strictly equal:',
  strictEqualObject: 'Expected "actual" to be reference-equal to "expected":',
  deepEqual: 'Expected values to be loosely deep-equal:',
  notDeepStrictEqual: 'Expected "actual" not to be strictly deep-equal to:',
  notStrictEqual: 'Expected "actual" to be strictly unequal to:',
  notStrictEqualObject: 'Expected "actual" not to be reference-equal to "expected":',
  notDeepEqual: 'Expected "actual" not to be loosely deep-equal to:',
  notIdentical: 'Values have same structure but are not reference-equal:',
  notDeepEqualUnequal: 'Expected values not to be loosely deep-equal:'
}

const kMaxShortStringLength = 12
const kMaxLongStringLength = 512

const kMethodsWithCustomMessageDiff = ['deepStrictEqual', 'strictEqual', 'partialDeepStrictEqual']

/** Node's `isErrorStackTraceLimitWritable`: whether `Error.stackTraceLimit` can be set. */
function isErrorStackTraceLimitWritable (): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
  if (descriptor === undefined) return Object.isExtensible(Error)
  return Object.prototype.hasOwnProperty.call(descriptor, 'writable') ? descriptor.writable === true : descriptor.set !== undefined
}

/** A plain copy of an error (and of its `cause`, when that is an error too), so the stacks of the copies stay out of the message. */
function copyError (source: Error): Error {
  const target = Object.assign({ __proto__: Object.getPrototypeOf(source) as object | null }, source) as Error
  Object.defineProperty(target, 'message', nullPrototype({ value: source.message }))
  if (Object.prototype.hasOwnProperty.call(source, 'cause')) {
    let { cause } = source
    if (isError(cause)) cause = copyError(cause as Error)
    Object.defineProperty(target, 'cause', nullPrototype({ value: cause }))
  }
  return target
}

function inspectValue (value: unknown): string {
  // The util.inspect default values could be changed. This makes sure the
  // error messages contain the necessary information nevertheless.
  return inspect(value, {
    compact: false,
    customInspect: false,
    depth: 1000,
    maxArrayLength: Infinity,
    // Assert compares only enumerable properties (with a few exceptions).
    showHidden: false,
    // Assert does not detect proxies currently.
    showProxy: false,
    sorted: true,
    // Inspect getters as we also check them when comparing entries.
    getters: true
  })
}

function getErrorMessage (operator: string | undefined, message: unknown): string {
  return (message as string | undefined) || kReadableOperator[operator as string] as string
}

function checkOperator (actual: unknown, expected: unknown, operator: string | undefined): string | undefined {
  // In case both values are objects or functions explicitly mark them as not
  // reference equal for the `strictEqual` operator.
  if (
    operator === 'strictEqual' &&
    ((typeof actual === 'object' && actual !== null && typeof expected === 'object' && expected !== null) ||
      (typeof actual === 'function' && typeof expected === 'function'))
  ) {
    return 'strictEqualObject'
  }
  return operator
}

function getColoredMyersDiff (actual: string, expected: string): { message: string, header: string, skipped: boolean } {
  const header = `${colors.green}actual${colors.white} ${colors.red}expected${colors.white}`
  const skipped = false

  const diff = myersDiff(actual.split(''), expected.split(''))
  const message = printSimpleMyersDiff(diff)

  return { message, header, skipped }
}

function getStackedDiff (actual: string, expected: string): { message: string } {
  const isStringComparison = typeof actual === 'string' && typeof expected === 'string'

  let message = `\n${colors.green}+${colors.white} ${actual}\n${colors.red}- ${colors.white}${expected}`
  const stringsLen = actual.length + expected.length
  const stderr = globalThis.process.stderr
  const maxTerminalLength = stderr.isTTY ? stderr.columns : 80
  const showIndicator = isStringComparison && (stringsLen <= maxTerminalLength)

  if (showIndicator) {
    let indicatorIdx = -1

    for (let i = 0; i < actual.length; i++) {
      if (actual[i] !== expected[i]) {
        // Skip the indicator for the first 2 characters because the diff is immediately apparent
        // It is 3 instead of 2 to account for the quotes
        if (i >= 3) {
          indicatorIdx = i
        }
        break
      }
    }

    if (indicatorIdx !== -1) {
      message += `\n${' '.repeat(indicatorIdx + 2)}^`
    }
  }

  return { message }
}

function getSimpleDiff (originalActual: unknown, actual: string, originalExpected: unknown, expected: string): { message: string, header?: string, skipped?: boolean } {
  let stringsLen = actual.length + expected.length
  // Accounting for the quotes wrapping strings
  if (typeof originalActual === 'string') {
    stringsLen -= 2
  }
  if (typeof originalExpected === 'string') {
    stringsLen -= 2
  }
  if (stringsLen <= kMaxShortStringLength && (originalActual !== 0 || originalExpected !== 0)) {
    return { message: `${actual} !== ${expected}`, header: '' }
  }

  const isStringComparison = typeof originalActual === 'string' && typeof originalExpected === 'string'
  // colored myers diff
  if (isStringComparison && colors.hasColors) {
    return getColoredMyersDiff(actual, expected)
  }

  return getStackedDiff(actual, expected)
}

function isSimpleDiff (actual: unknown, inspectedActual: string[], expected: unknown, inspectedExpected: string[]): boolean {
  if (inspectedActual.length > 1 || inspectedExpected.length > 1) {
    return false
  }

  return typeof actual !== 'object' || actual === null || typeof expected !== 'object' || expected === null
}

function createErrDiff (actual: unknown, expected: unknown, operatorName: string | undefined, customMessage: unknown, diffType: DiffMode = 'simple'): string {
  let operator = checkOperator(actual, expected, operatorName)

  let skipped = false
  let message = ''
  const inspectedActual = inspectValue(actual)
  const inspectedExpected = inspectValue(expected)
  const inspectedSplitActual = inspectedActual.split('\n')
  const inspectedSplitExpected = inspectedExpected.split('\n')
  const showSimpleDiff = isSimpleDiff(actual, inspectedSplitActual, expected, inspectedSplitExpected)
  let header = `${colors.green}+ actual${colors.white} ${colors.red}- expected${colors.white}`

  if (showSimpleDiff) {
    const simpleDiff = getSimpleDiff(actual, inspectedSplitActual[0] as string, expected, inspectedSplitExpected[0] as string)
    message = simpleDiff.message
    if (typeof simpleDiff.header !== 'undefined') {
      header = simpleDiff.header
    }
    if (simpleDiff.skipped === true) {
      skipped = true
    }
  } else if (inspectedActual === inspectedExpected) {
    // Handles the case where the objects are structurally the same but different references
    operator = 'notIdentical'
    if (inspectedSplitActual.length > 50 && diffType !== 'full') {
      message = `${inspectedSplitActual.slice(0, 50).join('\n')}\n...}`
      skipped = true
    } else {
      message = inspectedSplitActual.join('\n')
    }
    header = ''
  } else {
    const checkCommaDisparity = actual != null && typeof actual === 'object'
    const diff = myersDiff(inspectedSplitActual, inspectedSplitExpected, checkCommaDisparity)

    const myersDiffMessage = printMyersDiff(diff, operator)
    message = myersDiffMessage.message

    if (operator === 'partialDeepStrictEqual') {
      header = `${colors.gray}${colors.hasColors ? '' : '+ '}actual${colors.white} ${colors.red}- expected${colors.white}`
    }

    if (myersDiffMessage.skipped) {
      skipped = true
    }
  }

  const headerMessage = `${getErrorMessage(operator, customMessage)}\n${header}`
  const skippedMessage = skipped ? '\n... Skipped lines' : ''

  return `${headerMessage}${skippedMessage}\n${message}\n`
}

/** Node cuts a long string of an inspected error at ten lines, or (a quirk kept as it is) keeps what follows its 512th character. */
function addEllipsis (string: string): string {
  const lines = string.split('\n', 11)
  if (lines.length > 10) {
    lines.length = 10
    return `${lines.join('\n')}\n...`
  } else if (string.length > kMaxLongStringLength) {
    return `${string.slice(kMaxLongStringLength)}...`
  }
  return string
}

/** The text of the error and the values it keeps as `actual` and `expected` (copies, when both are errors and no message was given). */
function buildMessage (options: AssertionErrorOptions): { text: string, actual: unknown, expected: unknown } {
  const { message, operator, diff = 'simple' } = options
  let { actual, expected } = options

  if (message != null) {
    if (kMethodsWithCustomMessageDiff.includes(operator as string)) {
      return { text: createErrDiff(actual, expected, operator, message, diff), actual, expected }
    }
    return { text: String(message), actual, expected }
  }

  // Prevent the error stack from being visible by duplicating the error
  // in a very close way to the original in case both sides are actually
  // instances of Error.
  if (typeof actual === 'object' && actual !== null &&
      typeof expected === 'object' && expected !== null &&
      'stack' in actual && actual instanceof Error &&
      'stack' in expected && expected instanceof Error) {
    actual = copyError(actual)
    expected = copyError(expected)
  }

  if (kMethodsWithCustomMessageDiff.includes(operator as string)) {
    return { text: createErrDiff(actual, expected, operator, message, diff), actual, expected }
  }

  if (operator === 'notDeepStrictEqual' || operator === 'notStrictEqual') {
    // In case the objects are equal but the operator requires unequal, show
    // the first object and say A equals B
    let base = kReadableOperator[operator] as string
    const res = inspectValue(actual).split('\n')

    // In case "actual" is an object or a function, it should not be
    // reference equal.
    if (operator === 'notStrictEqual' && ((typeof actual === 'object' && actual !== null) || typeof actual === 'function')) {
      base = kReadableOperator.notStrictEqualObject as string
    }

    // Only remove lines in case it makes sense to collapse those.
    if (res.length > 50 && diff !== 'full') {
      res[46] = `${colors.blue}...${colors.white}`
      while (res.length > 47) {
        res.pop()
      }
    }

    // Only print a single input.
    const first = res[0] as string
    if (res.length === 1) {
      return { text: `${base}${first.length > 5 ? '\n\n' : ' '}${first}`, actual, expected }
    }
    return { text: `${base}\n\n${res.join('\n')}\n`, actual, expected }
  }

  let res = inspectValue(actual)
  let other = inspectValue(expected)
  const knownOperator = kReadableOperator[operator as string]
  if (operator === 'notDeepEqual' && res === other) {
    res = `${knownOperator as string}\n\n${res}`
    if (res.length > 1024 && diff !== 'full') {
      res = `${res.slice(0, 1021)}...`
    }
    return { text: res, actual, expected }
  }

  if (res.length > kMaxLongStringLength && diff !== 'full') {
    res = `${res.slice(0, 509)}...`
  }
  if (other.length > kMaxLongStringLength && diff !== 'full') {
    other = `${other.slice(0, 509)}...`
  }
  if (operator === 'deepEqual') {
    res = `${knownOperator as string}\n\n${res}\n\nshould loosely deep-equal\n\n`
  } else {
    const newOp = kReadableOperator[`${operator as string}Unequal`]
    if (newOp !== undefined) {
      res = `${newOp}\n\n${res}\n\nshould not loosely deep-equal\n\n`
    } else {
      other = ` ${operator as string} ${other}`
    }
  }
  return { text: `${res}${other}`, actual, expected }
}

export class AssertionError extends Error {
  declare generatedMessage: boolean
  declare code: string
  declare actual: unknown
  declare expected: unknown
  declare operator: string | undefined
  declare diff: DiffMode

  constructor (options: AssertionErrorOptions) {
    validateObject(options, 'options')
    const { message, operator, stackStartFn, details, stackStartFunction, diff = 'simple' } = options

    const limit = Error.stackTraceLimit
    const writable = isErrorStackTraceLimitWritable()
    if (writable) Error.stackTraceLimit = 0
    let built: { text: string, actual: unknown, expected: unknown }
    try {
      built = buildMessage(options)
    } catch (error) {
      if (writable) Error.stackTraceLimit = limit
      throw error
    }
    super(built.text)
    if (writable) Error.stackTraceLimit = limit

    this.generatedMessage = !message
    Object.defineProperty(this, 'name', nullPrototype({
      value: 'AssertionError [ERR_ASSERTION]',
      enumerable: false,
      writable: true,
      configurable: true
    }))
    this.code = 'ERR_ASSERTION'
    if (details) {
      this.actual = undefined
      this.expected = undefined
      this.operator = undefined
      const numbered = this as unknown as Record<string, unknown>
      for (let i = 0; i < details.length; i++) {
        const detail = details[i] as AssertionDetail
        numbered['message ' + i] = detail.message
        numbered['actual ' + i] = detail.actual
        numbered['expected ' + i] = detail.expected
        numbered['operator ' + i] = detail.operator
        numbered['stack trace ' + i] = detail.stack
      }
    } else {
      this.actual = built.actual
      this.expected = built.expected
      this.operator = operator
    }
    // The frames above `stackStartFn` are cut from the stack, and the name read while it is formed is the one with the code.
    Error.captureStackTrace?.(this, stackStartFn || stackStartFunction)
    // Create error message including the error code in the name.
    void this.stack
    // Reset the name.
    this.name = 'AssertionError'
    this.diff = diff
  }

  override toString (): string {
    return `${this.name} [${this.code}]: ${this.message}`
  }

  [inspect.custom] (_recurseTimes: unknown, ctx: object): string {
    // Long strings should not be fully inspected.
    const tmpActual = this.actual
    const tmpExpected = this.expected

    if (typeof this.actual === 'string') {
      this.actual = addEllipsis(this.actual)
    }
    if (typeof this.expected === 'string') {
      this.expected = addEllipsis(this.expected)
    }

    // This limits the `actual` and `expected` property default inspection to
    // the minimum depth. Otherwise those values would be too verbose compared
    // to the actual error message which contains a combined view of these two
    // input values.
    const result = inspect(this, { ...ctx, customInspect: false, depth: 0 })

    // Reset the properties after inspection.
    this.actual = tmpActual
    this.expected = tmpExpected

    return result
  }
}

/** A message that is an Error is thrown as it is; anything else becomes an AssertionError with the given fields. */
export function innerFail (options: AssertionErrorOptions): never {
  if (options.message instanceof Error) throw options.message

  throw new AssertionError(options)
}
