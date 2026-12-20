// Node 24.11.1's `util.getCallSites` and `util.setTraceSigInt` (lib/util.js, lib/internal/util/trace_sigint.js).
//
// `getCallSites` answers the frames above its caller as Node's objects (`functionName`, `scriptId`, `scriptName`,
// `lineNumber`, `columnNumber`, `column`, on a null-prototype object), read from the text of the V8 stack the page's
// own engine writes: a page has no other way to see a frame. What that text lacks is what the row says. Positions are
// those of the script the page loaded (a bundle). `scriptId` is a number this module hands each script. The number of
// frames is capped by the page's own `Error.stackTraceLimit`, which this module never changes. A function whose name V8
// inferred from an assignment to a property of a capitalised object (`Foo.run = function () {}`) reads as the part
// after the dot. Frames Node does not list are left out as it leaves them out: the engine's own
// (`Array.map (<anonymous>)`) and the `async` frames of a continuation.
//
// `setTraceSigInt` starts or stops a SIGINT watchdog in Node; no SIGINT reaches a page, so it keeps nothing.

import { invalidArgType, invalidOption, outOfRangeError } from '../arg-errors.js'
import { codedError } from '../node-errors.js'
import { WORKER_THREADS_SYMBOL } from '../worker/symbols.js'

/** One frame, as Node's `util.getCallSites` lists it. */
export interface CallSite {
  functionName: string
  scriptId: string
  scriptName: string
  lineNumber: number
  columnNumber: number
  column: number
}

interface Frame {
  functionName: string
  /** What names the script: its URL, or the whole `eval at ...` origin for code made by `eval` and `new Function`. */
  scriptKey: string
  scriptName: string
  lineNumber: number
  columnNumber: number
}

const LOCATION = /^(.*):(\d+):(\d+)$/
const ALIAS = / \[as [^\]]*\]$/

/** A frame the engine writes for itself, which Node's stack walk does not list. */
function isEngineFrame (location: string): boolean {
  return location === '<anonymous>' || location === 'native' || location === 'unknown location' || location.startsWith('index ')
}

/**
 * The name of the function itself from what V8 prints before the location: `new A`, `Object.f [as g]`, `get p`. A method
 * call is printed with the receiver's type in front (`Foo.run`); a name V8 inferred from an assignment (`exports.run`)
 * is printed as it is. The text cannot tell the two apart, so a first part that starts with a capital letter, as a type's
 * name does, is taken for the type.
 */
function functionNameOf (printed: string): string {
  if (printed.startsWith('new ')) return printed.slice(4)
  let name = printed.replace(ALIAS, '')
  if (/^[A-Z]/.test(name)) name = name.slice(Math.max(name.indexOf('.') + 1, 0))
  return name === '<anonymous>' ? '' : name
}

/** One line of a V8 stack (`    at name (location)` or `    at location`) as a frame, or undefined for a frame Node leaves out. */
function parseFrame (line: string): Frame | undefined {
  const at = /^\s+at (.*)$/.exec(line)
  if (at === null) return undefined
  const rest = at[1]!
  if (rest.startsWith('async ')) return undefined

  const open = rest.endsWith(')') ? rest.indexOf(' (') : -1
  const printedName = open === -1 ? '' : rest.slice(0, open)
  const location = open === -1 ? rest : rest.slice(open + 2, -1)
  if (isEngineFrame(location)) return undefined

  const functionName = functionNameOf(printedName)
  if (location.startsWith('eval at ')) {
    // `eval at f (url:1:2), <anonymous>:3:4`: the code's own position follows the origin, and it has no script name.
    const own = LOCATION.exec(location.slice(location.lastIndexOf(', ') + 2))
    return { functionName, scriptKey: location.slice(0, location.lastIndexOf(', ')), scriptName: '', lineNumber: Number(own?.[2] ?? 0), columnNumber: Number(own?.[3] ?? 0) }
  }
  const parts = LOCATION.exec(location)
  if (parts === null) return { functionName, scriptKey: location, scriptName: location, lineNumber: 0, columnNumber: 0 }
  const scriptName = parts[1] === '<anonymous>' ? '' : parts[1]!
  return { functionName, scriptKey: scriptName, scriptName, lineNumber: Number(parts[2]), columnNumber: Number(parts[3]) }
}

const scriptIds = new Map<string, string>()

/** The id this module gave a script the first time one of its frames was listed: a string, as Node's, never a real script id. */
function scriptIdOf (key: string): string {
  let id = scriptIds.get(key)
  if (id === undefined) {
    id = String(scriptIds.size + 1)
    scriptIds.set(key, id)
  }
  return id
}

/** The first `frameCount` frames of a V8 stack's text, as call sites, the way Node lists them. */
export function callSitesOfStack (stack: string, frameCount: number): CallSite[] {
  const sites: CallSite[] = []
  for (const line of stack.split('\n')) {
    if (sites.length >= Math.trunc(frameCount)) break
    const frame = parseFrame(line)
    if (frame === undefined) continue
    sites.push({
      __proto__: null,
      functionName: frame.functionName,
      scriptId: scriptIdOf(frame.scriptKey),
      scriptName: frame.scriptName,
      lineNumber: frame.lineNumber,
      columnNumber: frame.columnNumber,
      column: frame.columnNumber
    } as CallSite)
  }
  return sites
}

function validateObject (value: unknown, name: string): void {
  if (value === null || Array.isArray(value) || typeof value !== 'object') throw invalidArgType(name, 'of type object', value)
}

function validateSourceMap (options: object): void {
  const { sourceMap } = options as { sourceMap?: unknown }
  if (sourceMap !== undefined && typeof sourceMap !== 'boolean') throw invalidOption('sourceMap', 'of type boolean', sourceMap)
}

/**
 * The call sites of the function that called this one and of its callers, nearest first: `frameCount` of them (1 to
 * 200, 10 by default). The first argument may be the options object instead (`{ sourceMap }`: accepted, and the page
 * has no source map to read).
 */
export function getCallSites (frameCount: unknown = 10, options?: unknown): CallSite[] {
  // If options is not provided check if frameCount is an object
  if (options === undefined) {
    if (typeof frameCount === 'object') {
      // If frameCount is an object, it is the options object
      validateObject(frameCount, 'options')
      validateSourceMap(frameCount as object)
      frameCount = 10
    }
  } else {
    validateObject(options, 'options')
    validateSourceMap(options as object)
  }

  if (typeof frameCount !== 'number') throw invalidArgType('frameCount', 'of type number', frameCount)
  if (frameCount < 1 || frameCount > 200 || Number.isNaN(frameCount)) throw outOfRangeError('frameCount', '>= 1 && <= 200', frameCount)

  // The stack is captured above this function, so its own frame is not in it and does not use up the page's limit.
  const holder: { stack?: unknown } = {}
  if (typeof Error.captureStackTrace === 'function') Error.captureStackTrace(holder, getCallSites)
  else holder.stack = new Error().stack?.replace(/^.*\n.*\n/, '')
  return typeof holder.stack === 'string' ? callSitesOfStack(holder.stack, frameCount) : []
}

/** Node's answer in a thread: the SIGINT watchdog belongs to the main one. */
export function setTraceSigInt (_enable?: unknown): void {
  const isMainThread = (globalThis as unknown as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL] === undefined
  if (!isMainThread) throw codedError(TypeError, 'ERR_WORKER_UNSUPPORTED_OPERATION', 'Calling util.setTraceSigInt is not supported in workers')
}
