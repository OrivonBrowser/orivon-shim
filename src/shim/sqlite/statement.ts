// `StatementSync`: one prepared statement, bound and stepped synchronously.
// Values cross as Node's do: INTEGER is a number (a bigint when asked, and an
// out-of-range error when not), REAL a number, TEXT a string, BLOB a
// Uint8Array, NULL null. A JavaScript number always binds as REAL, as Node's.

import { codedError } from '../node-errors.js'
import type { Sqlite3 } from './engine.js'
import { invalidArgType, invalidArgValue, invalidState, outOfRange, sqliteError } from './errors.js'
import { exposeMethods, illegalConstructor, illegalInvocation, nativeConstructor } from './shape.js'
import { checkCStack } from './stack.js'
import { takeCrowdedLogs, takeRefusal } from './vfs.js'

export type SQLInputValue = null | number | bigint | string | ArrayBufferView
/** An anonymous parameter, or an object naming parameters. */
export type SQLParameter = SQLInputValue | Record<string, SQLInputValue>
export type SQLOutputValue = null | number | bigint | string | Uint8Array

/** A connection's shared state: what a statement needs from its database, and what closing the database must reach. */
export interface DatabaseState {
  readonly sqlite3: Sqlite3
  pointer: number
  readonly statements: Set<StatementState>
  readBigInts: boolean
  returnArrays: boolean
  allowBareNamedParameters: boolean
  allowUnknownNamedParameters: boolean
  /** The exception a user-defined function threw during the call now failing, until that call reports it. */
  thrown?: { readonly error: unknown } | undefined
  /** How many user-defined functions are running now, on this connection: it cannot be closed under them. */
  running: number
  /** The address of the installed authorizer callback, until it is replaced or the connection closes. */
  authorizer?: number | undefined
}

const SQLITE_IOERR = 10
const SQLITE_CANTOPEN = 14

/** What a failed call throws: the exception a user-defined function threw, when one did, or what the shim refused by name, and otherwise the engine's error. */
export function failureOf (database: DatabaseState): unknown {
  const { thrown } = database
  database.thrown = undefined
  const refusal = takeRefusal()
  if (thrown !== undefined) return thrown.error
  const error = sqliteError(database.sqlite3, database.pointer) as { errcode?: number }
  return refusal !== undefined && [SQLITE_IOERR, SQLITE_CANTOPEN].includes((error.errcode ?? 0) & 0xff) ? refusal : error
}

/** Held apart from the `StatementSync` object so a statement nobody references can be finalized after it is collected. */
export interface StatementState {
  readonly database: DatabaseState
  pointer: number
  readBigInts: boolean
  returnArrays: boolean
  allowBareNamedParameters: boolean
  allowUnknownNamedParameters: boolean
  bareNames?: Map<string, number>
  /** True while SQLite steps the statement: a function it calls must not run the same statement again. */
  stepping?: boolean
}

const CONSTRUCT = Symbol('orivon.sqlite.statement')
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)
const INT64_MAX = 2n ** 63n - 1n
const INT64_MIN = -(2n ** 63n)
const SQLITE_ROW = 100
const SQLITE_DONE = 101
const encoder = new TextEncoder()
// A byte order mark that begins a text is part of it, as in Node.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })

/** Finalizes a statement whose `StatementSync` was collected, or that its database closed. */
export function finalizeStatement (state: StatementState): void {
  if (state.pointer === 0) return
  state.database.sqlite3.wasm.exports.sqlite3_finalize(state.pointer)
  state.pointer = 0
  state.database.statements.delete(state)
}

const collected = new FinalizationRegistry<StatementState>(finalizeStatement)
const states = new WeakMap<object, StatementState>()
/** What a `StatementSync` keeps reachable: its `DatabaseSync`, which closes the connection once nothing references it. */
const databases = new WeakMap<object, object>()

function stateOf (statement: StatementSync): StatementState {
  const state = states.get(statement)
  if (state === undefined) throw illegalInvocation()
  return state
}

function live (state: StatementState): StatementState {
  if (state.pointer === 0 || state.database.pointer === 0) throw invalidState('statement has been finalized')
  return state
}

