// `DatabaseSync#aggregate` and `#createTagStore` beside Node's own `node:sqlite`.

import { beforeAll, describe } from 'vitest'
import { loadTestEngine } from './support/engine.js'
import { same, type Database } from './support/compare.js'

beforeAll(loadTestEngine)

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any
const table = (db: Database): Any => { db.exec('create table t (g, x); insert into t values (1,1),(1,2),(2,3)'); return db }
const all = (db: Any, sql: string): unknown => db.prepare(sql).all()

describe('aggregate', () => {
  const sum = { start: 0, step: (a: number, x: number) => a + x }
  same('sums by group, and of no row', (db) => { const d = table(db); d.aggregate('s', sum); return [all(d, 'select g, s(x) v from t group by g'), all(d, 'select s(x) v from t where 0')] })
  same('a start function and a result', (db) => { const d = table(db); d.aggregate('j', { start: () => [], step: (a: number[], x: number) => { a.push(x); return a }, result: (a: number[]) => a.join() }); return all(d, 'select g, j(x) v from t group by g') })
  same('over a window, with inverse', (db) => { const d = table(db); d.aggregate('w', { ...sum, inverse: (a: number, x: number) => a - x }); return all(d, 'select w(x) over (order by x rows between 1 preceding and current row) v from t') })
  same('no window without inverse', (db) => { const d = table(db); d.aggregate('s', sum); return all(d, 'select s(x) over () v from t') })
  same('varargs and bigint arguments', (db) => { const d = table(db); d.aggregate('v', { start: 0n, step: (a: bigint, ...x: bigint[]) => x.reduce((p, q) => p + q, a), varargs: true, useBigIntArguments: true }); return all(d, 'select v(x, g) || "" as v from t') })
  same('the count of arguments is step\'s', (db) => { const d = table(db); d.aggregate('c', { start: 0, step: (a: number) => a + 1 }); return [all(d, 'select c() v from t'), all(d, 'select c(x) from t')] })
  same('a step that throws', (db) => { const d = table(db); d.aggregate('b', { start: 0, step: (_a: number, _x: number) => { throw new Error('boom') } }); return all(d, 'select b(x) from t') })
  same('a result that cannot be stored', (db) => { const d = table(db); d.aggregate('o', { ...sum, result: () => ({}) }); return all(d, 'select o(x) from t') })
  same('a step that returns nothing', (db) => { const d = table(db); d.aggregate('u', { start: 5, step: (_a: number, _x: number) => undefined }); return all(d, 'select u(x) v from t') })
  for (const [label, args] of [['no start', ['a', { step: () => 0 }]], ['no step', ['a', { start: 0 }]], ['no options', ['a']], ['a bad name', [1, { start: 0, step: () => 0 }]], ['a bad inverse', ['a', { start: 0, step: () => 0, inverse: 1 }]]] as const) {
    same(label, (db) => { (db as Any).aggregate(...args); return 'registered' })
  }
})

describe('createTagStore', () => {
  same('runs a template, keeping up to its capacity', (db) => {
    const store = (table(db)).createTagStore(2)
    return [store.get`select ${1} as a`, store.all`select x from t where x > ${1}`, [...store.iterate`select x from t where x = ${2}`], store.run`insert into t values (${9}, ${9})`, store.size(), store.capacity, store.db === db, store.constructor.name]
  })
  same('clear, and the default capacity', (db) => { const store = (db as Any).createTagStore(); store.get`select 1`; const before = store.size(); store.clear(); return [before, store.size(), store.capacity] })
  same('not a template', (db) => (db as Any).createTagStore().get('select 1'))
})
