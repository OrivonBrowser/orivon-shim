// The text of a JavaScript or TypeScript source with its comments, and what its strings, templates and regular
// expressions hold, blanked out: every offset and line stays where it was, so a pattern found in the mask is code at
// that place in the source. Like the plugin, this file is erasable TypeScript.

/** A `/` after one of these starts a regular expression, not a division. `<` is left out, for JSX's closing tags. */
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%>~^]|(?<![\w$.])(?:return|typeof|case|delete|void|throw|new|in|of|do|else|yield|await))\s*$/

/** The index of the `quote` that closes a string or regular expression opened before `from`, on the same line; -1 where there is none. */
function closing (source: string, from: number, quote: string): number {
  let inClass = false
  for (let at = from; at < source.length; at++) {
    const char = source[at]
    if (char === '\\') at++
    else if (char === '\n') return -1
    else if (quote === '/' && char === '[') inClass = true
    else if (quote === '/' && char === ']') inClass = false
    else if (char === quote && !inClass) return at
  }
  return -1
}

/** `keep`: comments alone are blanked, and what strings, templates and regular expressions hold stays. */
export function maskSource (source: string, keep = false): string {
  const out = source.split('')
  const blank = (from: number, to: number): void => {
    for (let at = from; at < to; at++) if (out[at] !== '\n') out[at] = ' '
  }
  const blankText = (from: number, to: number): void => { if (!keep) blank(from, to) }
  /** The `{` still open inside each template substitution, innermost last. */
  const substitutions: number[] = []
  /** Blanks a template's text from `from`; answers where code goes on. */
  const template = (from: number): number => {
    for (let at = from; at < source.length; at++) {
      if (source[at] === '\\') { at++ } else if (source[at] === '`') {
        blankText(from, at)
        return at + 1
      } else if (source[at] === '$' && source[at + 1] === '{') {
        blankText(from, at)
        substitutions.push(0)
        return at + 2
      }
    }
    blankText(from, source.length)
    return source.length
  }
  let at = 0
  while (at < source.length) {
    const char = source[at] as string
    const next = source[at + 1]
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', at)
      blank(at, end === -1 ? source.length : end)
      at = end === -1 ? source.length : end
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', at + 2)
      blank(at, end === -1 ? source.length : end + 2)
      at = end === -1 ? source.length : end + 2
    } else if (char === '"' || char === "'" || (char === '/' && BEFORE_REGEX.test(out.slice(Math.max(0, at - 40), at).join('')))) {
      const end = closing(source, at + 1, char)
      if (end !== -1) blankText(at + 1, end)
      at = end === -1 ? at + 1 : end + 1
    } else if (char === '`') {
      at = template(at + 1)
    } else {
      const depth = substitutions.length - 1
      if (depth >= 0 && char === '{') substitutions[depth] = (substitutions[depth] as number) + 1
      else if (depth >= 0 && char === '}') {
        if (substitutions[depth] === 0) { substitutions.pop(); at = template(at + 1); continue }
        substitutions[depth] = (substitutions[depth] as number) - 1
      }
      at++
    }
  }
  return out.join('')
}
