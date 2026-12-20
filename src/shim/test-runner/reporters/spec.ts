// The `spec` reporter (Node's `internal/test_runner/reporter/spec`): a tree of results as the tests finish, each
// test under the suites it is in, and a list of the failed tests at the end.

import assert from 'assert'
import { Transform } from 'stream'
import { relative } from 'path/posix'
import { colors } from '../colors.js'
import { pinName } from '../utils.js'
import { kSubtestsFailed } from '../constants.js'
import { getCoverageReport } from '../coverage-report.js'
import { formatTestReport, indent, reporterColorMap, reporterUnicodeSymbolMap, type ReportedTest } from './utils.js'

interface Started { type: string, data: { nesting: number, name: string } }
interface SpecData extends ReportedTest { nesting: number, file?: string, line?: number, column?: number, level?: string, message?: string, [key: string]: unknown }

export default class SpecReporter extends Transform {
  #stack: Started[] = []
  #reported: Array<{ nesting: number, name: string }> = []
  #failedTests: SpecData[] = []
  #cwd = globalThis.process.cwd()

  constructor () {
    super({ writableObjectMode: true })
    colors.refresh()
  }

  #formatFailedTestResults (): string {
    if (this.#failedTests.length === 0) {
      return ''
    }

    const results = [
      `\n${reporterColorMap['test:fail']}${reporterUnicodeSymbolMap['test:fail']}failing tests:${colors.white}\n`
    ]

    for (const test of this.#failedTests) {
      const formattedErr = formatTestReport('test:fail', test)

      if (test.file) {
        const relPath = relative(this.#cwd, test.file)
        const location = `test at ${relPath}:${String(test.line)}:${String(test.column)}`
        results.push(location)
      }

      results.push(formattedErr)
    }

    this.#failedTests = [] // Clean up the failed tests
    return results.join('\n')
  }

  #handleTestReportEvent (type: string, data: SpecData): string {
    const subtest = this.#stack.shift() // This is the matching `test:start` event
    if (subtest) {
      assert(subtest.type === 'test:start')
      assert(subtest.data.nesting === data.nesting)
      assert(subtest.data.name === data.name)
    }
    let prefix = ''
    while (this.#stack.length) {
      // Report all the parent `test:start` events
      const parent = this.#stack.pop() as Started
      assert(parent.type === 'test:start')
      const msg = parent.data
      this.#reported.unshift(msg)
      prefix += `${indent(msg.nesting)}${reporterUnicodeSymbolMap['arrow:right']}${msg.name}\n`
    }
    let hasChildren = false
    if (this.#reported[0] && this.#reported[0].nesting === data.nesting && this.#reported[0].name === data.name) {
      this.#reported.shift()
      hasChildren = true
    }
    const indentation = indent(data.nesting)
    return `${formatTestReport(type, data, prefix, indentation, hasChildren, false)}\n`
  }

  #handleEvent ({ type, data }: { type: string, data: SpecData }): string | undefined {
    switch (type) {
      case 'test:fail':
        if (data.details?.error?.failureType !== kSubtestsFailed) {
          this.#failedTests.push(data)
        }
        return this.#handleTestReportEvent(type, data)
      case 'test:pass':
        return this.#handleTestReportEvent(type, data)
      case 'test:start':
        this.#stack.unshift({ type, data })
        break
      case 'test:stderr':
      case 'test:stdout':
        return data.message
      case 'test:diagnostic': {
        const diagnosticColor = reporterColorMap[data.level as string] || reporterColorMap['test:diagnostic']
        return `${diagnosticColor}${indent(data.nesting)}${reporterUnicodeSymbolMap[type]}${data.message}${colors.white}\n`
      }
      case 'test:coverage':
        return getCoverageReport(indent(data.nesting), data.summary as never, reporterUnicodeSymbolMap['test:coverage'] as string, colors.blue, true)
      case 'test:summary':
        // Only the root test's summary reports the failed tests.
        if (data.file === undefined) {
          return this.#formatFailedTestResults()
        }
    }
    return undefined
  }

  override _transform ({ type, data }: { type: string, data: SpecData }, _encoding: string, callback: (error: Error | null, chunk?: string) => void): void {
    callback(null, this.#handleEvent({ type, data }))
  }

  override _flush (callback: (error: Error | null, chunk?: string) => void): void {
    callback(null, this.#formatFailedTestResults())
  }
}
pinName(SpecReporter, 'SpecReporter')
