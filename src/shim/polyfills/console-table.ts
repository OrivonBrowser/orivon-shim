// `console.table`'s grid: Node 24.11.1's lib/internal/cli_table.js. One box-drawn table, every cell left-aligned, a cell
// as wide as the columns the terminal gives its text (`getStringWidth`).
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

import { getStringWidth } from './util-inspect-width.js'

const tableChars = {
  middleMiddle: '─',
  rowMiddle: '┼',
  topRight: '┐',
  topLeft: '┌',
  leftMiddle: '├',
  topMiddle: '┬',
  bottomRight: '┘',
  bottomLeft: '└',
  bottomMiddle: '┴',
  rightMiddle: '┤',
  left: '│ ',
  right: ' │',
  middle: ' │ '
}

function renderRow (row: readonly string[], columnWidths: readonly number[]): string {
  let out = tableChars.left
  for (let i = 0; i < row.length; i++) {
    const cell = row[i] as string
    const len = getStringWidth(cell)
    const needed = (columnWidths[i] as number) - len
    // round(needed) + ceil(needed) will always add up to the amount
    // of spaces we need while also left justifying the output.
    out += cell + ' '.repeat(Math.ceil(needed))
    if (i !== row.length - 1) out += tableChars.middle
  }
  out += tableChars.right
  return out
}

/** The grid for the headings `head` over `columns` (one array per heading; a hole in a column is an empty cell). */
export function cliTable (head: readonly string[], columns: ReadonlyArray<readonly (string | undefined)[]>): string {
  const rows: string[][] = []
  const columnWidths = head.map((h) => getStringWidth(h))
  const longestColumn = Math.max(...columns.map((a) => a.length))

  for (let i = 0; i < head.length; i++) {
    const column = columns[i] as readonly (string | undefined)[]
    for (let j = 0; j < longestColumn; j++) {
      const row = rows[j] ?? (rows[j] = [])
      const value = row[i] = Object.prototype.hasOwnProperty.call(column, j) ? column[j] as string : ''
      const width = columnWidths[i] ?? 0
      const counted = getStringWidth(value)
      columnWidths[i] = Math.max(width, counted)
    }
  }

  const divider = columnWidths.map((i) => tableChars.middleMiddle.repeat(i + 2))

  let result = tableChars.topLeft +
               divider.join(tableChars.topMiddle) +
               tableChars.topRight + '\n' +
               renderRow(head, columnWidths) + '\n' +
               tableChars.leftMiddle +
               divider.join(tableChars.rowMiddle) +
               tableChars.rightMiddle + '\n'

  for (const row of rows) result += `${renderRow(row, columnWidths)}\n`

  result += tableChars.bottomLeft +
            divider.join(tableChars.bottomMiddle) +
            tableChars.bottomRight

  return result
}
