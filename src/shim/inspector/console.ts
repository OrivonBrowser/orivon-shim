// `inspector.console`: the methods of the console that the inspector holds. A call delivers `Runtime.consoleAPICalled`
// to every connected session that enabled `Runtime`, and prints nothing, as V8's does. Messages sent before a
// session enabled `Runtime` are not replayed to it.

import { broadcast } from './backend.js'
import { remoteObject, type RemoteObject } from './remote-object.js'

const FUNCTION_NAMES = [
  'debug', 'error', 'info', 'log', 'warn', 'dir', 'dirxml', 'table', 'trace', 'group', 'groupCollapsed', 'groupEnd', 'clear',
  'count', 'countReset', 'assert', 'profile', 'profileEnd', 'time', 'timeLog', 'timeEnd', 'timeStamp', 'context'
] as const

/** The `type` a notification carries for each method, where it is not the method's own name. */
const TYPE_OF: Readonly<Record<string, string>> = { warn: 'warning', group: 'startGroup', groupCollapsed: 'startGroupCollapsed', groupEnd: 'endGroup' }

function emit (method: string, args: readonly unknown[]): void {
  broadcast('runtime', 'Runtime.consoleAPICalled', {
    type: TYPE_OF[method] ?? method,
    args: args.map((arg): RemoteObject => remoteObject(arg)),
    executionContextId: 1,
    timestamp: Date.now(),
    stackTrace: { callFrames: [] }
  })
}

/** The console the inspector holds: every method a Node console has that the inspector hears. */
export type InspectorConsole = Record<(typeof FUNCTION_NAMES)[number], (...args: unknown[]) => unknown>

function create (): InspectorConsole {
  const counts = new Map<string, number>()
  const timers = new Map<string, number>()
  const label = (value: unknown): string => value === undefined ? 'default' : String(value)
  const methods = {} as InspectorConsole
  for (const name of FUNCTION_NAMES) {
    methods[name] = function (...args: unknown[]): unknown {
      if (name === 'groupEnd' || name === 'clear') emit(name, [`console.${name}`])
      else if (name === 'count') {
        const key = label(args[0])
        counts.set(key, (counts.get(key) ?? 0) + 1)
        emit(name, [`${key}: ${String(counts.get(key))}`])
      } else if (name === 'countReset') counts.set(label(args[0]), 0)
      else if (name === 'assert') {
        if (args[0] === undefined || args[0] === null || args[0] === false || args[0] === 0 || args[0] === '') emit(name, args.length > 1 ? args.slice(1) : ['console.assert'])
      } else if (name === 'time') timers.set(label(args[0]), performance.now())
      else if (name === 'timeLog' || name === 'timeEnd') {
        const key = label(args[0])
        const started = timers.get(key)
        if (started !== undefined) {
          emit(name, [`${key}: ${String(performance.now() - started)} ms`, ...args.slice(1)])
          if (name === 'timeEnd') timers.delete(key)
        }
      } else if (name === 'context') return create()
      else if (name !== 'profile' && name !== 'profileEnd' && name !== 'timeStamp') emit(name, args)
      return undefined
    }
    // orivon:locked-global -- `methods[name]` is a function of the inspector's own console object, never a page global; only its `name` is set, and a function's `name` keeps its own attributes
    Object.defineProperty(methods[name], 'name', { value: name })
  }
  return methods
}

export const inspectorConsole = create()
