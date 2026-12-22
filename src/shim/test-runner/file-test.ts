// `FileTest` of Node's `internal/test_runner/runner`: the test that stands for one file run apart from the others. The
// events its tests send are held until it is its turn to report, counted into the run, and passed on as the run's own;
// the file is a test of its own only when it has nothing to show or fails for a reason its tests do not give.

import { resolve } from 'path/posix'
import { deserializeValue } from './file-wire.js'
import { kAborted, kCancelledByParent, kSubtestsFailed, kTestTimeoutFailure } from './constants.js'
import { kEmitMessage } from './tests-stream.js'
import { Test } from './test.js'
import { countCompletedTest } from './utils.js'

const kDiagnosticsFilterArgs = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms']
const kCanceledTests = new Set<string>([kCancelledByParent, kAborted, kTestTimeoutFailure])

export class FileTest extends Test {
  #reportBuffer: Array<{ type: string, data: any }> = []
  #reportedChildren = 0
  failedSubtests = false

  constructor (options: object) {
    super(options)
    this.loc ??= { __proto__: null, line: 1, column: 1, file: resolve(this.name) } as never
    this.timeout = null
  }

  #skipReporting (): boolean {
    return this.#reportedChildren > 0 && (!this.error || this.error.failureType === kSubtestsFailed)
  }

  #isSummaryComment (comment: string): boolean {
    const words = comment.split(' ')
    return words.length === 2 && kDiagnosticsFilterArgs.includes(words[0] as string)
  }

  #handleReportItem (item: { type: string, data: any }): void {
    const isTopLevel = item.data.nesting === 0
    if (isTopLevel) {
      if (item.type === 'test:plan' && this.#skipReporting()) return
      if (item.type === 'test:diagnostic' && this.#isSummaryComment(item.data.message)) return
    }
    if (item.data.details?.error) item.data.details.error = deserializeValue(item.data.details.error)
    if (item.type === 'test:pass' || item.type === 'test:fail') {
      item.data.testNumber = isTopLevel ? (this.root.harness.counters.topLevel + 1) : item.data.testNumber
      countCompletedTest({
        __proto__: null,
        name: item.data.name,
        finished: true,
        skipped: item.data.skip !== undefined,
        isTodo: item.data.todo !== undefined,
        passed: item.type === 'test:pass',
        cancelled: kCanceledTests.has(item.data.details?.error?.failureType),
        nesting: item.data.nesting,
        reportedType: item.data.details?.type
      } as never, this.root.harness)
    }
    this.reporter[kEmitMessage](item.type, item.data)
  }

  #drain (): void {
    for (const item of this.#reportBuffer.splice(0)) this.#handleReportItem(item)
  }

  addToReport (item: { type: string, data: any }): void {
    if (item.type === 'test:pass' || item.type === 'test:fail') {
      this.#reportedChildren++
      if (item.data.nesting === 0 && item.type === 'test:fail') this.failedSubtests = true
    }
    if (!this.isClearToSend()) {
      this.#reportBuffer.push(item)
      return
    }
    this.#drain()
    this.#handleReportItem(item)
  }

  override reportStarted (): void {}

  override report (): void {
    this.#drain()
    if (this.#skipReporting()) return
    super.reportStarted()
    super.report()
  }
}
