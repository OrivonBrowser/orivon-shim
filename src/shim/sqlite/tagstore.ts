// `SQLTagStore`: what `DatabaseSync#createTagStore` returns. The text of a
// tagged template is the SQL, its values are the bound parameters, and a
// statement is prepared once per text and kept, least recently used out first.

import { codedError } from '../node-errors.js'
import { invalidArgType } from './errors.js'
import { exposeMethods, illegalInvocation } from './shape.js'
import type { DatabaseSync } from './database.js'
import { allRows, getRow, iterateRows, runStatement, type SQLInputValue, type SQLOutputValue, type StatementSync } from './statement.js'

const CONSTRUCT = Symbol('orivon.sqlite.tagstore')
const DEFAULT_CAPACITY = 1000
const INT32_MIN = -(2 ** 31)
const INT32_MAX = 2 ** 31 - 1

interface TagStoreState {
  readonly database: DatabaseSync
  readonly capacity: number
  readonly prepare: (sql: string) => StatementSync
  /** Insertion order is recency: the first entry is the one to drop. */
  readonly cache: Map<string, StatementSync>
}

const states = new WeakMap<object, TagStoreState>()

function stateOf (store: SQLTagStore): TagStoreState {
  const state = states.get(store)
  if (state === undefined) throw illegalInvocation()
  return state
}

/** The size a store is asked for, as a C `int` reads it: a number cut to a whole, and anything outside 32 bits (NaN too) the smallest one. Not a number: the default. */
function capacityOf (maxSize: unknown): number {
  if (typeof maxSize !== 'number') return DEFAULT_CAPACITY
  const whole = Math.trunc(maxSize)
  return whole >= INT32_MIN && whole <= INT32_MAX ? whole + 0 : INT32_MIN
}

/** The SQL a template spells: its parts, with a `?` after each of the first as many as there are values. A template has one part more than values; a call that does not is the SQL that makes. */
function sqlOf (strings: unknown, values: number): string {
  if (!Array.isArray(strings)) throw invalidArgType('First argument must be an array of strings (template literal).')
  for (const part of strings as unknown[]) if (typeof part !== 'string') throw invalidArgType('Template literal parts must be strings.')
  return (strings as string[]).map((part, index) => index < values ? `${part}?` : part).join('')
}

/** The statement for `strings`: kept from an earlier call, or prepared now. A negative capacity keeps every statement, and zero keeps none. */
function statementFor (store: SQLTagStore, strings: unknown, values: number): StatementSync {
  const state = stateOf(store)
  const sql = sqlOf(strings, values)
  const kept = state.cache.get(sql)
  if (kept !== undefined) {
    state.cache.delete(sql)
    state.cache.set(sql, kept)
    return kept
  }
  const statement = state.prepare(sql)
  if (state.capacity !== 0) {
    if (state.capacity > 0 && state.cache.size >= state.capacity) state.cache.delete(state.cache.keys().next().value as string)
    state.cache.set(sql, statement)
  }
  return statement
}

export class SQLTagStore {
  /** How many statements it keeps. */
  declare readonly capacity: number
  /** The database it prepares on. */
  declare readonly db: DatabaseSync

  constructor (token?: symbol) {
    if (token !== CONSTRUCT) throw codedError(Error, 'ERR_ILLEGAL_CONSTRUCTOR', 'Illegal constructor')
    Object.defineProperty(this, 'capacity', { get: () => stateOf(this).capacity, enumerable: true })
    Object.defineProperty(this, 'db', { get: () => stateOf(this).database, enumerable: true })
  }

  get (strings: unknown, ...values: SQLInputValue[]): ReturnType<StatementSync['get']> {
    return getRow(statementFor(this, strings, values.length), values, false)
  }

  all (strings: unknown, ...values: SQLInputValue[]): Array<Record<string, SQLOutputValue> | SQLOutputValue[]> {
    return allRows(statementFor(this, strings, values.length), values, false)
  }

  iterate (strings: unknown, ...values: SQLInputValue[]): ReturnType<StatementSync['iterate']> {
    return iterateRows(statementFor(this, strings, values.length), values, false)
  }

  run (strings: unknown, ...values: SQLInputValue[]): ReturnType<StatementSync['run']> {
    return runStatement(statementFor(this, strings, values.length), values, false)
  }

  /** Forgets every kept statement. */
  clear (): void {
    stateOf(this).cache.clear()
  }

  /** How many statements it keeps now. */
  size (): number {
    return stateOf(this).cache.size
  }
}

exposeMethods(SQLTagStore.prototype, ['get', 'all', 'iterate', 'run', 'clear', 'size'])

/** A store over `database` that prepares through `prepare`, which checks the database is open at each call. */
export function createTagStore (database: DatabaseSync, maxSize: unknown, prepare: (sql: string) => StatementSync): SQLTagStore {
  const store = new SQLTagStore(CONSTRUCT)
  states.set(store, { database, capacity: capacityOf(maxSize), prepare, cache: new Map() })
  return store
}