/** What an adapter over `StatementSync` needs and Node's API does not say: SQLite's read-only verdict, and the declared name of each parameter (`null` for a bare `?`; `?NNN` and `@name` as written). */
export function statementTraits (statement: StatementSync): { readonly readOnly: boolean, readonly parameterNames: readonly (string | null)[] } {
  const state = live(stateOf(statement))
  const { capi } = state.database.sqlite3
  const parameterNames: (string | null)[] = []
  for (let i = 1, count = capi.sqlite3_bind_parameter_count(state.pointer); i <= count; i++) parameterNames.push(capi.sqlite3_bind_parameter_name(state.pointer, i))
  return { readOnly: capi.sqlite3_stmt_readonly(state.pointer) !== 0, parameterNames }
}

/** A setter's argument, once the statement is known to be live: Node checks the statement first and names the argument as its own source does. */
function flag (statement: StatementSync, value: unknown, name: string): boolean {
  live(stateOf(statement))
  if (typeof value !== 'boolean') throw invalidArgType(`The "${name}" argument must be a boolean.`)
  return value
}

/**
 * Prepares `sql`, tracked on `database` (the state of `owner`, which the statement keeps alive). An empty statement is
 * refused, as Node's is. For a tag store the two failures read as Node's tag store reports them: a statement SQLite
 * rejects, or a callback of the connection's refuses with an exception, is "Failed to prepare statement" with no
 * detail, and an empty one is the engine's empty error.
 */
export function prepareStatement (owner: object, database: DatabaseState, sql: string, forTagStore = false): StatementSync {
  const { sqlite3 } = database
  const { capi, wasm } = sqlite3
  checkCStack(sqlite3)
  const out = wasm.allocPtr()
  let pointer: number
  database.thrown = undefined
  try {
    const rc = capi.sqlite3_prepare_v2(database.pointer, sql, -1, out, 0)
    if (rc !== 0) {
      const error = failureOf(database)
      throw forTagStore ? codedError(Error, 'ERR_SQLITE_ERROR', 'Failed to prepare statement') : error
    }
    pointer = wasm.peekPtr(out)
    if (pointer === 0) throw forTagStore ? sqliteError(sqlite3, database.pointer) : invalidArgValue('The SQL query contains no statements.')
  } finally {
    wasm.dealloc(out)
  }
  const state: StatementState = {
    database,
    pointer,
    readBigInts: database.readBigInts,
    returnArrays: database.returnArrays,
    allowBareNamedParameters: database.allowBareNamedParameters,
    allowUnknownNamedParameters: database.allowUnknownNamedParameters
  }
  database.statements.add(state)
  const statement = new StatementSyncClass(CONSTRUCT)
  states.set(statement, state)
  databases.set(statement, owner)
  collected.register(statement, state)
  return statement
}

function bindValue (state: StatementState, index: number, value: unknown): void {
  const { sqlite3, pointer: db } = state.database
  const { wasm } = sqlite3
  const { exports } = wasm
  const stmt = state.pointer
  let rc: number
  if (value === null) rc = exports.sqlite3_bind_null(stmt, index)
  else if (typeof value === 'boolean') rc = exports.sqlite3_bind_int64(stmt, index, value ? 1n : 0n)
  else if (typeof value === 'number') rc = exports.sqlite3_bind_double(stmt, index, value)
  else if (typeof value === 'bigint') {
    if (value > INT64_MAX || value < INT64_MIN) throw invalidArgValue('BigInt value is too large to bind.')
    rc = exports.sqlite3_bind_int64(stmt, index, value)
  } else if (typeof value === 'string' || ArrayBuffer.isView(value)) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    if (typeof value !== 'string' && bytes.length === 0) rc = exports.sqlite3_bind_zeroblob(stmt, index, 0)
    else {
      const copy = wasm.alloc(Math.max(bytes.length, 1))
      wasm.heap8u().set(bytes, copy)
      const bind = typeof value === 'string' ? exports.sqlite3_bind_text : exports.sqlite3_bind_blob
      rc = bind(stmt, index, copy, bytes.length, sqlite3.capi.SQLITE_WASM_DEALLOC)
    }
  } else throw invalidArgType(`Provided value cannot be bound to SQLite parameter ${String(index)}.`)
  if (rc !== 0) throw sqliteError(sqlite3, db)
}

