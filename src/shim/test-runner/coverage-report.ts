// The text report of a coverage summary, as the spec and tap reporters print a `test:coverage` event
// (Node's `getCoverageReport` in `internal/test_runner/utils`). A page collects no coverage, so no event reaches it
// from the runner; a reporter fed an event by hand still formats it as Node does.

import { relative, sep } from 'path/posix'
import { colors } from './colors.js'

const coverageColors = {
  high: (): string => colors.green,
  medium: (): string => colors.yellow,
  low: (): string => colors.red
}

const memo = new Map<string, string>()
function addTableLine (prefix: string, width: number): string {
  const key = `${prefix}-${width}`
  let value = memo.get(key)
  if (value === undefined) {
    value = `${prefix}${'-'.repeat(width)}\n`
    memo.set(key, value)
  }

  return value
}

const kHorizontalEllipsis = '…'
function truncateStart (string: string, width: number): string {
  return string.length > width ? `${kHorizontalEllipsis}${string.slice(string.length - width + 1)}` : string
}

function truncateEnd (string: string, width: number): string {
  return string.length > width ? `${string.slice(0, width - 1)}${kHorizontalEllipsis}` : string
}

function formatLinesToRanges (values: number[]): string[] {
  return values.reduce<number[][]>((prev, current, index, array) => {
    if ((index > 0) && ((current - (array[index - 1] as number)) === 1)) {
      (prev[prev.length - 1] as number[])[1] = current
    } else {
      prev.push([current])
    }
    return prev
  }, []).map((range) => range.join('-'))
}

interface CoverageLine { line: number, count: number }
interface CoverageFile {
  path: string
  lines: CoverageLine[]
  [key: string]: unknown
}
interface CoverageSummary {
  workingDirectory: string
  files: CoverageFile[]
  totals: Record<string, number>
}

function getUncoveredLines (lines: CoverageLine[]): number[] {
  return lines.flatMap((line) => (line.count === 0 ? line.line : []))
}

function formatUncoveredLines (lines: number[], table: boolean): string {
  if (table) return formatLinesToRanges(lines).join(' ')
  return lines.join(', ')
}

const kColumns = ['line %', 'branch %', 'funcs %']
const kColumnsKeys = ['coveredLinePercent', 'coveredBranchPercent', 'coveredFunctionPercent']
const kSeparator = ' | '

interface TreeNode { file?: CoverageFile, [part: string]: TreeNode | CoverageFile | undefined }

function buildFileTree (summary: CoverageSummary): { tree: TreeNode, treeDepth: number, longestFile: number } {
  const tree: TreeNode = { __proto__: null } as unknown as TreeNode
  let treeDepth = 1
  let longestFile = 0

  summary.files.forEach((file) => {
    let longestPart = 0
    const parts = relative(summary.workingDirectory, file.path).split(sep)
    let current = tree

    parts.forEach((part, index) => {
      current[part] ||= { __proto__: null } as unknown as TreeNode
      current = current[part] as TreeNode
      // The last part is the file itself.
      if (index === parts.length - 1) {
        current.file = file
      }
      longestPart = Math.max(longestPart, part.length)
    })

    treeDepth = Math.max(treeDepth, parts.length)
    longestFile = Math.max(longestPart, longestFile)
  })

  return { tree, treeDepth, longestFile }
}

type Cell = string | number

