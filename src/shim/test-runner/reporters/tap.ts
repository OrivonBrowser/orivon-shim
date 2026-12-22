// The `tap` reporter (Node's `internal/test_runner/reporter/tap`): TAP version 13, each test's details as a YAML block.

import { kUnwrapErrors } from '../constants.js'
import { getCoverageReport } from '../coverage-report.js'
import { kEmptyObject, pinName } from '../utils.js'
import { inspectWithNoCustomRetry } from './utils.js'

const kDefaultIndent = '    ' // 4 spaces
const kFrameStartRegExp = /^ {4}at /
const kLineBreakRegExp = /\n|\r\n/
const kDefaultTAPVersion = 13
const inspectOptions = { colors: false, breakLength: Infinity }

interface TapData {
  nesting: number
  testNumber: number
  name: string
  skip?: string | true
  todo?: string | true
  file?: string
  line?: number
  column?: number
  details?: Record<string, unknown>
  count?: number
  message?: string
  summary?: unknown
}

export default async function * tapReporter (source: AsyncIterable<{ type: string, data: TapData }>): AsyncGenerator<string> {
  yield `TAP version ${kDefaultTAPVersion}\n`
  for await (const { type, data } of source) {
    switch (type) {
      case 'test:fail': {
        yield reportTest(data.nesting, data.testNumber, 'not ok', data.name, data.skip, data.todo)
        const location = data.file ? `${data.file}:${String(data.line)}:${String(data.column)}` : null
        yield reportDetails(data.nesting, data.details, location)
        break
      } case 'test:pass':
        yield reportTest(data.nesting, data.testNumber, 'ok', data.name, data.skip, data.todo)
        yield reportDetails(data.nesting, data.details, null)
        break
      case 'test:plan':
        yield `${indent(data.nesting)}1..${String(data.count)}\n`
        break
      case 'test:start':
        yield `${indent(data.nesting)}# Subtest: ${tapEscape(data.name)}\n`
        break
      case 'test:stderr':
      case 'test:stdout': {
        const lines = (data.message as string).split(kLineBreakRegExp)
        for (const line of lines) {
          if (line.length === 0) continue
          yield `# ${tapEscape(line)}\n`
        }
        break
      } case 'test:diagnostic':
        yield `${indent(data.nesting)}# ${tapEscape(data.message as string)}\n`
        break
      case 'test:coverage':
        yield getCoverageReport(indent(data.nesting), data.summary as never, '# ', '', true)
        break
    }
  }
}

function reportTest (nesting: number, testNumber: number, status: string, name: string, skip: string | true | undefined, todo: string | true | undefined): string {
  let line = `${indent(nesting)}${status} ${testNumber}`

  if (name) {
    line += ` ${tapEscape(`- ${name}`)}`
  }

  if (skip !== undefined) {
    line += ` # SKIP${typeof skip === 'string' && skip.length ? ` ${tapEscape(skip)}` : ''}`
  } else if (todo !== undefined) {
    line += ` # TODO${typeof todo === 'string' && todo.length ? ` ${tapEscape(todo)}` : ''}`
  }

  line += '\n'

  return line
}

function reportDetails (nesting: number, data: Record<string, unknown> = kEmptyObject, location: string | null): string {
  const { error, duration_ms: durationMs } = data
  const _indent = indent(nesting)
  let details = `${_indent}  ---\n`

  details += jsToYaml(_indent, 'duration_ms', durationMs)
  details += jsToYaml(_indent, 'type', data.type)

  if (location) {
    details += jsToYaml(_indent, 'location', location)
  }

  details += jsToYaml(_indent, null, error, new Set())
  details += `${_indent}  ...\n`
  return details
}

const memo = new Map<number, string>()
function indent (nesting: number): string {
  let value = memo.get(nesting)
  if (value === undefined) {
    value = kDefaultIndent.repeat(nesting)
    memo.set(nesting, value)
  }

  return value
}

// In certain places, # and \ need to be escaped as \# and \\. Node escapes a control character first and the backslashes
// after, so the backslash it wrote for the control character is doubled with the rest: a line feed reads `\\n`. One pass over
// the characters writes the same bytes.
const tapEscapes: Record<string, string> = {
  '\b': '\\\\b', '\f': '\\\\f', '\t': '\\\\t', '\n': '\\\\n', '\r': '\\\\r', '\v': '\\\\v', '\\': '\\\\', '#': '\\#'
}

