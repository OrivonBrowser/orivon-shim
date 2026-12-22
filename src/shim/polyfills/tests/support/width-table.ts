// Reads ICU's column width of every code point from the Node that runs this, as util-inspect-width-table.ts holds it:
// the sorted first-and-last pairs of the code points that are two columns wide and of those that take none. Run as a
// script it prints the two lists as TypeScript; the test of string-width.ts holds the committed lists equal to them.
//
//   node --experimental-strip-types src/shim/polyfills/tests/support/width-table.ts

import { fileURLToPath } from 'node:url'

type Icu = { getStringWidth: (text: string) => number }

function icuOfThisNode (): Icu {
  const icu = (process as unknown as { binding: (name: string) => Icu }).binding('icu')
  return icu
}

/** First and last code point of each run of code points whose ICU width is `width`, from U+0000 to U+10FFFF, surrogates left out. */
export function rangesOfWidth (width: 0 | 2, icu: Icu = icuOfThisNode()): number[] {
  const ranges: number[] = []
  let first = -1
  for (let code = 0; code <= 0x10ffff + 1; code++) {
    const surrogate = code >= 0xd800 && code <= 0xdfff
    const matches = code <= 0x10ffff && !surrogate && icu.getStringWidth(String.fromCodePoint(code)) === width
    if (matches && first === -1) first = code
    if (!matches && first !== -1) {
      ranges.push(first, code - 1)
      first = -1
    }
  }
  return ranges
}

function printList (name: string, ranges: readonly number[]): string {
  const lines: string[] = []
  for (let i = 0; i < ranges.length; i += 14) lines.push(`  ${ranges.slice(i, i + 14).map((code) => `0x${code.toString(16)}`).join(', ')}`)
  return `export const ${name}: readonly number[] = [\n${lines.join(',\n')}\n]`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${printList('WIDE', rangesOfWidth(2))}\n\n${printList('ZERO', rangesOfWidth(0))}\n`)
}
