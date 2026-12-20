// What the spec and dot reporters share (Node's `internal/test_runner/reporter/utils`): the symbols and colours of a
// line, indentation, and the text of a failed test with its error.

import { colors } from '../colors.js'
import { inspect } from '../../polyfills/util.js'

/** Node's `inspectWithNoCustomRetry`: an inspect that tries again without custom inspectors when one of them throws. */
export function inspectWithNoCustomRetry (value: unknown, options?: Record<string, unknown>): string {
  try {
    return inspect(value, options)
  } catch {
    return inspect(value, { ...options, customInspect: false })
  }
}

const indentMemo = new Map<number, string>()

const inspectOptions = {
  colors: colors.shouldColorize(globalThis.process?.stdout as { isTTY?: boolean } | undefined),
  breakLength: Infinity
}

export const reporterUnicodeSymbolMap: Record<string, string> = {
  __proto__: null as unknown as string,
  'test:fail': '✖ ',
  'test:pass': '✔ ',
  'test:diagnostic': 'ℹ ',
  'test:coverage': 'ℹ ',
  'arrow:right': '▶ ',
  'hyphen:minus': '﹣ '
}

export const reporterColorMap: Record<string, string> = {
  __proto__: null as unknown as string,
  get 'test:fail' () { return colors.red },
  get 'test:pass' () { return colors.green },
  get 'test:diagnostic' () { return colors.blue },
  get info () { return colors.blue },
  get warn () { return colors.yellow },
  get error () { return colors.red }
}

export function indent (nesting: number): string {
  let value = indentMemo.get(nesting)
  if (value === undefined) {
    value = '  '.repeat(nesting)
    indentMemo.set(nesting, value)
  }
  return value
}

interface ReportedError { code?: string, cause?: unknown, failureType?: string }

function formatError (error: ReportedError | undefined, indentation: string): string {
  if (!error) return ''
  const err = error.code === 'ERR_TEST_FAILURE' ? error.cause : error
  const message = inspectWithNoCustomRetry(err, inspectOptions).split(/\r?\n/).join(`\n${indentation}  `)
  return `\n${indentation}  ${message}\n`
}

export interface ReportedTest {
  name: string
  skip?: string | true
  todo?: string | true
  details?: { duration_ms?: number, error?: ReportedError }
}

/** One result line: its mark, colour and name with the duration, the skip or todo note and, when asked, the error. */
export function formatTestReport (type: string, data: ReportedTest, prefix = '', indentation = '', hasChildren = false, showErrorDetails = true): string {
  let color = reporterColorMap[type] ?? colors.white
  let symbol = reporterUnicodeSymbolMap[type] ?? ' '
  const { skip, todo } = data
  const duration = data.details?.duration_ms ? ` ${colors.gray}(${data.details.duration_ms}ms)${colors.white}` : ''
  let title = `${data.name}${duration}`

  if (skip !== undefined) {
    title += ` # ${typeof skip === 'string' && skip.length ? skip : 'SKIP'}`
  } else if (todo !== undefined) {
    title += ` # ${typeof todo === 'string' && todo.length ? todo : 'TODO'}`
  }

  const error = showErrorDetails ? formatError(data.details?.error, indentation) : ''
  const err = hasChildren
    ? (!error || data.details?.error?.failureType === 'subtestsFailed' ? '' : `\n${error}`)
    : error

  if (skip !== undefined) {
    color = colors.gray
    symbol = reporterUnicodeSymbolMap['hyphen:minus'] as string
  }
  return `${prefix}${indentation}${color}${symbol}${title}${colors.white}${err}`
}