/** The report text for `summary`, each line led by `pad` and `symbol`, in `color`, as a table or as plain lines. */
export function getCoverageReport (pad: string, summary: CoverageSummary, symbol: string, color: string, table: boolean): string {
  const prefix = `${pad}${symbol}`
  let report = `${color}${prefix}start of coverage report\n`

  let filePadLength = 0
  let columnPadLengths: number[] = []
  let uncoveredLinesPadLength = 0
  let tableWidth = 0

  const columns = (globalThis.process?.stdout as { columns?: number } | undefined)?.columns as number

  const { tree, treeDepth, longestFile } = buildFileTree(summary)
  if (table) {
    // Column sizes follow the tree.
    filePadLength = longestFile
    filePadLength += (treeDepth - 1)
    if (color) {
      filePadLength += 2
    }
    filePadLength = Math.max(filePadLength, 'all files'.length)
    if (filePadLength > (columns / 2)) {
      filePadLength = Math.floor(columns / 2)
    }
    const fileWidth = filePadLength + 2

    columnPadLengths = kColumns.map((column) => Math.max(column.length, 6))
    const columnsWidth = columnPadLengths.reduce((acc, columnPadLength) => acc + columnPadLength + 3, 0)

    uncoveredLinesPadLength = summary.files.reduce((acc, file) =>
      Math.max(acc, formatUncoveredLines(getUncoveredLines(file.lines), table).length), 0)
    uncoveredLinesPadLength = Math.max(uncoveredLinesPadLength, 'uncovered lines'.length)
    const uncoveredLinesWidth = uncoveredLinesPadLength + 2

    tableWidth = fileWidth + columnsWidth + uncoveredLinesWidth

    const availableWidth = (columns || Infinity) - prefix.length
    const columnsExtras = tableWidth - availableWidth
    if (columnsExtras > 0) {
      filePadLength = Math.min(availableWidth * 0.5, filePadLength)
      uncoveredLinesPadLength = Math.max(availableWidth - columnsWidth - (filePadLength + 2) - 2, 1)
      tableWidth = availableWidth
    } else {
      uncoveredLinesPadLength = Infinity
    }
  }

  function getCell (string: string, width: number, pad: ((value: string, width: number) => string) | false, truncate: ((value: string, width: number) => string) | false, coverage?: Cell): string {
    if (!table) return string

    let result = string
    if (pad) result = pad(result, width)
    if (truncate) result = truncate(result, width)
    if (color && coverage !== undefined) {
      const percent = Number(coverage)
      if (percent > 90) return `${coverageColors.high()}${result}${color}`
      if (percent > 50) return `${coverageColors.medium()}${result}${color}`
      return `${coverageColors.low()}${result}${color}`
    }
    return result
  }

  const padEnd = (value: string, width: number): string => value.padEnd(width)
  const padStart = (value: string, width: number): string => value.padStart(width)

  function writeReportLine ({ file, depth = 0, coveragesColumns, fileCoverage, uncoveredLines }: { file: string, depth?: number, coveragesColumns: Cell[], fileCoverage: number | undefined, uncoveredLines: string }): string {
    const fileColumn = `${prefix}${' '.repeat(depth)}${getCell(file, filePadLength - depth, padEnd, truncateStart, fileCoverage)}`
    const coverageColumns = coveragesColumns.map((coverage, j) => {
      const coverageText = typeof coverage === 'number' ? coverage.toFixed(2) : coverage
      return getCell(coverageText, columnPadLengths[j] as number, padStart, false, coverage)
    }).join(kSeparator)

    const uncoveredLinesColumn = getCell(uncoveredLines, uncoveredLinesPadLength, false, truncateEnd)

    return `${fileColumn}${kSeparator}${coverageColumns}${kSeparator}${uncoveredLinesColumn}\n`
  }

  function printCoverageBodyTree (node: TreeNode, depth = 0): void {
    for (const key in node) {
      const entry = node[key] as TreeNode
      if (entry.file !== undefined) {
        const file = entry.file
        const fileName = file.path.split(sep).pop() as string

        let fileCoverage = 0
        const coverages = kColumnsKeys.map((columnKey) => {
          const percent = file[columnKey] as number
          fileCoverage += percent
          return percent
        })
        fileCoverage /= kColumnsKeys.length

        const uncoveredLines = formatUncoveredLines(getUncoveredLines(file.lines), table)

        report += writeReportLine({ file: fileName, depth, coveragesColumns: coverages, fileCoverage, uncoveredLines })
      } else {
        report += writeReportLine({ file: key, depth, coveragesColumns: columnPadLengths.map(() => ''), fileCoverage: undefined, uncoveredLines: '' })
        printCoverageBodyTree(entry, depth + 1)
      }
    }
  }

  if (table) report += addTableLine(prefix, tableWidth)

  report += writeReportLine({ file: 'file', coveragesColumns: kColumns, fileCoverage: undefined, uncoveredLines: 'uncovered lines' })

  if (table) report += addTableLine(prefix, tableWidth)

  printCoverageBodyTree(tree)

  if (table) report += addTableLine(prefix, tableWidth)

  const allFilesCoverages = kColumnsKeys.map((columnKey) => summary.totals[columnKey] as number)
  report += writeReportLine({ file: 'all files', coveragesColumns: allFilesCoverages, fileCoverage: undefined, uncoveredLines: '' })

  if (table) report += addTableLine(prefix, tableWidth)

  report += `${prefix}end of coverage report\n`
  if (color) {
    report += colors.white
  }
  return report
}
