// The `dot` reporter (Node's `internal/test_runner/reporter/dot`): one mark per test, wrapped at the terminal's width,
// then the failed tests.

import { colors } from '../colors.js'
import { pinName } from '../utils.js'
import { formatTestReport, type ReportedTest } from './utils.js'

interface TestEvent { type: string, data: ReportedTest & Record<string, unknown> }

function getLineLength (): number {
  return Math.max((globalThis.process?.stdout as { columns?: number } | undefined)?.columns ?? 20, 20)
}

export default async function * dot (source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  let count = 0
  let columns = getLineLength()
  const failedTests: ReportedTest[] = []
  for await (const { type, data } of source) {
    if (type === 'test:pass') {
      yield `${colors.green}.${colors.reset}`
    }
    if (type === 'test:fail') {
      yield `${colors.red}X${colors.reset}`
      failedTests.push(data)
    }
    if ((type === 'test:fail' || type === 'test:pass') && ++count === columns) {
      yield '\n'

      // Read again, in case the terminal was resized.
      columns = getLineLength()
      count = 0
    }
  }
  yield '\n'
  if (failedTests.length > 0) {
    yield `\n${colors.red}Failed tests:${colors.white}\n\n`
    for (const test of failedTests) {
      yield formatTestReport('test:fail', test)
    }
  }
}
pinName(dot, 'dot')
