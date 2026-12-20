// Sessions and changesets: `Session`, `DatabaseSync#createSession` and
// `DatabaseSync#applyChangeset`, over the engine's session extension. The package's own API does not wrap
// it, so this file calls the WebAssembly exports (engine-types.ts) with the allocation helpers the rest of
// the module uses.

import { invalidArgType, invalidState, sqliteError } from './errors.js'
import { illegalConstructor, nativeConstructor } from './shape.js'
import { checkCStack } from './stack.js'
import type { DatabaseState } from './statement.js'

const SQLITE_ABORT = 4
const CHANGESET_ABORT = 2
/** What SQLite answers a conflict handler with when the value is not one of its three resolutions: `sqlite3changeset_apply` reports misuse. */
const INVALID_RESOLUTION = -1
const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1

/** One session on a connection, held apart from the `Session` object so a session nobody references can be deleted after it is collected. */
interface SessionState {
  readonly database: DatabaseState
  /** The engine's `sqlite3_session`, or 0 once closed. */
  pointer: number
}

const states = new WeakMap<object, SessionState>()
/** The sessions each connection has open: closing the connection deletes them first, as SQLite requires. */
const sessionsOf = new WeakMap<DatabaseState, Set<SessionState>>()
const collected = new FinalizationRegistry<SessionState>((state) => { deleteSession(state) })
const CONSTRUCT = Symbol('orivon.sqlite.session')

type Callback = (value: unknown) => unknown

const isObject = (value: unknown): value is Record<string, unknown> => (typeof value === 'object' && value !== null) || typeof value === 'function'

const typedArrayTag = Reflect.getOwnPropertyDescriptor(Reflect.getPrototypeOf(Uint8Array.prototype) as object, Symbol.toStringTag)?.get as (this: unknown) => string | undefined
/** Whether `value` is a `Uint8Array` (a `Buffer` is one), of any realm. */
const isUint8Array = (value: unknown): value is Uint8Array => typedArrayTag.call(value) === 'Uint8Array'

function deleteSession (state: SessionState): void {
  if (state.pointer === 0) return
  state.database.sqlite3.wasm.exports.sqlite3session_delete(state.pointer)
  state.pointer = 0
  sessionsOf.get(state.database)?.delete(state)
}

/** Deletes every session of `database`; the connection's close calls this before it closes the engine's handle. */
export function deleteSessionsOf (database: DatabaseState): void {
  const sessions = sessionsOf.get(database)
  if (sessions === undefined) return
  for (const state of [...sessions]) deleteSession(state)
}

function openDatabase (database: DatabaseState): DatabaseState {
  if (database.pointer === 0) throw invalidState('database is not open')
  return database
}

function stateOf (session: unknown): SessionState {
  const state = states.get(session as object)
  if (state === undefined) throw new TypeError('Illegal invocation')
  return state
}

function openSession (session: unknown): SessionState {
  const state = stateOf(session)
  openDatabase(state.database)
  if (state.pointer === 0) throw invalidState('session is not open')
  return state
}

/** The changes a session recorded, as SQLite's changeset or patchset format, copied out of the engine's memory. */
function recorded (session: unknown, patchset: boolean): Uint8Array {
  const state = openSession(session)
  const { sqlite3, pointer: db } = state.database
  const { wasm } = sqlite3
  const size = wasm.allocPtr()
  const bytes = wasm.allocPtr()
  try {
    const record = patchset ? wasm.exports.sqlite3session_patchset : wasm.exports.sqlite3session_changeset
    if (record(state.pointer, size, bytes) !== 0) throw sqliteError(sqlite3, db)
    const length = wasm.peek32(size)
    const at = wasm.peekPtr(bytes)
    try {
      return wasm.heap8u().slice(at, at + length)
    } finally {
      wasm.exports.sqlite3_free(at)
    }
  } finally {
    wasm.dealloc(size)
    wasm.dealloc(bytes)
  }
}

/** A recording of the changes made to a connection's tables, made by `DatabaseSync#createSession()`. */
class SessionClass {
  constructor (...args: [token?: symbol]) {
    if (args[0] !== CONSTRUCT) throw illegalConstructor()
  }

  changeset (): Uint8Array {
    return recorded(this, false)
  }

  patchset (): Uint8Array {
    return recorded(this, true)
  }

  close (): void {
    deleteSession(openSession(this))
  }

  /** Closes the session when it is open, and does nothing when it is not: a disposal never throws, as `using` needs. */
  [Symbol.dispose] (): void {
    deleteSession(stateOf(this))
  }
}

export type Session = SessionClass

export interface SessionConstructor {
  new (): Session
  readonly prototype: Session
}

/** `Session` as Node's constructor is: a session is made by `createSession` alone, so a call or a construction of this is `ERR_ILLEGAL_CONSTRUCTOR`. */
export const Session = nativeConstructor<SessionConstructor>('Session', SessionClass.prototype, () => { throw illegalConstructor() })

/** The text of an `options` field of the object itself that must be a string: Node checks one that is there even when it is `undefined`, and ignores an inherited one. */
function ownString (options: Record<string, unknown>, name: string): string | undefined {
  if (!Object.hasOwn(options, name)) return undefined
  const value = options[name]
  if (typeof value !== 'string') throw invalidArgType(`The "options.${name}" argument must be a string.`)
  return value
}

/**
 * `database.createSession(options)`: records the changes made to `options.table` (every table when left out or empty)
 * of the attached database `options.db` (`'main'`). `args` is the call's arguments, since Node checks `options`
 * whenever one is given, `undefined` included.
 */
