// DatabaseSync#createTagStore and SQLTagStore, each case run against Node's own
// node:sqlite and this module on the same input: the answers, the errors and the
// order statements are dropped from the cache must be the same.

import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { beforeAll, describe, expect, it } from 'vitest'
import { DatabaseSync } from '../database.js'
import { outcome, same } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

interface Store {
  readonly capacity: number
  readonly db: unknown
  all (strings?: unknown, ...values: unknown[]): unknown
  get (strings: unknown, ...values: unknown[]): unknown
  run (strings: unknown, ...values: unknown[]): unknown
  iterate (strings: unknown, ...values: unknown[]): Iterable<unknown>
  clear (): unknown
  size (): number
}
interface Loose {
  createTagStore (maxSize?: unknown): Store
  setAuthorizer (callback: ((action: number) => number) | null): void
  exec (sql: string): void
  close (): void
}
const loose = (db: unknown): Loose => db as Loose
const withRows = (scenario: (db: Loose) => unknown) => (db: unknown) => {
  loose(db).exec("create table t (x integer, g text); insert into t values (1,'a'),(2,'a'),(3,'b')")
  return scenario(loose(db))
}
const SQLITE_SELECT = 21

describe('the store', () => {
  it('is its own class, made by the database and by nothing else', () => {
    const [mine, theirs] = [new DatabaseSync(':memory:').createTagStore(), new NodeDatabaseSync(':memory:').createTagStore()]
    const shape = (store: object): unknown => ({
      name: store.constructor.name,
      own: Reflect.ownKeys(store).map((key) => [String(key), Object.getOwnPropertyDescriptor(store, key)?.enumerable, typeof Object.getOwnPropertyDescriptor(store, key)?.get]),
      prototype: Reflect.ownKeys(Object.getPrototypeOf(store) as object).map((key) => [String(key), Object.getOwnPropertyDescriptor(Object.getPrototypeOf(store) as object, key)?.enumerable]).sort(),
      tag: Object.prototype.toString.call(store)
    })
    expect(shape(mine)).toEqual(shape(theirs))
    const construct = (Store: unknown) => outcome(() => new (Store as new () => unknown)())
    expect(construct(mine.constructor)).toEqual(construct(theirs.constructor))
  })
  same('it has the database it was made on', withRows((db) => db.createTagStore().db === db))
  same('its capacity is 1000 unless asked', withRows((db) => db.createTagStore().capacity))
  same('capacity and db cannot be set', withRows((db) => {
    const store = db.createTagStore() as unknown as Record<string, unknown>
    return ['capacity', 'db'].map((name) => outcome(() => { store[name] = 5 }))
  }))
  const sizes: Array<[string, unknown]> = [['0', 0], ['1', 1], ['5', 5], ['-1', -1], ['-5', -5], ['1.5', 1.5], ['-1.5', -1.5], ['-0.5', -0.5], ['a string', '5'], ['null', null], ['undefined', undefined], ['NaN', Number.NaN], ['Infinity', Infinity], ['2^31', 2 ** 31], ['2^31 - 1', 2 ** 31 - 1], ['-2^31', -(2 ** 31)], ['-2^31 - 1', -(2 ** 31) - 1], ['2^32', 2 ** 32], ['a bigint', 5n]]
  // Node cuts the size with a C++ double-to-int cast. x86-64 answers the smallest int for NaN and for anything past 32 bits;
  // arm64 saturates instead (0 for NaN, the largest int for Infinity, 2^31 and 2^32). The module gives Linux x64's answer, so off x64
  // the four cases the cast decides are held to that answer, a literal measured on Node for Linux x64, rather than to the host's.
  const castDecides = new Set(['NaN', 'Infinity', '2^31', '2^32'])
  const LINUX_X64_ANSWER = { value: -2147483648 }
  for (const [label, size] of sizes) {
    if (process.arch !== 'x64' && castDecides.has(label)) {
      it(`a size of ${label}`, () => expect(outcome(() => withRows((db) => db.createTagStore(size).capacity)(new DatabaseSync(':memory:')))).toEqual(LINUX_X64_ANSWER))
    } else same(`a size of ${label}`, withRows((db) => db.createTagStore(size).capacity))
  }
  same('a closed database makes none', (db) => { loose(db).close(); return loose(db).createTagStore() })
  same('a closed database refuses before it reads the size', (db) => { loose(db).close(); return loose(db).createTagStore('x') })
})

