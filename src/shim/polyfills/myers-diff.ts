// Node 24.11.1's `internal/assert/myers_diff`: the line diff `util.diff` returns and `assert`'s `AssertionError` prints.
// `myersDiff` walks the shortest edit script of two lists (or two strings, character by character) and answers it
// back to front, as Node does; `printMyersDiff` and `printSimpleMyersDiff` lay that answer out as the message text.
// Node's primordials are written as the methods they call, and its internal error as this package's argument error.
// A page has no terminal, so Node's colour table (which is empty when stderr is not one) is empty here too: the
// printers add no escape sequence.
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

import { outOfRangeError } from '../arg-errors.js'

/** What one entry of a diff does: -1 deletes the value, 0 keeps it, 1 inserts it. */
export type DiffOperation = -1 | 0 | 1

/** One entry of a diff: the operation and the line (or character) it applies to. */
export type DiffEntry = [operation: DiffOperation, value: string]

const kNopLinesToCollapse = 5
const kOperations = {
  DELETE: -1,
  NOP: 0,
  INSERT: 1
} as const

/** Node's colour table with no terminal behind it: every escape is empty, and `hasColors` is false. */
const colors = {
  blue: '',
  green: '',
  white: '',
  red: '',
  gray: '',
  hasColors: false
}

function areLinesEqual (actual: string, expected: string, checkCommaDisparity: boolean): boolean {
  if (actual === expected) return true
  if (checkCommaDisparity) return (actual + ',') === expected || actual === (expected + ',')
  return false
}

/**
 * The shortest edit script from `actual` to `expected`, last entry first (`util.diff` reverses it). With
 * `checkCommaDisparity` a line equal to the other but for a trailing comma counts as equal.
 */
export function myersDiff (actual: ArrayLike<string>, expected: ArrayLike<string>, checkCommaDisparity = false): DiffEntry[] {
  const actualLength = actual.length
  const expectedLength = expected.length
  const max = actualLength + expectedLength

  if (max > 2 ** 31 - 1) throw outOfRangeError('myersDiff input size', '< 2^31', max)
  // Two empty inputs have nothing to edit. Node's loop reads outside its first row there and falls off the end with no
  // answer (`undefined`), which is why Node's `util.diff([], [])` throws a TypeError: util-diff.ts keeps that.
  if (max === 0) return []

  const v = new Int32Array(2 * max + 1)
  const trace: Int32Array[] = []

  for (let diffLevel = 0; diffLevel <= max; diffLevel++) {
    trace.push(new Int32Array(v)) // Clone the current state of `v`

    for (let diagonalIndex = -diffLevel; diagonalIndex <= diffLevel; diagonalIndex += 2) {
      const offset = diagonalIndex + max
      // Read as Node reads them: at the first and last diagonal one of the two lies outside `v`, and is not used.
      const previousOffset = v[offset - 1]!
      const nextOffset = v[offset + 1]!
      let x = diagonalIndex === -diffLevel || (diagonalIndex !== diffLevel && previousOffset < nextOffset)
        ? nextOffset
        : previousOffset + 1
      let y = x - diagonalIndex

      while (
        x < actualLength &&
        y < expectedLength &&
        areLinesEqual(actual[x]!, expected[y]!, checkCommaDisparity)
      ) {
        x++
        y++
      }

      v[offset] = x

      if (x >= actualLength && y >= expectedLength) return backtrack(trace, actual, expected, checkCommaDisparity)
    }
  }
  // The last level always reaches the corner, so the loop returns before this point.
  return []
}

function backtrack (trace: Int32Array[], actual: ArrayLike<string>, expected: ArrayLike<string>, checkCommaDisparity: boolean): DiffEntry[] {
  const actualLength = actual.length
  const expectedLength = expected.length
  const max = actualLength + expectedLength

  let x = actualLength
  let y = expectedLength
  const result: DiffEntry[] = []

  for (let diffLevel = trace.length - 1; diffLevel >= 0; diffLevel--) {
    const v = trace[diffLevel]!
    const diagonalIndex = x - y
    const offset = diagonalIndex + max

    let prevDiagonalIndex
    if (
      diagonalIndex === -diffLevel ||
      (diagonalIndex !== diffLevel && v[offset - 1]! < v[offset + 1]!)
    ) {
      prevDiagonalIndex = diagonalIndex + 1
    } else {
      prevDiagonalIndex = diagonalIndex - 1
    }

    const prevX = v[prevDiagonalIndex + max]!
    const prevY = prevX - prevDiagonalIndex

    while (x > prevX && y > prevY) {
      const actualItem = actual[x - 1]!
      const value = checkCommaDisparity && !actualItem.endsWith(',') ? expected[y - 1]! : actualItem
      result.push([kOperations.NOP, value])
      x--
      y--
    }

    if (diffLevel > 0) {
      if (x > prevX) result.push([kOperations.INSERT, actual[--x]!])
      else result.push([kOperations.DELETE, expected[--y]!])
    }
  }

  return result
}

/** A diff as one block of text, an entry after another with no marker (a terminal would colour them). */
export function printSimpleMyersDiff (diff: readonly DiffEntry[]): string {
  let message = ''

  for (let diffIdx = diff.length - 1; diffIdx >= 0; diffIdx--) {
    const { 0: operation, 1: value } = diff[diffIdx]!
    let color = colors.white

    if (operation === kOperations.INSERT) color = colors.green
    else if (operation === kOperations.DELETE) color = colors.red

    message += `${color}${value}${colors.white}`
  }

  return `\n${message}`
}

/**
 * A diff as `+` and `-` lines, with a run of more than five unchanged lines cut to its first five and an ellipsis
 * (`skipped` says one was). `operator` is the assertion's, `partialDeepStrictEqual` marks an insert differently.
 */
export function printMyersDiff (diff: readonly DiffEntry[], operator?: string): { message: string, skipped: boolean } {
  let message = ''
  let skipped = false
  let nopCount = 0

  for (let diffIdx = diff.length - 1; diffIdx >= 0; diffIdx--) {
    const { 0: operation, 1: value } = diff[diffIdx]!
    const previousOperation = diffIdx < diff.length - 1 ? diff[diffIdx + 1]![0] : null

    // Avoid grouping if only one line would have been grouped otherwise
    if (previousOperation === kOperations.NOP && operation !== previousOperation) {
      if (nopCount === kNopLinesToCollapse + 1) {
        message += `${colors.white}  ${diff[diffIdx + 1]![1]}\n`
      } else if (nopCount === kNopLinesToCollapse + 2) {
        message += `${colors.white}  ${diff[diffIdx + 2]![1]}\n`
        message += `${colors.white}  ${diff[diffIdx + 1]![1]}\n`
      } else if (nopCount >= kNopLinesToCollapse + 3) {
        message += `${colors.blue}...${colors.white}\n`
        message += `${colors.white}  ${diff[diffIdx + 1]![1]}\n`
        skipped = true
      }
      nopCount = 0
    }

    if (operation === kOperations.INSERT) {
      if (operator === 'partialDeepStrictEqual') {
        message += `${colors.gray}${colors.hasColors ? ' ' : '+'} ${value}${colors.white}\n`
      } else {
        message += `${colors.green}+${colors.white} ${value}\n`
      }
    } else if (operation === kOperations.DELETE) {
      message += `${colors.red}-${colors.white} ${value}\n`
    } else if (operation === kOperations.NOP) {
      if (nopCount < kNopLinesToCollapse) message += `${colors.white}  ${value}\n`
      nopCount++
    }
  }

  message = message.trimEnd()

  return { message: `\n${message}`, skipped }
}
