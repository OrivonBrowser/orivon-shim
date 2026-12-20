// The `lcov` reporter (Node's `internal/test_runner/reporter/lcov`): a coverage summary in the LCOV tracefile format,
// described at https://ltp.sourceforge.net/coverage/lcov/geninfo.1.php. A page collects no coverage, so no
// `test:coverage` event reaches it from the runner and the reporter writes nothing, unless it is fed one.

import { Transform } from 'stream'
import { pinName } from '../utils.js'
import { relative } from 'path/posix'

interface LcovFile {
  path: string
  functions: Array<{ name?: string, line: number, count: number }>
  totalFunctionCount: number
  coveredFunctionCount: number
  branches: Array<{ line: number, count: number }>
  totalBranchCount: number
  coveredBranchCount: number
  lines: Array<{ line: number, count: number }>
  coveredLineCount: number
  totalLineCount: number
}

export default class LcovReporter extends Transform {
  constructor (options?: object) {
    super({ ...options, writableObjectMode: true })
  }

  override _transform (event: { type: string, data: { summary: { workingDirectory: string, files: LcovFile[] } } }, _encoding: string, callback: (error?: Error | null, chunk?: string) => void): void {
    if (event.type !== 'test:coverage') {
      callback(null)
      return
    }
    // A tracefile starts with the test name: TN:<test name>
    let lcov = 'TN:\n'
    const { data: { summary: { workingDirectory } } } = event
    try {
      for (const file of event.data.summary.files) {
        // One section per source file: SF:<path to the source file>
        lcov += `SF:${relative(workingDirectory, file.path)}\n`

        // FN:<line number of function start>,<function name>, then
        // FNDA:<execution count>,<function name> for each function.
        let fnda = ''
        for (let j = 0; j < file.functions.length; j++) {
          const func = file.functions[j] as LcovFile['functions'][number]
          const name = func.name || `anonymous_${j}`
          lcov += `FN:${func.line},${name}\n`
          fnda += `FNDA:${func.count},${name}\n`
        }
        lcov += fnda

        // FNF:<number of functions found>, FNH:<number of functions hit>
        lcov += `FNF:${file.totalFunctionCount}\n`
        lcov += `FNH:${file.coveredFunctionCount}\n`

        // BRDA:<line number>,<block number>,<branch number>,<taken>
        for (let j = 0; j < file.branches.length; j++) {
          lcov += `BRDA:${(file.branches[j] as { line: number }).line},${j},0,${(file.branches[j] as { count: number }).count}\n`
        }

        // BRF:<number of branches found>, BRH:<number of branches hit>
        lcov += `BRF:${file.totalBranchCount}\n`
        lcov += `BRH:${file.coveredBranchCount}\n`

        // DA:<line number>,<execution count> for each instrumented line
        const sortedLines = [...file.lines].sort((a, b) => a.line - b.line)
        for (const line of sortedLines) {
          lcov += `DA:${line.line},${line.count}\n`
        }

        // LH:<lines with a non-zero count>, LF:<instrumented lines>
        lcov += `LH:${file.coveredLineCount}\n`
        lcov += `LF:${file.totalLineCount}\n`

        lcov += 'end_of_record\n'
      }
    } catch (error) {
      callback(error as Error)
      return
    }
    callback(null, lcov)
  }
}
pinName(LcovReporter, 'LcovReporter')