function bareIndex (state: StatementState, name: string): number {
  if (state.bareNames === undefined) {
    const { capi } = state.database.sqlite3
    state.bareNames = new Map()
    for (let i = 1, count = capi.sqlite3_bind_parameter_count(state.pointer); i <= count; i++) {
      const full = capi.sqlite3_bind_parameter_name(state.pointer, i)
      if (full !== null && !state.bareNames.has(full.slice(1))) state.bareNames.set(full.slice(1), i)
    }
  }
  return state.bareNames.get(name) ?? 0
}

function isNamedArgument (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !ArrayBuffer.isView(value)
}

/** Clears the last run's bindings, then binds `args`: a first object binds named parameters (unless `named` is off, as for a tag store's values), anything else the next `?` in order. */
function bindAll (state: StatementState, args: readonly unknown[], named: boolean): void {
  if (state.stepping === true) throw invalidState('statement is busy: it is running a user-defined function that is using it')
  const { capi, wasm } = state.database.sqlite3
  wasm.exports.sqlite3_reset(state.pointer)
  wasm.exports.sqlite3_clear_bindings(state.pointer)
  let anonymous = 1
  // Only the first argument may name parameters; an object anywhere else is a value that cannot be bound.
  for (const [position, arg] of args.entries()) {
    if (named && position === 0 && isNamedArgument(arg)) {
      for (const key of Object.keys(arg)) {
        let index = capi.sqlite3_bind_parameter_index(state.pointer, key)
        if (index === 0 && state.allowBareNamedParameters) index = bareIndex(state, key)
        if (index === 0) {
          if (state.allowUnknownNamedParameters) continue
          throw invalidState(`Unknown named parameter '${key}'`)
        }
        bindValue(state, index, arg[key])
      }
    } else {
      while (capi.sqlite3_bind_parameter_name(state.pointer, anonymous) !== null) anonymous++
      bindValue(state, anonymous++, arg)
    }
  }
}

function readColumn (state: StatementState, column: number): SQLOutputValue {
  const { wasm } = state.database.sqlite3
  const { exports } = wasm
  const stmt = state.pointer
  switch (exports.sqlite3_column_type(stmt, column)) {
    case 1: {
      const value = exports.sqlite3_column_int64(stmt, column)
      if (state.readBigInts) return value
      if (value > MAX_SAFE || value < -MAX_SAFE) throw outOfRange(`Value is too large to be represented as a JavaScript number: ${String(value)}`)
      return Number(value)
    }
    case 2: return exports.sqlite3_column_double(stmt, column)
    case 3: {
      const pointer = exports.sqlite3_column_text(stmt, column)
      return decoder.decode(wasm.heap8u().subarray(pointer, pointer + exports.sqlite3_column_bytes(stmt, column)))
    }
    case 4: {
      const pointer = exports.sqlite3_column_blob(stmt, column)
      return wasm.heap8u().slice(pointer, pointer + exports.sqlite3_column_bytes(stmt, column))
    }
    default: return null
  }
}

function readRow (state: StatementState, names: readonly string[]): Record<string, SQLOutputValue> | SQLOutputValue[] {
  if (state.returnArrays) return names.map((_, column) => readColumn(state, column))
  const row: Record<string, SQLOutputValue> = Object.create(null)
  names.forEach((name, column) => { row[name] = readColumn(state, column) })
  return row
}

function columnNames (state: StatementState): string[] {
  const { capi } = state.database.sqlite3
  const names: string[] = []
  for (let i = 0, count = capi.sqlite3_column_count(state.pointer); i < count; i++) names.push(capi.sqlite3_column_name(state.pointer, i))
  return names
}

/** Steps once; anything but a row or completion is the statement's error, thrown after the statement is reset. */
function step (state: StatementState): number {
  const { sqlite3 } = state.database
  checkCStack(sqlite3)
  state.database.thrown = undefined
  state.stepping = true
  let rc: number
  try {
    rc = sqlite3.wasm.exports.sqlite3_step(state.pointer)
  } finally {
    state.stepping = false
  }
  if (rc === SQLITE_ROW || rc === SQLITE_DONE) return rc
  const error = failureOf(state.database)
  sqlite3.wasm.exports.sqlite3_reset(state.pointer)
  throw error
}

