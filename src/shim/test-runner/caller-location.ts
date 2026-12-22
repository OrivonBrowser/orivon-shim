// Where a test was declared: the line, column and file of the code that called `test()`, `it()`, `t.test()` or a hook.
// Node's `getCallerLocation` reads the call stack in C++; here the stack text of an `Error` is parsed, so what it can
// say depends on the engine's frame format (V8's, which both Chromium and Node print).

/** `[line, column, file]` of the code two frames up, or undefined when the engine gave no usable frame. */
export type Location = [line: number, column: number, file: string]

const FRAME = /^\s*at (?:.*? \()?(.*?):(\d+):(\d+)\)?$/

/**
 * The location of the caller of the function that called this one: the frame before this function's caller.
 * `depth` is how many frames lie between this function and the code asked about (2 by default: this function,
 * the function that wants its caller's location, then the caller).
 */
export function getCallerLocation (depth = 2): Location | undefined {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = Math.max(limit, depth + 1)
  const stack = new Error().stack
  Error.stackTraceLimit = limit
  if (typeof stack !== 'string') return undefined
  const frames = stack.split('\n').filter((line) => /^\s*at /.test(line))
  const frame = frames[depth]
  if (frame === undefined) return undefined
  const match = FRAME.exec(frame)
  if (match === null) return undefined
  // Code made by `eval` or `new Function` has no file of its own: V8 names the place that made it ("eval at ..."), and Node
  // reports no location for a test declared there.
  const file = match[1] as string
  if (file === '<anonymous>' || file.startsWith('eval at ') || frame.includes(' (eval at ')) return undefined
  return [Number(match[2]), Number(match[3]), file]
}