function tapEscape (input: string): string {
  return input.replace(/[\b\f\t\n\r\v\\#]/g, (character) => tapEscapes[character] as string)
}

function isError (value: unknown): value is Error {
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]'
}

function isAssertionLike (value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && 'expected' in (value as object) && 'actual' in (value as object)
}

function jsToYaml (indentation: string, name: string | null, value: unknown, seen?: Set<unknown>): string {
  if (value === undefined) {
    return ''
  }

  const prefix = `${indentation}  ${String(name)}:`

  if (value === null) {
    return `${prefix} ~\n`
  }

  if (typeof value !== 'object') {
    if (typeof value !== 'string') {
      return `${prefix} ${inspectWithNoCustomRetry(value, inspectOptions)}\n`
    }

    const lines = value.split(kLineBreakRegExp)

    if (lines.length === 1) {
      return `${prefix} ${inspectWithNoCustomRetry(value, inspectOptions)}\n`
    }

    let str = `${prefix} |-\n`

    for (const line of lines) {
      str += `${indentation}    ${line}\n`
    }

    return str
  }

  const visited = seen as Set<unknown>
  visited.add(value)
  const entries = Object.entries(value)
  const isErrorObj = isError(value)
  let propsIndent = indentation
  let result = ''

  if (name != null) {
    result += prefix
    if (Object.prototype.toString.call(value) === '[object Date]') {
      // YAML uses the ISO-8601 standard to express dates.
      result += ' ' + (value as Date).toISOString()
    }
    result += '\n'
    propsIndent += '  '
  }

  for (const [key, entry] of entries) {
    if (isErrorObj && (key === 'cause' || key === 'code')) {
      continue
    }
    if (visited.has(entry)) {
      result += `${propsIndent}  ${key}: <Circular>\n`
      continue
    }

    result += jsToYaml(propsIndent, key, entry, visited)
  }

  if (isErrorObj) {
    const {
      cause,
      code,
      failureType,
      message,
      expected,
      actual,
      operator,
      stack,
      name: errorName
    } = value as Error & { cause?: Error & Record<string, unknown>, code?: string, failureType?: string, expected?: unknown, actual?: unknown, operator?: string }
    let errMsg = message ?? '<unknown error>'
    let errName: string | undefined = errorName
    let errStack: unknown = stack
    let errCode: string | undefined = code
    let errExpected = expected
    let errActual = actual
    let errOperator = operator
    let errIsAssertion = isAssertionLike(value)

    // If the ERR_TEST_FAILURE came from an error provided by user code,
    // then try to unwrap the original error message and stack.
    if (code === 'ERR_TEST_FAILURE' && kUnwrapErrors.has(failureType as string)) {
      errStack = cause?.stack ?? errStack
      errCode = (cause?.code as string | undefined) ?? errCode
      errName = cause?.name ?? errName
      errMsg = cause?.message ?? errMsg

      if (isAssertionLike(cause)) {
        errExpected = cause?.expected
        errActual = cause?.actual
        errOperator = (cause?.operator as string | undefined) ?? errOperator
        errIsAssertion = true
      }
    }

    result += jsToYaml(indentation, 'error', errMsg, visited)

    if (errCode) {
      result += jsToYaml(indentation, 'code', errCode, visited)
    }
    if (errName && errName !== 'Error') {
      result += jsToYaml(indentation, 'name', errName, visited)
    }

    if (errIsAssertion) {
      // Shallow copies of the `seen` set isolate the discovery of circular
      // references within the expected and actual properties respectively.
      result += jsToYaml(indentation, 'expected', errExpected, new Set(visited))
      result += jsToYaml(indentation, 'actual', errActual, new Set(visited))
      if (errOperator) {
        result += jsToYaml(indentation, 'operator', errOperator, visited)
      }
    }

    if (typeof errStack === 'string') {
      const frames: string[] = []

      for (const frame of errStack.split(kLineBreakRegExp)) {
        const processed = frame.replace(kFrameStartRegExp, '')

        if (processed.length > 0 && processed.length !== frame.length) {
          frames.push(processed)
        }
      }

      if (frames.length > 0) {
        const frameDelimiter = `\n${indentation}    `

        result += `${indentation}  stack: |-${frameDelimiter}`
        result += `${frames.join(frameDelimiter)}\n`
      }
    }
  }

  return result
}
pinName(tapReporter, 'tapReporter')