/**
 * Between two statements: copies a log that other realms read into its database (vfs.ts). A program's authorizer would be
 * asked about the `PRAGMA`: the log is then left to `wal_autocheckpoint`.
 */
export function tidyLogs (state: DatabaseState): void {
  if (state.pointer === 0 || state.running > 0 || state.authorizer !== undefined || !takeCrowdedLogs()) return
  const { capi } = state.sqlite3
  if (capi.sqlite3_get_autocommit(state.pointer) !== 0) capi.sqlite3_exec(state.pointer, 'pragma wal_checkpoint', 0, 0, 0)
}

class StatementSyncClass {
  /** The SQL as it was given to `prepare`. */
  declare readonly sourceSQL: string
  /** The SQL with the bound values written in. */
  declare readonly expandedSQL: string

  constructor (token?: symbol) {
    if (token !== CONSTRUCT) throw illegalConstructor()
    // Own accessors, as the native class has them, so a statement lists and serializes with its two texts.
    Object.defineProperty(this, 'sourceSQL', { get: () => {
      const state = live(stateOf(this))
      return state.database.sqlite3.capi.sqlite3_sql(state.pointer)
    }, enumerable: true })
    Object.defineProperty(this, 'expandedSQL', { get: () => {
      const state = live(stateOf(this))
      return state.database.sqlite3.capi.sqlite3_expanded_sql(state.pointer)
    }, enumerable: true })
  }

  run (...args: SQLParameter[]): { changes: number | bigint, lastInsertRowid: number | bigint } {
    return runStatement(this, args, true)
  }

  get (...args: SQLParameter[]): Record<string, SQLOutputValue> | SQLOutputValue[] | undefined {
    return getRow(this, args, true)
  }

  all (...args: SQLParameter[]): Array<Record<string, SQLOutputValue> | SQLOutputValue[]> {
    return allRows(this, args, true)
  }

  iterate (...args: SQLParameter[]): IterableIterator<Record<string, SQLOutputValue> | SQLOutputValue[]> {
    return iterateRows(this, args, true)
  }

  setReadBigInts (enabled: boolean): void { stateOf(this).readBigInts = flag(this, enabled, 'readBigInts') }
  setReturnArrays (enabled: boolean): void { stateOf(this).returnArrays = flag(this, enabled, 'returnArrays') }
  setAllowBareNamedParameters (enabled: boolean): void { stateOf(this).allowBareNamedParameters = flag(this, enabled, 'allowBareNamedParameters') }
  // The argument is named `enabled` by the native class, unlike its siblings.
  setAllowUnknownNamedParameters (enabled: boolean): void { stateOf(this).allowUnknownNamedParameters = flag(this, enabled, 'enabled') }

  columns (): Array<Record<string, string | null>> {
    const state = live(stateOf(this))
    const { capi } = state.database.sqlite3
    const stmt = state.pointer
    return Array.from({ length: capi.sqlite3_column_count(stmt) }, (_, i) => {
      const column: Record<string, string | null> = Object.create(null)
      column.column = capi.sqlite3_column_origin_name(stmt, i)
      column.database = capi.sqlite3_column_database_name(stmt, i)
      column.name = capi.sqlite3_column_name(stmt, i)
      column.table = capi.sqlite3_column_table_name(stmt, i)
      column.type = capi.sqlite3_column_decltype(stmt, i)
      return column
    })
  }
}

exposeMethods(StatementSyncClass.prototype, ['run', 'get', 'all', 'iterate', 'setReadBigInts', 'setReturnArrays', 'setAllowBareNamedParameters', 'setAllowUnknownNamedParameters', 'columns'])

export type StatementSync = StatementSyncClass

export interface StatementSyncConstructor {
  new (): StatementSync
  readonly prototype: StatementSync
}

/** `StatementSync` as Node's constructor is: a statement is made by `prepare` alone, so a call or a construction of this is `ERR_ILLEGAL_CONSTRUCTOR`. */
export const StatementSync = nativeConstructor<StatementSyncConstructor>('StatementSync', StatementSyncClass.prototype, () => { throw illegalConstructor() })

