// User-defined aggregate and window functions: `DatabaseSync#aggregate`. SQLite
// keeps the memory of one group between calls; its address names the group, and
// the group's state is a JavaScript object held in a map beside it, the way
// functions.ts holds nothing and lets SQLite call a callback per row.

import { invalidArgType, sqliteError } from './errors.js'
import { readArgument, writeResult } from './functions.js'
import type { DatabaseState } from './statement.js'

export interface AggregateFunction {
  readonly name: string
  /** The accumulator a group begins with, or a function that makes it. */
  readonly start: unknown
  readonly step: (...args: unknown[]) => unknown
  readonly result: ((accumulator: unknown) => unknown) | undefined
  /** Present: the function is also a window function. */
  readonly inverse: ((...args: unknown[]) => unknown) | undefined
  /** The count of arguments after the accumulator, or -1 for any number. */
  readonly argc: number
  readonly directOnly: boolean
  readonly useBigIntArguments: boolean
}

const SQLITE_NOMEM = 7
/** `sqlite3_aggregate_context` hands out zeroed memory of the size asked; the group needs only an address of its own. */
const GROUP_BYTES = 8
const POINTER_BYTES = 4

function optionalBoolean (options: Record<string, unknown>, name: string): boolean {
  const value = options[name]
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw invalidArgType(`The "options.${name}" argument must be a boolean.`)
  return value
}

/**
 * Reads the arguments of `aggregate(name, options)` as Node's does, in its order: `start`, `step`, `result`,
 * `useBigIntArguments`, `varargs`, `directOnly`, `inverse`. `deterministic` is not read, a `result` that is not a
 * function is ignored, and only a missing `start` is refused. A missing `options` fails with the engine's own message
 * for reading `start` of nothing.
 */
export function readAggregate (name: unknown, options: unknown): AggregateFunction {
  const settings = options as Record<string, unknown>
  const start = settings.start
  if (start === undefined) throw invalidArgType('The "options.start" argument must be a function or a primitive value.')
  const step = settings.step
  if (typeof step !== 'function') throw invalidArgType('The "options.step" argument must be a function.')
  const result = settings.result
  const useBigIntArguments = optionalBoolean(settings, 'useBigIntArguments')
  const varargs = optionalBoolean(settings, 'varargs')
  const directOnly = optionalBoolean(settings, 'directOnly')
  const inverse = settings.inverse
  if (inverse !== undefined && typeof inverse !== 'function') throw invalidArgType('The "options.inverse" argument must be a function.')
  return {
    // Node reads the name as text, whatever it is: a number is its digits and a symbol is nothing.
    name: typeof name === 'symbol' ? '' : String(name),
    start,
    step: step as AggregateFunction['step'],
    result: typeof result === 'function' ? result as AggregateFunction['result'] : undefined,
    inverse: inverse as AggregateFunction['inverse'],
    // The arguments after the accumulator, by the longer of the two functions that take them.
    argc: varargs ? -1 : Math.max(0, Math.max(step.length, typeof inverse === 'function' ? inverse.length : 0) - 1),
    directOnly,
    useBigIntArguments
  }
}

interface Group {
  accumulator: unknown
  /** True once SQLite asked this group for a value: the group is a window, and the `xFinal` that follows only frees it. */
  windowed: boolean
}

/** Registers `definition` on the connection, replacing a function of the same name and argument count. A callback's exception fails the statement and is the exception the call that ran it throws, as for a scalar function. */
export function defineAggregate (database: DatabaseState, definition: AggregateFunction): void {
  const { sqlite3 } = database
  const { capi, wasm } = sqlite3
  const { exports } = wasm
  const groups = new Map<number, Group>()
  const integers = definition.useBigIntArguments ? 'bigint' : 'checked'

  const run = <T>(call: () => T): T => {
    database.running++
    try {
      return call()
    } finally {
      database.running--
    }
  }
  const fail = (context: number, error: unknown): void => {
    // The first failure of a statement is the one reported: the calls SQLite makes to tidy up after it must not replace it.
    database.thrown ??= { error }
    exports.sqlite3_result_error_code(context, capi.SQLITE_ERROR)
  }
  /** The group `context` belongs to, begun on first touch whichever call that is: at the end of an empty aggregate, the accumulator is `start` still. */
  const enter = (context: number): { key: number, group: Group } | undefined => {
    const key = exports.sqlite3_aggregate_context(context, GROUP_BYTES)
    if (key === 0) {
      exports.sqlite3_result_error_code(context, SQLITE_NOMEM)
      return undefined
    }
    let group = groups.get(key)
    if (group === undefined) {
      const { start } = definition
      group = { accumulator: typeof start === 'function' ? run(() => Reflect.apply(start as () => unknown, null, [])) : start, windowed: false }
      groups.set(key, group)
    }
    return { key, group }
  }
  const emit = (context: number, group: Group): void => {
    const { result } = definition
    writeResult(sqlite3, context, result === undefined ? group.accumulator : run(() => Reflect.apply(result, null, [group.accumulator])), 'node')
  }
  const update = (change: AggregateFunction['step']) => (context: number, argc: number, argv: number): void => {
    try {
      const entered = enter(context)
      if (entered === undefined) return
      const args: unknown[] = []
      for (let i = 0; i < argc; i++) args.push(readArgument(sqlite3, wasm.peekPtr(argv + i * POINTER_BYTES), integers))
      entered.group.accumulator = run(() => Reflect.apply(change, undefined, [entered.group.accumulator, ...args]))
    } catch (error) {
      fail(context, error)
    }
  }

  const stepPointer = wasm.installFunction('v(pip)', update(definition.step))
  const finalPointer = wasm.installFunction('v(p)', (context: number) => {
    try {
      const entered = enter(context)
      if (entered === undefined) return
      groups.delete(entered.key)
      if (!entered.group.windowed) emit(context, entered.group)
    } catch (error) {
      fail(context, error)
    }
  })
  const { inverse } = definition
  const valuePointer = inverse === undefined
    ? 0
    : wasm.installFunction('v(p)', (context: number) => {
      try {
        const entered = enter(context)
        if (entered === undefined) return
        entered.group.windowed = true
        emit(context, entered.group)
      } catch (error) {
        fail(context, error)
      }
    })
  const inversePointer = inverse === undefined ? 0 : wasm.installFunction('v(pip)', update(inverse))
  // SQLite calls this when the function is replaced, when the connection closes, and when registering fails.
  const destroyPointer = wasm.installFunction('v(p)', () => {
    for (const pointer of [stepPointer, finalPointer, valuePointer, inversePointer, destroyPointer]) if (pointer !== 0) wasm.uninstallFunction(pointer)
    groups.clear()
  })

  const flags = capi.SQLITE_UTF8 | (definition.directOnly ? capi.SQLITE_DIRECTONLY : 0)
  const scope = wasm.scopedAllocPush()
  try {
    const [name] = wasm.scopedAllocCString(definition.name, true)
    if (exports.sqlite3_create_window_function(database.pointer, name, definition.argc, flags, 0, stepPointer, finalPointer, valuePointer, inversePointer, destroyPointer) !== 0) {
      throw sqliteError(sqlite3, database.pointer)
    }
  } finally {
    wasm.scopedAllocPop(scope)
  }
}
