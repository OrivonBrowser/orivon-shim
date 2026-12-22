// Reads a snapshot file as data. Node runs the file as a script in a context of its own and takes what it assigned to
// `exports`; a page has no second realm to run it in, and running a file from disk in the page itself would need
// `'unsafe-eval'` and give a file the page's whole authority. What Node writes, and what a person edits it into, is a list
// of assignments of text to `exports[<text>]`, and that is what this reads: text in single quotes, double quotes or a
// template with no `${}`, every escape JavaScript has, comments, and `exports = <value>` (which Node reports as a
// malformed file). A file that is anything else (a variable, a concatenation, a call) is a syntax error here.

/** A syntax error that says where the unsupported text is. */
function syntaxError (source: string, position: number, message: string): SyntaxError {
  const before = source.slice(0, position)
  const line = before.split(/\r\n|\r|\n/).length
  const column = position - Math.max(before.lastIndexOf('\n'), before.lastIndexOf('\r'))
  return new SyntaxError(`${message} (${line}:${column})`)
}

const HEX = /^[0-9a-fA-F]+$/

/**
 * The text assigned to each `exports[<key>]` in `source`, the last assignment winning, or `undefined` when the file
 * replaced `exports` itself with something that is not an object.
 */
export function parseSnapshotFile (source: string): Record<string, string> | undefined {
  const entries: Record<string, string> = Object.create(null) as Record<string, string>
  let replaced = false
  let position = 0
  let crossedLine = false

  const fail = (message: string): never => { throw syntaxError(source, position, message) }

  /** Whitespace and comments; `crossedLine` says whether a line ended in them, which is what lets a statement go without `;`. */
  function skipSpace (): void {
    crossedLine = false
    for (;;) {
      const char = source[position]
      if (char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029') { crossedLine = true; position++ } else if (char !== undefined && /\s/.test(char)) {
        position++
      } else if (char === '/' && source[position + 1] === '/') {
        while (position < source.length && !'\n\r\u2028\u2029'.includes(source[position] as string)) position++
      } else if (char === '/' && source[position + 1] === '*') {
        const end = source.indexOf('*/', position + 2)
        if (end === -1) fail('Invalid or unexpected token')
        if (/[\n\r\u2028\u2029]/.test(source.slice(position, end))) crossedLine = true
        position = end + 2
      } else {
        return
      }
    }
  }

  function readEscape (inTemplate: boolean): string {
    position++
    const char = source[position]
    position++
    switch (char) {
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      case 'b': return '\b'
      case 'f': return '\f'
      case 'v': return '\v'
      case '\r':
        if (source[position] === '\n') position++
        return ''
      case '\n': case '\u2028': case '\u2029': return ''
      case 'x': {
        const digits = source.slice(position, position + 2)
        if (digits.length !== 2 || !HEX.test(digits)) fail('Invalid hexadecimal escape sequence')
        position += 2
        return String.fromCharCode(parseInt(digits, 16))
      }
      case 'u': {
        if (source[position] === '{') {
          const end = source.indexOf('}', position)
          const digits = end === -1 ? '' : source.slice(position + 1, end)
          if (digits === '' || !HEX.test(digits) || parseInt(digits, 16) > 0x10FFFF) fail('Invalid Unicode escape sequence')
          position = end + 1
          return String.fromCodePoint(parseInt(digits, 16))
        }
        const digits = source.slice(position, position + 4)
        if (digits.length !== 4 || !HEX.test(digits)) fail('Invalid Unicode escape sequence')
        position += 4
        return String.fromCharCode(parseInt(digits, 16))
      }
      case undefined: return fail('Invalid or unexpected token')
      default:
        if (char === '0' && !/[0-9]/.test(source[position] ?? '')) return '\0'
        if (/[0-9]/.test(char)) {
          position--
          return fail(inTemplate ? 'Octal escape sequences are not allowed in template strings' : 'Octal escape sequences are not supported in a snapshot file')
        }
        return char
    }
  }

  /** The text of a string or template literal, from its opening quote. */
  function readText (): string {
    const quote = source[position]
    if (quote !== '\'' && quote !== '"' && quote !== '`') return fail('A snapshot file holds only text in quotes, not code')
    const template = quote === '`'
    position++
    let text = ''
    for (;;) {
      const char = source[position]
      if (char === undefined) return fail('Invalid or unexpected token')
      if (char === quote) { position++; return text }
      if (char === '\\') { text += readEscape(template); continue }
      if (template) {
        if (char === '$' && source[position + 1] === '{') return fail('A snapshot file holds only text, not template expressions')
        if (char === '\r') { // a template's line ends are `\n` whatever the file used
          position += source[position + 1] === '\n' ? 2 : 1
          text += '\n'
          continue
        }
      } else if (char === '\n' || char === '\r') {
        return fail('Invalid or unexpected token')
      }
      text += char
      position++
    }
  }

  /** A value `exports` may be replaced by; any of them leaves a file Node calls malformed. */
  function skipPrimitive (): void {
    const quote = source[position]
    if (quote === '\'' || quote === '"' || quote === '`') { readText(); return }
    const word = /^(?:null|undefined|true|false|NaN|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(source.slice(position))
    if (word === null) fail('A snapshot file holds only text in quotes, not code')
    position += (word as RegExpExecArray)[0].length
  }

  skipSpace()
  while (position < source.length) {
    if (source[position] === ';') {
      position++
      skipSpace()
      continue
    }
    if (!source.startsWith('exports', position) || /[\w$]/.test(source[position + 'exports'.length] ?? '')) {
      fail('A snapshot file holds only assignments to exports')
    }
    position += 'exports'.length
    skipSpace()
    if (source[position] === '[') {
      position++
      skipSpace()
      const key = readText()
      skipSpace()
      if (source[position] !== ']') fail('Unexpected token')
      position++
      skipSpace()
      if (source[position] !== '=') fail('Unexpected token')
      position++
      skipSpace()
      entries[key] = readText()
    } else if (source[position] === '=') {
      position++
      skipSpace()
      skipPrimitive()
      replaced = true
    } else {
      fail('Unexpected token')
    }
    skipSpace()
    if (source[position] === ';') {
      position++
    } else if (position < source.length && !crossedLine) {
      fail('Unexpected token')
    }
    skipSpace()
  }

  return replaced ? undefined : entries
}
