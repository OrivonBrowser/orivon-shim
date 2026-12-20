// What kind of function a value is, for `util.types.isAsyncFunction` and `isGeneratorFunction`: Node reads the kind the engine
// recorded when it compiled the function, which a script cannot, so the answer comes from the function's source text,
// asked through the intrinsic `Function.prototype.toString` (which no `toString`, `Symbol.toStringTag` or prototype of the
// function can change) and read as the grammar names its start.
//
// The source of a function starts with what makes it one of four kinds:
// - `async function`, `async function*`, `async *name(`, `async name(`, `async [name](` and `async x =>`: asynchronous;
// - `function*` and `*name(`: a generator; the async forms with a `*` are both;
// - `async (` is an asynchronous arrow function, or a method named `async`: the text after the closing parenthesis tells,
//   `=>` against `{`;
// - `async =>` is an arrow function whose parameter is named `async`, and anything else is neither.
// A bound function, a Proxy and a built-in answer `function () { [native code] }`: neither, as in Node.

const functionToString = Function.prototype.toString
// Held from load, so a script that replaces one of them afterwards changes no answer (`util.inspect` asks this file).
const charCodeAt = String.prototype.charCodeAt
const apply = Reflect.apply
const getPrototypeOf = Reflect.getPrototypeOf
const AsyncFunctionPrototype = getPrototypeOf(async function () {})

export interface FunctionKind {
  readonly async: boolean
  readonly generator: boolean
}

const NEITHER: FunctionKind = { async: false, generator: false }

/** White space and line terminators of ECMAScript: what `\s` matches. */
function isWhite (char: string | undefined): boolean {
  if (char === undefined) return false
  const code = apply(charCodeAt, char, [0]) as number
  return (code >= 9 && code <= 13) || code === 32 || code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 || code === 0x2029 || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff
}

/** Whether `char` ends a line. */
function isLineTerminator (char: string | undefined): boolean {
  return char === '\n' || char === '\r' || char === '\u2028' || char === '\u2029'
}

/** Whether `char` is one of the characters of `set`. */
function isOneOf (char: string, set: string): boolean {
  for (let index = 0; index < set.length; index++) if (set[index] === char) return true
  return false
}

/** Whether `word` is at `at` in `source`. */
function isAt (source: string, at: number, word: string): boolean {
  for (let index = 0; index < word.length; index++) if (source[at + index] !== word[index]) return false
  return true
}

/** Whether `char` can continue an identifier: an ASCII letter, digit, `_`, `$`, a backslash escape, or any character beyond ASCII that is not white space. */
function isIdentifierPart (char: string | undefined): boolean {
  if (char === undefined) return false
  const code = apply(charCodeAt, char, [0]) as number
  if (code < 128) return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code === 92
  return !isWhite(char)
}

/** The index of the first character at or after `at` that is not white space and not inside a comment. */
function skipTrivia (source: string, at: number): number {
  while (at < source.length) {
    const char = source[at]
    if (isWhite(char)) {
      at++
    } else if (char === '/' && source[at + 1] === '/') {
      while (at < source.length && !isLineTerminator(source[at])) at++
    } else if (char === '/' && source[at + 1] === '*') {
      at += 2
      while (at < source.length && !(source[at] === '*' && source[at + 1] === '/')) at++
      at += 2
    } else {
      break
    }
  }
  return at < source.length ? at : source.length
}

/** Whether the word `word` starts at `at`, and is the whole of its identifier. */
function hasWord (source: string, at: number, word: string): boolean {
  return isAt(source, at, word) && !isIdentifierPart(source[at + word.length])
}

/** The characters after which a `/` starts a regular expression, not a division. */
const BEFORE_EXPRESSION = '(,=:[!&|?{};+-*%<>~^'

/** The index of the quote that closes the string, or the template's `${}`-free text, that opens at `at`; the template is read by `templateEnd`. */
function quoteEnd (source: string, at: number): number {
  const quote = source[at]
  for (let index = at + 1; index < source.length; index++) {
    if (source[index] === '\\') index++
    else if (source[index] === quote) return index
  }
  return source.length
}

