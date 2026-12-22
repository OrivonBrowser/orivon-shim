// `DatabaseSync#createTagStore`: statements written as tagged templates, each prepared once and kept, the least
// recently used one dropped past the store's capacity.

import { invalidArgType } from './errors.js'
import type { DatabaseSync } from './database.js'
import type { StatementSync } from './statement.js'

const DEFAULT_CAPACITY = 1000

type Method = 'get' | 'all' | 'iterate' | 'run'

export interface SQLTagStore {
  readonly capacity: number
  readonly db: DatabaseSync
  size (): number
  clear (): void
  get (strings: TemplateStringsArray, ...values: unknown[]): unknown
  all (strings: TemplateStringsArray, ...values: unknown[]): unknown
  iterate (strings: TemplateStringsArray, ...values: unknown[]): unknown
  run (strings: TemplateStringsArray, ...values: unknown[]): unknown
}

export function tagStore (database: DatabaseSync, capacity: unknown): SQLTagStore {
  const most = typeof capacity === 'number' ? Math.max(0, Math.trunc(capacity)) : DEFAULT_CAPACITY
  const statements = new Map<string, StatementSync>()
  const statementFor = (strings: unknown): StatementSync => {
    if (!Array.isArray(strings) || !strings.every((part) => typeof part === 'string')) throw invalidArgType('First argument must be an array of strings (template literal).')
    const sql = strings.join('?')
    let statement = statements.get(sql)
    statements.delete(sql)
    statement ??= database.prepare(sql)
    statements.set(sql, statement)
    for (const oldest of statements.keys()) {
      if (statements.size <= most) break
      statements.delete(oldest)
    }
    return statement
  }
  const method = (name: Method) => (strings: TemplateStringsArray, ...values: unknown[]): unknown => {
    const statement = statementFor(strings)
    return Reflect.apply(statement[name] as (...args: unknown[]) => unknown, statement, values)
  }
  class Store {
    get capacity (): number { return most }
    get db (): DatabaseSync { return database }
    size (): number { return statements.size }
    clear (): void { statements.clear() }
  }
  // Node's class name, which a program may read.
  Object.defineProperty(Store, 'name', { value: 'SQLTagStore' })
  const store = new Store() as unknown as Record<Method, unknown>
  for (const name of ['get', 'all', 'iterate', 'run'] as const) Object.defineProperty(Store.prototype, name, { value: method(name), writable: true, configurable: true })
  return store as unknown as SQLTagStore
}
