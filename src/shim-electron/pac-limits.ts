// What a PAC script may build and match, so that one that was not written well ends as a failed request and does not hold the page.

/** Thrown where a script passes a limit: its own `try` does not catch it. */
export class Endless extends Error {}

/** The longest array a script may make. */
export const MAX_LENGTH = 100_000
/** The longest text a script may build: far past any answer, and past any list of names it would write. */
export const MAX_TEXT = 4_000_000
/** The longest text a pattern is run on: a match cannot be stopped once begun, and its cost grows faster than the text. */
export const MAX_PATTERN_INPUT = 65_536
/** Arrays nested past this are not written out as text. */
export const MAX_DEPTH = 8

export const tooBig = (): Error => new Endless('the PAC script builds more than is run here')

/** How long `value` is written out as text, as far as it takes to say whether that passes `left`. */
export function textLength (value: unknown, left: number = MAX_TEXT, depth = 0): number {
  if (typeof value === 'string') return value.length
  if (!Array.isArray(value)) return 24
  if (depth >= MAX_DEPTH) return MAX_TEXT + 1
  let length = 0
  for (let at = 0; at < value.length && length <= left; at++) length += textLength(value[at], left - length, depth + 1) + 1
  return length
}

/** `value`, refused where it is a text too long, or an array whose text would be. */
export function sized<T> (value: T): T {
  if (textLength(value) > MAX_TEXT) throw tooBig()
  return value
}

/** Refuses a call of a method that would build past the limits, before it builds anything. */
export function measure (object: string | unknown[], key: string, args: unknown[]): void {
  if (Array.isArray(object)) {
    if (key === 'concat' && args.reduce<number>((sum, arg) => sum + (Array.isArray(arg) ? arg.length : 1), object.length) > MAX_LENGTH) throw tooBig()
    if ((key === 'push' || key === 'unshift') && object.length + args.length > MAX_LENGTH) throw tooBig()
    if (key === 'splice' && object.length + args.length - 2 > MAX_LENGTH) throw tooBig()
    if (key === 'join' && textLength(object) + object.length * textLength(args[0] ?? ',') > MAX_TEXT) throw tooBig()
    if (key === 'toString') sized(object)
    return
  }
  if (key === 'concat' && args.reduce<number>((sum, arg) => sum + textLength(arg), object.length) > MAX_TEXT) throw tooBig()
  if ((args[0] instanceof RegExp || key === 'match' || key === 'search') && object.length > MAX_PATTERN_INPUT) throw tooBig()
  if ((key === 'replace' || key === 'replaceAll') && typeof args[1] !== 'function') {
    // Each match writes the replacement, and each `$` in it may write the whole text again.
    const replacement = String(sized(args[1]))
    const each = replacement.length + (replacement.split('$').length - 1) * object.length
    if (object.length + (object.length + 1) * each > MAX_TEXT) throw tooBig()
  }
}