/** The index of the `/` that closes the regular expression opened at `at`: a `/` inside `[...]` or after a backslash does not. */
function regexEnd (source: string, at: number): number {
  let inClass = false
  for (let index = at + 1; index < source.length; index++) {
    const char = source[index]
    if (char === '\\') index++
    else if (char === '[') inClass = true
    else if (char === ']') inClass = false
    else if (char === '/' && !inClass) return index
  }
  return source.length
}

/** The index of the backtick that closes the template literal opened at `at`, reading each `${...}` as code. */
function templateEnd (source: string, at: number): number {
  for (let index = at + 1; index < source.length; index++) {
    const char = source[index]
    if (char === '\\') index++
    else if (char === '`') return index
    else if (char === '$' && source[index + 1] === '{') index = codeEnd(source, index + 2, '}')
  }
  return source.length
}

/**
 * The index of the `closer` that ends the code read from `from`, or `source.length` when there is none: brackets nest,
 * and strings, templates, comments and regular expressions are stepped over whole. Whether a `/` starts a regular
 * expression is told by the character before it, which is right for a parameter list.
 */
function codeEnd (source: string, from: number, closer: string): number {
  let depth = 0
  let previous = '('
  for (let at = from; at < source.length; at++) {
    const char = source[at] as string
    if (char === '/' && (source[at + 1] === '/' || source[at + 1] === '*')) {
      at = skipTrivia(source, at) - 1
    } else if (char === '/' && isOneOf(previous, BEFORE_EXPRESSION)) {
      at = regexEnd(source, at)
      previous = ')'
    } else if (char === '"' || char === "'") {
      at = quoteEnd(source, at)
      previous = ')'
    } else if (char === '`') {
      at = templateEnd(source, at)
      previous = ')'
    } else {
      if (char === '(' || char === '[' || char === '{') {
        depth++
      } else if (char === ')' || char === ']' || char === '}') {
        if (depth === 0) return char === closer ? at : source.length
        depth--
      }
      if (!isWhite(char)) previous = char
    }
  }
  return source.length
}

/** Whether a function whose source starts `async (` is an arrow function: `=>` follows the parenthesis that closes the parameters, where a method named `async` has `{`. `undefined` when the parameters cannot be read. */
function isAsyncArrow (source: string, open: number): boolean | undefined {
  const close = codeEnd(source, open + 1, ')')
  if (close >= source.length) return undefined
  const after = skipTrivia(source, close + 1)
  return source[after] === '=' && source[after + 1] === '>'
}

/** Whether `AsyncFunction.prototype` is in the prototype chain of `value`. */
function inheritsFromAsyncFunction (value: object): boolean {
  let prototype = getPrototypeOf(value)
  for (let depth = 0; prototype !== null && depth < 1000; depth++) {
    if (prototype === AsyncFunctionPrototype) return true
    prototype = getPrototypeOf(prototype)
  }
  return false
}

/** The kind a source text starts as. `value` is read only when the text cannot tell an `async (...) =>` from a method named `async`. */
export function kindOfSource (source: string, value?: object): FunctionKind {
  const start = skipTrivia(source, 0)
  if (hasWord(source, start, 'async')) {
    const next = skipTrivia(source, start + 5)
    if (source[next] === '(') {
      const arrow = isAsyncArrow(source, next) ?? (value !== undefined && inheritsFromAsyncFunction(value))
      return arrow ? { async: true, generator: false } : NEITHER
    }
    if (source[next] === '=' && source[next + 1] === '>') return NEITHER
    if (hasWord(source, next, 'function')) return { async: true, generator: source[skipTrivia(source, next + 8)] === '*' }
    return { async: true, generator: source[next] === '*' }
  }
  if (hasWord(source, start, 'function')) return { async: false, generator: source[skipTrivia(source, start + 8)] === '*' }
  if (source[start] === '*') return { async: false, generator: true }
  return NEITHER
}

/** The kind of `value`: neither for anything that is not a function, for a bound function and for a Proxy. */
export function functionKind (value: unknown): FunctionKind {
  if (typeof value !== 'function') return NEITHER
  let source: string
  try {
    source = apply(functionToString, value, []) as string
  } catch {
    return NEITHER
  }
  return kindOfSource(source, value)
}