export function createSessionOn (database: DatabaseState, args: readonly unknown[]): Session {
  let table = ''
  let schema = 'main'
  if (args.length > 0) {
    const options = args[0]
    if (!isObject(options)) throw invalidArgType('The "options" argument must be an object.')
    table = ownString(options, 'table') ?? table
    schema = ownString(options, 'db') ?? schema
  }
  const { sqlite3, pointer: db } = openDatabase(database)
  const { wasm } = sqlite3
  checkCStack(sqlite3)
  const out = wasm.allocPtr()
  const scope = wasm.scopedAllocPush()
  let pointer: number
  try {
    const [schemaName] = wasm.scopedAllocCString(schema, true)
    if (wasm.exports.sqlite3session_create(db, schemaName, out) !== 0) throw sqliteError(sqlite3, db)
    pointer = wasm.peekPtr(out)
  } finally {
    wasm.scopedAllocPop(scope)
    wasm.dealloc(out)
  }
  const state: SessionState = { database, pointer }
  const sessions = sessionsOf.get(database) ?? new Set<SessionState>()
  sessionsOf.set(database, sessions)
  sessions.add(state)
  const attachScope = wasm.scopedAllocPush()
  try {
    const target = table === '' ? 0 : wasm.scopedAllocCString(table, true)[0]
    if (wasm.exports.sqlite3session_attach(pointer, target) !== 0) {
      const error = sqliteError(sqlite3, db)
      deleteSession(state)
      throw error
    }
  } finally {
    wasm.scopedAllocPop(attachScope)
  }
  const session = new SessionClass(CONSTRUCT)
  states.set(session, state)
  collected.register(session, state)
  return session
}

/** The function of an `options` field that must be one when it is not `undefined` (inherited fields count). */
function optionalFunction (options: Record<string, unknown>, name: string): Callback | undefined {
  const value = options[name]
  if (value === undefined) return undefined
  if (typeof value !== 'function') throw invalidArgType(`The "options.${name}" argument must be a function.`)
  return value as Callback
}

/** The filter, which Node reads only when the object has one of its own, and then requires it to be a function even when it is `undefined`. */
function ownFunction (options: Record<string, unknown>, name: string): Callback | undefined {
  if (!Object.hasOwn(options, name)) return undefined
  const value = options[name]
  if (typeof value !== 'function') throw invalidArgType(`The "options.${name}" argument must be a function.`)
  return value as Callback
}

/** What a failed apply throws: the result code and SQLite's text for it, with no `errstr`, as Node's. */
function applyFailure (database: DatabaseState, code: number): Error {
  return Object.assign(new Error(database.sqlite3.capi.sqlite3_errstr(code)), { code: 'ERR_SQLITE_ERROR' as const, errcode: code })
}

/**
 * `database.applyChangeset(changeset, options)`: applies the changes of `changeset`, a `Uint8Array` a session made
 * (or the same bytes from elsewhere). `options.filter(table)` answers whether to apply a table's changes, and
 * `options.onConflict(kind)` one of the `SQLITE_CHANGESET_*` resolutions; with no handler a conflict aborts. Answers
 * `true` when the changeset applied (or the handler omitted what conflicted) and `false` when it was aborted, with
 * nothing applied. A callback that throws ends the apply, and the call throws that exception.
 */
export function applyChangesetTo (database: DatabaseState, args: readonly unknown[]): boolean {
  const { sqlite3, pointer: db } = openDatabase(database)
  const [changeset, options] = args
  if (!isUint8Array(changeset)) throw invalidArgType('The "changeset" argument must be a Uint8Array.')
  const settings = options === undefined ? {} : options
  if (!isObject(settings)) throw invalidArgType('The "options" argument must be an object.')
  const onConflict = optionalFunction(settings, 'onConflict')
  const filter = ownFunction(settings, 'filter')
  const { wasm } = sqlite3
  checkCStack(sqlite3)
  // Once a callback throws, none runs again: the apply ends skipping every table and aborting every conflict, then the call throws.
  const raised: Array<{ readonly error: unknown }> = []
  const filterPointer = filter === undefined
    ? 0
    : wasm.installFunction('i(pp)', (_context: number, table: number): number => {
      if (raised.length > 0) return 0
      try {
        return Reflect.apply(filter, null, [wasm.cstrToJs(table)]) ? 1 : 0
      } catch (error) {
        raised.push({ error })
        return 0
      }
    })
  const conflictPointer = wasm.installFunction('i(pip)', (_context: number, kind: number): number => {
    if (onConflict === undefined || raised.length > 0) return CHANGESET_ABORT
    try {
      const resolution: unknown = Reflect.apply(onConflict, null, [kind])
      return typeof resolution === 'number' && Number.isInteger(resolution) && resolution >= INT32_MIN && resolution <= INT32_MAX ? resolution : INVALID_RESOLUTION
    } catch (error) {
      raised.push({ error })
      return CHANGESET_ABORT
    }
  })
  // The engine reads the bytes during the call only; a zero-length allocation is not possible, and an empty changeset applies nothing.
  const copy = wasm.alloc(Math.max(changeset.length, 1))
  let code: number
  database.running++
  try {
    wasm.heap8u().set(changeset, copy)
    code = wasm.exports.sqlite3changeset_apply_v2(db, changeset.length, copy, filterPointer, conflictPointer, 0, 0, 0, 0)
  } finally {
    database.running--
    wasm.dealloc(copy)
    if (filterPointer !== 0) wasm.uninstallFunction(filterPointer)
    wasm.uninstallFunction(conflictPointer)
  }
  if (raised[0] !== undefined) throw raised[0].error
  if (code === 0) return true
  if (code === SQLITE_ABORT) return false
  throw applyFailure(database, code)
}
