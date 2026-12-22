// `console` module target (module-map.ts): the global console itself, as
// Node's `require('console') === console`. Each named export forwards to the
// global at call time, so a console the runtime or the app has since patched
// is the one that answers. `Console` is a console over given streams
// (console-class.ts), and loading this module sets it on the global console as Node's
// own `console.Console`: a bundle that carries this module has it, one that does not,
// does not.
//
// The members the page's console may lack answer as Node's do without an inspector:
// `profile`, `profileEnd` and `timeStamp` do nothing, `createTask` returns a task whose
// `run` calls the function it is given, and `context` returns a console over the global one.

import { Console } from './console-class.js'
import { pinNames } from '../pin-names.js'

export { Console }

type ConsoleMethod = (...args: unknown[]) => unknown

function forward (name: string): (...args: unknown[]) => void {
  return (...args) => { (globalThis.console as unknown as Record<string, ConsoleMethod>)[name]!(...args) }
}

/** The page console's own `name` when it has one, else `fallback`; called with the page console as `this`, as a method is. */
function forwardOr<R> (name: string, fallback: (...args: unknown[]) => R): (...args: unknown[]) => unknown {
  return (...args) => {
    const page = globalThis.console as unknown as Record<string, ConsoleMethod | undefined>
    const own = page[name]
    return typeof own === 'function' ? Reflect.apply(own, page, args) : fallback(...args)
  }
}

export const log = forward('log')
export const info = forward('info')
export const warn = forward('warn')
export const error = forward('error')
export const debug = forward('debug')
export const trace = forward('trace')
export const dir = forward('dir')
export const dirxml = forward('dirxml')
export const table = forward('table')
export const assert = forward('assert')
export const count = forward('count')
export const countReset = forward('countReset')
export const group = forward('group')
export const groupCollapsed = forward('groupCollapsed')
export const groupEnd = forward('groupEnd')
export const time = forward('time')
export const timeEnd = forward('timeEnd')
export const timeLog = forward('timeLog')
export const clear = forward('clear')

export const profile = forwardOr('profile', () => undefined)
export const profileEnd = forwardOr('profileEnd', () => undefined)
export const timeStamp = forwardOr('timeStamp', () => undefined)

/** A task as Node's console makes one: `run` calls the function and answers what it answers. */
export const createTask = forwardOr('createTask', (name?: unknown) => {
  if (typeof name !== 'string' || name === '') throw new Error('First argument must be a non-empty string.')
  return { run (...args: Array<() => unknown>) { return args[0]!() } }
})

/** The members of the console a V8 context hands back, in V8's order; each answers through the global console. */
const CONTEXT_MEMBERS: ReadonlyArray<readonly [member: string, method: string]> = [
  ['dir', 'dir'], ['dirXml', 'dirxml'], ['table', 'table'], ['groupEnd', 'groupEnd'], ['clear', 'clear'], ['count', 'count'],
  ['countReset', 'countReset'], ['profile', 'profile'], ['profileEnd', 'profileEnd'], ['debug', 'debug'], ['error', 'error'],
  ['info', 'info'], ['log', 'log'], ['warn', 'warn'], ['trace', 'trace'], ['group', 'group'], ['groupCollapsed', 'groupCollapsed'],
  ['assert', 'assert'], ['time', 'time'], ['timeLog', 'timeLog'], ['timeEnd', 'timeEnd'], ['timeStamp', 'timeStamp']
]

/**
 * What a console context is, as V8 makes one: an object whose prototype is an empty object of its own (not `Object.prototype`
 * itself), holding the 22 members above, each a method with a `length` of 1 and no `prototype`. A page console that has no
 * `context` gets this one, its members calling the global console.
 */
export const context = forwardOr('context', () => {
  const made: Record<string, ConsoleMethod> = Object.create(Object.create(Object.prototype) as object) as Record<string, ConsoleMethod>
  for (const [member, method] of CONTEXT_MEMBERS) {
    // A method (no `prototype`) that declares one parameter (`length` 1) and forwards every argument it was given.
    made[member] = { [member] (_first?: unknown): unknown {
      const own = (globalThis.console as unknown as Record<string, ConsoleMethod | undefined>)[method]
      return typeof own === 'function' ? Reflect.apply(own, globalThis.console, Array.prototype.slice.call(arguments)) : undefined
    } }[member] as ConsoleMethod
  }
  return made
})

// A287: the named-export gaps a bundled CommonJS require()'s namespace needs.
export * from './generated/console.js'

// Node's own `console.Console`: a data property of the console, writable, enumerable and configurable.
try { (globalThis.console as unknown as Record<string, unknown>).Console = Console } catch { /* a console that cannot take it keeps what it has */ }

// A bundle renames bindings, so the forwarders and Console carry Node's names as strings. The default export is the global console itself.
pinNames({
  Console, assert, clear, context, count, countReset, createTask, debug, dir, dirxml, error, group, groupCollapsed, groupEnd, info, log, profile,
  profileEnd, table, time, timeEnd, timeLog, timeStamp, trace, warn
}, {
  'Console#trace': 'trace',
  assert: 'assert',
  clear: 'clear',
  context: 'context',
  count: 'count',
  countReset: 'countReset',
  createTask: 'createTask',
  debug: 'debug',
  dir: 'dir',
  dirxml: 'dirxml',
  error: 'error',
  group: 'group',
  groupCollapsed: 'groupCollapsed',
  groupEnd: 'groupEnd',
  info: 'info',
  log: 'log',
  profile: 'profile',
  profileEnd: 'profileEnd',
  table: 'table',
  time: 'time',
  timeEnd: 'timeEnd',
  timeLog: 'timeLog',
  timeStamp: 'timeStamp',
  trace: 'trace',
  warn: 'warn'
})

export default globalThis.console