/**
 * What a statement's four ways of running do, with `named` saying whether a first object names parameters: a tag
 * store's values are always positional, so an object among them is a value that cannot be bound.
 */
export function runStatement (statement: StatementSync, args: readonly unknown[], named: boolean): { changes: number | bigint, lastInsertRowid: number | bigint } {
  const state = live(stateOf(statement))
  bindAll(state, args, named)
  step(state)
  const { capi, wasm } = state.database.sqlite3
  // After a row, as of RETURNING, the reset commits, and its code alone says that the commit failed.
  if (wasm.exports.sqlite3_reset(state.pointer) !== 0) {
    const error = failureOf(state.database)
    tidyLogs(state.database)
    throw error
  }
  const changes = capi.sqlite3_changes64(state.database.pointer)
  const lastInsertRowid = capi.sqlite3_last_insert_rowid(state.database.pointer)
  tidyLogs(state.database)
  return state.readBigInts
    ? { changes: BigInt(changes), lastInsertRowid: BigInt(lastInsertRowid) }
    : { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) }
}

export function getRow (statement: StatementSync, args: readonly unknown[], named: boolean): Record<string, SQLOutputValue> | SQLOutputValue[] | undefined {
  const state = live(stateOf(statement))
  bindAll(state, args, named)
  try {
    return step(state) === SQLITE_ROW ? readRow(state, columnNames(state)) : undefined
  } finally {
    state.database.sqlite3.wasm.exports.sqlite3_reset(state.pointer)
    tidyLogs(state.database)
  }
}

export function allRows (statement: StatementSync, args: readonly unknown[], named: boolean): Array<Record<string, SQLOutputValue> | SQLOutputValue[]> {
  const state = live(stateOf(statement))
  bindAll(state, args, named)
  const rows: Array<Record<string, SQLOutputValue> | SQLOutputValue[]> = []
  try {
    const names = columnNames(state)
    while (step(state) === SQLITE_ROW) rows.push(readRow(state, names))
    return rows
  } finally {
    state.database.sqlite3.wasm.exports.sqlite3_reset(state.pointer)
    tidyLogs(state.database)
  }
}

export function iterateRows (statement: StatementSync, args: readonly unknown[], named: boolean): IterableIterator<Record<string, SQLOutputValue> | SQLOutputValue[]> {
  const state = live(stateOf(statement))
  bindAll(state, args, named)
  const iterator = Object.create(statementIteratorPrototype) as IterableIterator<Record<string, SQLOutputValue> | SQLOutputValue[]>
  // The iterator holds the statement, so a running iterator keeps the statement (and its database) alive.
  iterations.set(iterator, { statement, names: columnNames(state), finished: false })
  return iterator
}

interface Iteration {
  readonly statement: StatementSync
  readonly names: readonly string[]
  /** Set by `return()`: the iterator never yields again. A statement that ran out of rows is not finished, since the next `next()` starts it again, as the native iterator does. */
  finished: boolean
}

const iterations = new WeakMap<object, Iteration>()
const iteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as object

/** A statement's row iterator, an iterator in the language's sense (it has the iterator helpers where the engine has them) that finishes with `null`, as the native one does. */
const statementIteratorPrototype: object = Object.assign(Object.create(iteratorPrototype) as object, {
  next (this: object): { done: boolean, value: unknown } {
    const iteration = iterations.get(this)
    if (iteration === undefined) throw illegalInvocation()
    if (iteration.finished) return { done: true, value: null }
    const state = live(stateOf(iteration.statement))
    if (step(state) === SQLITE_ROW) return { done: false, value: readRow(state, iteration.names) }
    state.database.sqlite3.wasm.exports.sqlite3_reset(state.pointer)
    return { done: true, value: null }
  },
  return (this: object): { done: boolean, value: unknown } {
    const iteration = iterations.get(this)
    if (iteration === undefined) throw illegalInvocation()
    iteration.finished = true
    const state = stateOf(iteration.statement)
    if (state.pointer !== 0) state.database.sqlite3.wasm.exports.sqlite3_reset(state.pointer)
    return { done: true, value: null }
  }
})
