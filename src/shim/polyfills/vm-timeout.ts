// `vm`'s `timeout`. Nothing can stop a synchronous run from outside, so a script run with one has a clock check written
// into its text: at the head of each loop body and each function, and, always reading the clock, at the head of each
// `catch` and `finally`, so an expired script cannot go on from either. Text passed to a direct `eval` is read the same
// way as it arrives. Every insertion stays on its line, so a stack frame still names the line the caller wrote; a
// column after one moves. What has no check is one call into the engine (a regular expression that backtracks, a sort of
// a huge array) and code the run did not read: the error is then thrown once the run returns.

import { codedError } from '../node-errors.js'
import { ScriptParser, RESERVED_PREFIX } from './vm-source.js'

/**
 * The one name the checks are written with. Text the page's own `eval` runs finds it as a property of the page's global;
 * a context's evaluator binds it inside its scope (vm-context.ts), where a free name would otherwise pass two proxies.
 */
export const CLOCK = `${RESERVED_PREFIX}Clock`

/** At most this many checks pass between two readings of the clock, which costs some 50 ns each. */
const MAX_STRIDE = 64

interface Deadline { readonly end: number, readonly ms: number }

/** The runs with a `timeout` that have not ended, outermost first. */
const deadlines: Deadline[] = []

let left = 1
let stride = 1
let last = 0

const now = (): number => performance.now()

function timedOut (ms: number): Error {
  return codedError(Error, 'ERR_SCRIPT_EXECUTION_TIMEOUT', `Script execution timed out after ${ms}ms`)
}

/** Throws for the outermost run whose time is up: a run inside it must not be what catches the error. */
function expire (at: number): void {
  for (const deadline of deadlines) if (at >= deadline.end) throw timedOut(deadline.ms)
}

/** The check of a loop body or a function. It reads the clock every time while checks are far apart. */
function tick (): void {
  if (deadlines.length === 0 || --left > 0) return
  const at = now()
  stride = at - last > 1 ? 1 : Math.min(stride * 2, MAX_STRIDE)
  left = stride
  last = at
  expire(at)
}

/** The check of a `catch` or a `finally`: the script's own code there must not run once the time is up. */
function held (): void {
  if (deadlines.length !== 0) expire(now())
}

/** What a direct `eval` is given: a string is read for checks while a run has a `timeout`. */
function source (value: unknown): unknown {
  return typeof value === 'string' && deadlines.length !== 0 ? instrument(value) : value
}

/** What the name of `CLOCK` holds. */
export const clock = { t: tick, h: held, s: source }

function installClock (): void {
  if (CLOCK in globalThis) return
  Object.defineProperty(globalThis, '$ovmClock', { value: clock, writable: true, configurable: true })
}

/** Runs `run`, throwing Node's `ERR_SCRIPT_EXECUTION_TIMEOUT` where it takes `ms` milliseconds or more, however it ends. */
export function runWithTimeout<T> (ms: number, run: () => T): T {
  installClock()
  const deadline = { end: now() + ms, ms }
  deadlines.push(deadline)
  left = stride = 1
  try {
    return run()
  } finally {
    deadlines.pop()
    // A script may have swallowed the error through code that has no check, or ended without meeting one.
    if (now() >= deadline.end) throw timedOut(ms) // eslint-disable-line no-unsafe-finally
  }
}

/** Whether a run with a `timeout` is going on, so code made now needs its checks. */
export function timing (): boolean {
  return deadlines.length !== 0
}

interface AstNode { type: string, start: number, end: number, [key: string]: unknown }

interface Insert { at: number, closes: boolean, text: string }

function isNode (value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'
}

// A declaration completes with no value, so the value a loop or a `try` gives the script is the one it gave before.
const TICK = `const ${RESERVED_PREFIX}T=${CLOCK}.t();`
const HELD = `const ${RESERVED_PREFIX}T=${CLOCK}.h();`

/** The position after a block's `{` and after its `"use strict"` and other directives. */
function headOf (block: AstNode): { at: number, text: string } {
  let at = block.start + 1
  let text = ''
  for (const statement of block.body as AstNode[]) {
    if (typeof statement.directive !== 'string') break
    at = statement.end
    text = ';'
  }
  return { at, text }
}

/** The insertions under `node`, those that close a node after those of everything inside it. */
function collect (node: AstNode, into: Insert[]): void {
  let close: string | undefined
  let closeAt = 0
  const open = (at: number, text: string): void => { into.push({ at, closes: false, text }) }
  const head = (block: AstNode, check: string): void => {
    const { at, text } = headOf(block)
    open(at, text + check)
  }
  switch (node.type) {
    case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'WhileStatement': case 'DoWhileStatement': {
      const body = node.body as AstNode
      if (body.type === 'BlockStatement') head(body, TICK)
      else {
        open(body.start, `{${TICK}`)
        close = '}'
        closeAt = body.end
      }
      break
    }
    case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
      const body = node.body as AstNode
      if (body.type === 'BlockStatement') head(body, TICK)
      else {
        open(body.start, `(${CLOCK}.t(),`)
        close = ')'
        closeAt = body.end
      }
      break
    }
    case 'CatchClause': head(node.body as AstNode, HELD); break
    case 'TryStatement': if (isNode(node.finalizer)) head(node.finalizer, HELD); break
    case 'CallExpression': {
      const callee = node.callee as AstNode
      const argument = (node.arguments as AstNode[])[0]
      if (callee.type === 'Identifier' && callee.name === 'eval' && argument !== undefined && argument.type !== 'SpreadElement') {
        open(argument.start, `${CLOCK}.s(`)
        close = ')'
        closeAt = argument.end
      }
      break
    }
    default: break
  }
  for (const key of Object.keys(node)) {
    const child = node[key]
    if (Array.isArray(child)) {
      for (const item of child) if (isNode(item)) collect(item, into)
    } else if (isNode(child)) {
      collect(child, into)
    }
  }
  if (close !== undefined) into.push({ at: closeAt, closes: true, text: close })
}

/** `code` with its clock checks; a text `acorn` cannot read is left as it is, for the engine to judge. */
export function instrument (code: string): string {
  let program: unknown
  try {
    program = ScriptParser.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true })
  } catch {
    return code
  }
  const inserts: Insert[] = []
  collect(program as AstNode, inserts)
  // The sort is stable: at one position what closes comes before what opens, each kind in the order it was found.
  inserts.sort((a, b) => a.at - b.at || Number(b.closes) - Number(a.closes))
  let out = ''
  let position = 0
  for (const insert of inserts) {
    out += code.slice(position, insert.at) + insert.text
    position = insert.at
  }
  return out + code.slice(position)
}