describe('what it runs', () => {
  same('all', withRows((db) => { const store = db.createTagStore(); return store.all`select x from t where x > ${1} order by x` }))
  same('get', withRows((db) => { const store = db.createTagStore(); return [store.get`select x from t where x > ${1} order by x`, store.get`select x from t where x > ${100}`] }))
  same('run', withRows((db) => { const store = db.createTagStore(); return [store.run`insert into t values (${9}, ${'z'})`, store.run`delete from t where x = ${9}`] }))
  same('iterate', withRows((db) => { const store = db.createTagStore(); return [...store.iterate`select x from t where x > ${1} order by x`] }))
  same('an iterator has the engine\'s tag', withRows((db) => Object.prototype.toString.call(db.createTagStore().iterate`select 1`)))
  same('no values', withRows((db) => db.createTagStore().all`select 1 as one`))
  same('several values, of each kind', withRows((db) => db.createTagStore().all`select ${1.5} as a, ${'s'} as b, ${null} as c, ${2n} as d, ${new Uint8Array([1])} as e`))
  same('a value that cannot be bound', withRows((db) => db.createTagStore().all`select ${{ a: 1 }} as a`))
  same('an undefined value', withRows((db) => db.createTagStore().all`select ${undefined} as a`))
  same('several statements run the first', withRows((db) => db.createTagStore().all`select 1 as a; select 2 as b`))
  same('a statement SQLite refuses', withRows((db) => db.createTagStore().all`selec 1`))
  same('a statement that names a missing table', withRows((db) => db.createTagStore().all`select * from nowhere`))
  same('empty SQL', withRows((db) => db.createTagStore().all``))
  same('blank SQL', withRows((db) => db.createTagStore().all`   `))
  same('a call that is not a template: a string', withRows((db) => db.createTagStore().all('select 1')))
  same('a call that is not a template: nothing', withRows((db) => db.createTagStore().all()))
  same('a call that is not a template: a number', withRows((db) => db.createTagStore().all(5)))
  same('a call that is not a template: array-like', withRows((db) => db.createTagStore().all({ length: 1, 0: 'select 1' })))
  same('a plain array is the template', withRows((db) => db.createTagStore().all(['select ', ' + 1 as v'], 5)))
  same('an array of one string', withRows((db) => db.createTagStore().all(['select 1 as v'])))
  same('an empty array', withRows((db) => db.createTagStore().all([])))
  same('an array with parts that are not strings', withRows((db) => [[1, 2], ['select ', null], ['select 1', undefined], ['select 1', {}]].map((parts) => outcome(() => db.createTagStore().all(parts)))))
  same('more values than places', withRows((db) => db.createTagStore().all(['select ? as a', ''], 1, 2)))
  same('fewer values than places', withRows((db) => db.createTagStore().all(['select ', ' as a, ', ' as b'], 1)))
  it('the database\'s settings apply', () => {
    for (const [options, sql] of [[{ readBigInts: true }, 'select 1 as a'], [{ returnArrays: true }, 'select 1 as a, 2 as b']] as const) {
      const run = (Database: new (path: string, options: object) => unknown): unknown => outcome(() => loose(new Database(':memory:', options)).createTagStore().get([sql]))
      expect(run(DatabaseSync)).toEqual(run(NodeDatabaseSync as unknown as new (path: string, options: object) => unknown))
    }
  })
  it('a run reports bigints on a database that reads them', () => {
    const run = (Database: new (path: string, options: object) => unknown): unknown => {
      const db = loose(new Database(':memory:', { readBigInts: true }))
      db.exec('create table t (x)')
      return outcome(() => db.createTagStore().run`insert into t values (${1})`)
    }
    expect(run(DatabaseSync)).toEqual(run(NodeDatabaseSync as unknown as new (path: string, options: object) => unknown))
  })
  same('a closed database refuses', withRows((db) => { const store = db.createTagStore(); db.close(); return store.all`select 1` }))
  same('a stranger\'s call is refused', withRows((db) => {
    const store = db.createTagStore() as unknown as Record<string, (this: unknown, ...args: unknown[]) => unknown>
    return ['all', 'get', 'run', 'iterate', 'clear', 'size'].map((name) => outcome(() => store[name]!.call({}, ['select 1'])))
  }))
  same('a detached method is refused', withRows((db) => { const { all } = db.createTagStore(); return all(['select 1']) }))
})

describe('what it keeps', () => {
  same('its size grows with each distinct text', withRows((db) => {
    const store = db.createTagStore()
    const sizes = [store.size()]
    for (const k of [1, 2, 2, 3]) { store.all([`select ${String(k)}`]); sizes.push(store.size()) }
    return sizes
  }))
  same('the same text through each method is one statement', withRows((db) => {
    const store = db.createTagStore()
    store.all`select ${1} as v`
    store.get`select ${1} as v`
    store.run`select ${1} as v`
    return store.size()
  }))
  same('the same text from two templates is one statement', withRows((db) => {
    const store = db.createTagStore()
    store.all(['select 1'])
    store.all(['select 1'])
    return store.size()
  }))
  same('clear forgets them all', withRows((db) => { const store = db.createTagStore(); store.all`select 1`; return [store.clear(), store.size()] }))
  same('a statement that does not prepare is not kept', withRows((db) => { const store = db.createTagStore(); outcome(() => store.all`selec 1`); return store.size() }))
  same('a statement that does not bind is kept', withRows((db) => { const store = db.createTagStore(); outcome(() => store.all`select ${Symbol('x')}`); return store.size() }))
  same('the count after the database closed', withRows((db) => { const store = db.createTagStore(); store.all`select 1`; db.close(); return [store.size(), store.capacity, store.clear(), store.size()] }))

  // SQLite asks its authorizer once for each SELECT it prepares, so the calls count the statements prepared.
  const dropped = (capacity: number, order: number[]) => withRows((db) => {
    let prepared = 0
    db.setAuthorizer((action) => { if (action === SQLITE_SELECT) prepared++; return 0 })
    const store = db.createTagStore(capacity)
    return order.map((k) => {
      const before = prepared
      store.all([`select ${String(k)} as v`])
      return `${String(k)}${prepared > before ? '*' : ''}(${String(store.size())})`
    }).join(' ')
  })
  for (const capacity of [-5, -1, 0, 1, 2, 3, 4]) {
    same(`the order they are dropped in, with room for ${String(capacity)}`, dropped(capacity, [1, 2, 1, 3, 1, 2, 4, 5, 2, 1, 3, 3, 1]))
    same(`a statement used again is the last to go, with room for ${String(capacity)}`, dropped(capacity, [1, 2, 2, 3, 2, 1, 4, 2]))
  }
})
