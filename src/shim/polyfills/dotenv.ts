// Node 24.11.1's dotenv grammar (src/node_dotenv.cc), the parser behind `util.parseEnv`, `process.loadEnvFile` and
// `--env-file`: `KEY=value` lines, an optional `export ` prefix, values in single quotes, double quotes or backticks
// (a quoted value may span lines; `\n` inside double quotes becomes a newline), `#` comments after an unquoted value
// and on lines of their own, CRLF line ends, a key with no value. Node's C++ is written here as the same steps over
// index ranges of one string, so every quirk of the grammar is Node's, not a reading of what dotenv files usually mean.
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

import { invalidArgType } from '../arg-errors.js'

/** A lone surrogate is not text: Node hands the parser the string as UTF-8, where it is U+FFFD. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Node keeps the entries in a `std::map`: ordered by the bytes of the key, which is its UTF-8 and so its code points. */
function byCodePoint (a: string, b: string): number {
  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    let x = a.charCodeAt(i)
    let y = b.charCodeAt(i)
    if (x === y) continue
    // UTF-16 puts the surrogates of the characters beyond U+FFFF below U+E000 to U+FFFF; their code points are above.
    if (x >= 0xD800 && y >= 0xD800) {
      x += x >= 0xE000 ? -0x800 : 0x2000
      y += y >= 0xE000 ? -0x800 : 0x2000
    }
    return x - y
  }
  return a.length - b.length
}

/** What `trim_spaces` strips: a space, a tab or a newline. */
function isSpace (char: string | undefined): boolean {
  return char === ' ' || char === '\t' || char === '\n'
}

/**
 * The entries of a dotenv file as Node's parser reads them, in the order Node's `util.parseEnv` lists them (by key,
 * then JavaScript's own rule for index-like keys). A later line for a key replaces an earlier one.
 */
export function parseEnv (content: string): Record<string, string> {
  if (typeof content !== 'string') throw invalidArgType('content', 'of type string', content)
  const store = parseContent(content)
  const result: Record<string, string> = {}
  for (const key of [...store.keys()].sort(byCodePoint)) result[key] = store.get(key)!
  return result
}

/** `Dotenv::ParseContent`: the key to value map of a dotenv text. */
function parseContent (input: string): Map<string, string> {
  const store = new Map<string, string>()
  // Handle windows newlines "\r\n": remove "\r" and keep only "\n"
  const lines = input.replace(LONE_SURROGATE, '\uFFFD').replaceAll('\r', '')

  // `content` is lines[start, end): Node's string_view. Only its front moves, apart from the first trim.
  let start = 0
  let end = lines.length
  /** `trim_spaces` on lines[from, to): the range without leading and trailing spaces, tabs and newlines. */
  const trim = (from: number, to: number): [number, number] => {
    while (from < to && isSpace(lines[from])) from++
    while (to > from && isSpace(lines[to - 1])) to--
    return [from, to]
  }
  /** `content.find(char, from)`: the index of the first `char` at or after `from` inside content, else -1. */
  const find = (char: string, from: number): number => {
    const at = lines.indexOf(char, from)
    return at === -1 || at >= end ? -1 : at
  }

  ;[start, end] = trim(start, end)

  while (start < end) {
    // Skip empty lines and comments
    if (lines[start] === '\n' || lines[start] === '#') {
      const newline = find('\n', start)
      // Remove everything up to and including the newline character; with none, the rest is a comment
      start = newline !== -1 ? newline + 1 : end
      continue
    }

    // Find the next equals sign or newline in a single pass.
    let equalOrNewline = -1
    for (let i = start; i < end; i++) {
      if (lines[i] === '=' || lines[i] === '\n') { equalOrNewline = i; break }
    }

    // If we found nothing or found a newline before equals, the line is invalid
    if (equalOrNewline === -1 || lines[equalOrNewline] === '\n') {
      if (equalOrNewline !== -1) {
        start = equalOrNewline + 1
        ;[start, end] = trim(start, end)
        continue
      }
      break
    }

    // We found an equals sign, extract the key
    let [keyStart, keyEnd] = [start, equalOrNewline]
    start = equalOrNewline + 1
    ;[keyStart, keyEnd] = trim(keyStart, keyEnd)

    // If the value is not present (e.g. KEY=) set it to an empty string
    if (start >= end || lines[start] === '\n') {
      store.set(lines.slice(keyStart, keyEnd), '')
      continue
    }

    ;[start, end] = trim(start, end)

    // Skip lines with empty keys after trimming spaces.
    if (keyStart === keyEnd) continue

    // Remove export prefix from key and ensure proper spacing.
    if (lines.slice(keyStart, keyEnd).startsWith('export ')) {
      keyStart += 7
      ;[keyStart, keyEnd] = trim(keyStart, keyEnd)
    }
    const key = lines.slice(keyStart, keyEnd)

    // In case the last line is a single key without value
    if (start >= end) {
      store.set(key, '')
      break
    }

    // Expand new line if \n it's inside double quotes
    if (lines[start] === '"') {
      const closingQuote = find('"', start + 1)
      if (closingQuote !== -1) {
        const value = lines.slice(start + 1, closingQuote)
        // Replace \n with actual newlines in double-quoted strings
        store.set(key, value.replaceAll('\\n', '\n'))
        const newline = find('\n', closingQuote + 1)
        // With no newline the last line is a single key/value pair
        start = newline !== -1 ? newline + 1 : end
        continue
      }
    }

    // Handle quoted values (single quotes, double quotes, backticks)
    if (lines[start] === "'" || lines[start] === '"' || lines[start] === '`') {
      const closingQuote = find(lines[start]!, start + 1)

      // Check if the closing quote is not found
      if (closingQuote === -1) {
        // If a newline exists, the entire line is the value, quote included
        const newline = find('\n', start)
        if (newline !== -1) {
          store.set(key, lines.slice(start, newline))
          start = newline + 1
        } else {
          // No newline - take rest of content
          store.set(key, lines.slice(start, end))
          break
        }
      } else {
        // Found closing quote - take content between quotes
        store.set(key, lines.slice(start + 1, closingQuote))
        const newline = find('\n', closingQuote + 1)
        // Use +1 to discard the '\n' itself => next line
        start = newline !== -1 ? newline + 1 : end
        // No valid data here, skip to next line
        continue
      }
    } else {
      // Regular key value pair.
      const newline = find('\n', start)
      const lineEnd = newline !== -1 ? newline : end
      let valueEnd = lineEnd
      // A comment after the value: KEY=value # comment
      // Searched inside this line only: a search to the end of the file would read the rest of it for every value.
      const hash = lines.slice(start, lineEnd).indexOf('#')
      if (hash !== -1) valueEnd = start + hash
      const [valueStart, trimmedEnd] = trim(start, valueEnd)
      store.set(key, lines.slice(valueStart, trimmedEnd))
      start = newline !== -1 ? newline + 1 : end
    }

    ;[start, end] = trim(start, end)
  }

  return store
}
