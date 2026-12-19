// DatabaseSync#aggregate, each case run against Node's own node:sqlite and this
// module on the same input: results, the order of the callbacks and errors must
// be the same.

import { beforeAll, describe, expect, it } from 'vitest'
import { DatabaseSync } from '../database.js'
import { outcome, same } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

interface Loose {
  aggregate (name: unknown, options?: unknown): unknown
  function (name: string, fn: (...args: unknown[]) => unknown): void
  prepare (sql: string): { all (...args: unknown[]): unknown[], get (...args: unknown[]): unknown, iterate (...args: unknown[]): { next (): unknown, return (): unknown } }
  exec (sql: string): void
  close (): void
}
const loose = (db: unknown): Loose => db as Loose

const SETUP = "create table t (x integer, g text); insert into t values (1,'a'),(2,'a'),(3,'b'),(4,'b'),(5,'b')"
const withRows = (scenario: (db: Loose) => unknown) => (db: unknown) => {
  loose(db).exec(SETUP)
  return scenario(loose(db))
}
const sum = { start: 0, step: (accumulator: number, value: number) => accumulator + value }

describe('the arguments', () => {
  const bad: Array<[string, unknown[]]> = [
    ['nothing', []], ['no options', ['f']], ['null options', ['f', null]], ['options that are a number', ['f', 5]], ['options that are a string', ['f', 'x']],
    ['empty options', ['f', {}]], ['a start only', ['f', { start: 0 }]], ['a step only', ['f', { step: () => 1 }]],
    ['a start of undefined', ['f', { start: undefined, step: () => 1 }]], ['a start that is an object', ['f', { start: {}, step: () => 1 }]],
    ['a step that is not a function', ['f', { start: 0, step: 5 }]], ['an inverse that is not a function', ['f', { start: 0, step: () => 1, inverse: 5 }]],
    ['a null inverse', ['f', { start: 0, step: () => 1, inverse: null }]], ['a varargs that is a number', ['f', { start: 0, step: () => 1, varargs: 1 }]],
    ['a directOnly that is a number', ['f', { start: 0, step: () => 1, directOnly: 1 }]], ['a useBigIntArguments that is a number', ['f', { start: 0, step: () => 1, useBigIntArguments: 1 }]],
    ['two wrong booleans', ['f', { start: 0, step: () => 1, varargs: 1, directOnly: 1, inverse: 1 }]],
    ['a bad step and a bad inverse', ['f', { start: 0, step: 1, inverse: 1 }]],
    ['a symbol name', [Symbol('x'), { start: 0, step: () => 1 }]]
  ]
  for (const [label, args] of bad) same(`${label}`, (db) => loose(db).aggregate(...(args as [unknown, unknown])) ?? null)
  same('a number is a name', (db) => { loose(db).aggregate(1, sum); return loose(db).prepare('select "1"(1) as v').get() })
  same('a result that is not a function is ignored', withRows((db) => { db.aggregate('f', { ...sum, result: 5 }); return db.prepare('select f(x) as v from t').get() }))
  same('a deterministic that is not a boolean is ignored', (db) => loose(db).aggregate('f', { ...sum, deterministic: 'yes' }))
  same('a closed database refuses first', (db) => { loose(db).close(); return loose(db).aggregate('f', {}) })
  same('a window\'s inverse counts in the arguments too', withRows((db) => { db.aggregate('f', { start: 0, step: () => 7, inverse: (a: number, v: number) => a - v }); return [db.prepare('select f(x) as v from t limit 1').all()] }))
  same('a name past 255 bytes', (db) => loose(db).aggregate('x'.repeat(300), sum))
  it('the options are read in Node\'s order, and a failure stops the reading', () => {
    const read = (aggregate: (name: string, options: object) => unknown, options: (log: string[]) => object): string[] => {
      const log: string[] = []
      try { aggregate('f', options(log)) } catch { /* the log is the point */ }
      return log
    }
    const getters = (log: string[], step: unknown): object => {
      const options: Record<string, unknown> = {}
      for (const [name, value] of Object.entries({ start: 0, step, result: undefined, useBigIntArguments: undefined, varargs: undefined, directOnly: undefined, deterministic: undefined, inverse: undefined })) {
        // orivon:locked-global -- `options` is a plain object the test builds, never a page global; the getters record the order Node reads the options in
        Object.defineProperty(options, name, { get: () => { log.push(name); return value }, enumerable: true })
      }
      return options
    }
    for (const step of [(a: number) => a, 5]) {
      const mine = new DatabaseSync(':memory:')
      const theirs = new (DatabaseSyncOf())(':memory:')
      expect(read((n, o) => loose(mine).aggregate(n, o), (log) => getters(log, step))).toEqual(read((n, o) => loose(theirs).aggregate(n, o), (log) => getters(log, step)))
    }
  })
})

describe('what an aggregate computes', () => {
  same('a sum', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select mysum(x) as v from t').all() }))
  same('a sum by group', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select g, mysum(x) as v from t group by g order by g').all() }))
  same('over no rows the start is the answer', withRows((db) => { db.aggregate('mysum', { ...sum, start: 7 }); return db.prepare('select mysum(x) as v from t where x > 100').all() }))
  same('a start function runs once per group', withRows((db) => {
    let started = 0
    db.aggregate('mysum', { start: () => { started++; return 100 }, step: sum.step })
    return [db.prepare('select g, mysum(x) as v from t group by g order by g').all(), started]
  }))
  same('a start function runs for an empty aggregate too', withRows((db) => {
    let started = 0
    db.aggregate('mysum', { start: () => { started++; return 100 }, step: sum.step })
    return [db.prepare('select mysum(x) as v from t where x > 100').all(), started]
  }))
  same('a start object is shared by the groups when the function hands out the same one', withRows((db) => {
    const shared = { total: 0 }
    db.aggregate('mysum', { start: () => shared, step: (a: { total: number }, v: number) => { a.total += v; return a }, result: (a: { total: number }) => a.total })
    return db.prepare('select g, mysum(x) as v from t group by g order by g').all()
  }))
  same('a result function shapes the answer', withRows((db) => { db.aggregate('avg2', { start: () => ({ n: 0, s: 0 }), step: (a: { n: number, s: number }, v: number) => { a.n++; a.s += v; return a }, result: (a: { n: number, s: number }) => a.s / a.n }); return db.prepare('select avg2(x) as v from t').get() }))
  same('text accumulates like group_concat', withRows((db) => { db.aggregate('cat', { start: '', step: (a: string, v: string) => a + v }); return db.prepare('select cat(g) as v from t').get() }))
  same('an order by inside the call', withRows((db) => { db.aggregate('cat', { start: '', step: (a: string, v: number) => a + String(v) }); return db.prepare('select cat(x order by x desc) as v from t').get() }))
  same('distinct and filter', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select mysum(distinct g) as d, mysum(x) filter (where x > 2) as f from t').get() }))
  same('an aggregate in having and order by', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select g from t group by g having mysum(x) > 5 order by mysum(x) desc').all() }))
  same('two aggregates in one subquery tree', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select (select mysum(x) from t where x < 3) as a, (select mysum(x) from t) as b').get() }))
  same('the argument count is the step\'s, less the accumulator', withRows((db) => { db.aggregate('two', { start: 0, step: (a: number, v: number, w: number) => a + v * w }); return db.prepare('select two(x, x) as v from t').get() }))
  same('one argument too few', withRows((db) => { db.aggregate('two', { start: 0, step: (a: number, v: number, w: number) => a + v * w }); return db.prepare('select two(x) as v from t').get() }))
  same('a step with no argument but the accumulator takes none', withRows((db) => { db.aggregate('count0', { start: 0, step: (a: number) => a + 1 }); return [db.prepare('select count0() as v from t').get(), db.prepare('select count0(*) as v from t').get()] }))
  same('a rest parameter takes none, unless varargs', withRows((db) => { db.aggregate('rest', { start: 0, step: (a: number, ...r: unknown[]) => a + r.length }); return db.prepare('select rest(x) as v from t').get() }))
  same('varargs takes any number', withRows((db) => { db.aggregate('rest', { start: 0, varargs: true, step: (a: number, ...r: unknown[]) => a + r.length }); return [db.prepare('select rest(x) as v from t').get(), db.prepare('select rest(x, x, x) as v from t').get(), db.prepare('select rest() as v from t').get()] }))
  same('a step that returns undefined makes the accumulator undefined', withRows((db) => { db.aggregate('lose', { start: 1, step: () => undefined, result: (a: unknown) => String(a) }); return db.prepare('select lose(x) as v from t').get() }))
  same('a bound step has its own length', withRows((db) => { db.aggregate('bound', { start: 0, step: ((a: number, v: number) => a + v).bind(null) }); return db.prepare('select bound(x) as v from t').get() }))
})

describe('the values that cross', () => {
  const answer = (value: unknown) => withRows((db) => { db.aggregate('give', { start: 0, step: (a: number) => a, result: () => value }); return db.prepare('select give(x) as v, typeof(give(x)) as t from t').get() })
  same('null', answer(null))
  same('undefined', answer(undefined))
  same('a string', answer('héllo \u{1F600}'))
  same('an integer-valued number is REAL', answer(5))
  same('a fraction', answer(1.5))
  same('NaN', answer(Number.NaN))
  same('a bigint', answer(7n))
  same('a bigint past 64 bits', answer(2n ** 70n))
  same('a Uint8Array', answer(new Uint8Array([1, 2, 3])))
  same('an empty Uint8Array', withRows((db) => { db.aggregate('give', { start: 0, step: (a: number) => a, result: () => new Uint8Array(0) }); return db.prepare('select typeof(give(x)) as t, length(give(x)) as n from t').get() }))
  same('an object', answer({}))
  same('an array', answer([1]))
  same('a boolean', answer(true))
  same('a symbol', answer(Symbol('s')))
  same('a start that is a boolean, answered unchanged', withRows((db) => { db.aggregate('give', { start: true, step: (a: boolean) => a }); return db.prepare('select give(x) as v from t').get() }))
  same('a start that is a bigint', withRows((db) => { db.aggregate('give', { start: 5n, step: (a: bigint) => a }); return db.prepare('select give(x) as v, typeof(give(x)) as t from t').get() }))
  same('a start that is null', withRows((db) => { db.aggregate('give', { start: null, step: (a: unknown) => a }); return db.prepare('select give(x) as v from t').get() }))
  same('a start that is a symbol', withRows((db) => { db.aggregate('give', { start: Symbol('s'), step: (a: unknown) => a }); return db.prepare('select give(x) as v from t').get() }))
  const received = (sql: string, options: object = {}) => withRows((db) => {
    const seen: unknown[] = []
    db.aggregate('see', { start: 0, varargs: true, ...options, step: (a: number, ...r: unknown[]) => { seen.push(r.map((v) => typeof v === 'bigint' ? `${String(v)}n` : v instanceof Uint8Array ? [...v] : v)); return a } })
    db.prepare(sql).get()
    return seen
  })
  same('each SQLite type arrives as Node\'s do', received("select see(1, 1.5, 'a', x'0102', null, '') as v"))
  same('an integer as a bigint, when asked', received('select see(1, 9007199254740993) as v', { useBigIntArguments: true }))
  same('an integer past 2^53 fails the statement, otherwise', received('select see(9007199254740993) as v'))
  same('an empty blob', received("select see(x'') as v"))
})

describe('the callbacks', () => {
  const calls = (options: object, sql: string) => withRows((db) => {
    const log: unknown[] = []
    const note = (name: string, receiver: unknown, args: unknown[]) => log.push([name, receiver === undefined ? 'undefined' : receiver === null ? 'null' : 'other', args.length, ...args])
    db.aggregate('probe', {
      start: function (this: unknown, ...a: unknown[]) { note('start', this, a); return 0 },
      step: function (this: unknown, ...a: unknown[]) { note('step', this, a); return (a[0] as number) + (a[1] as number) },
      result: function (this: unknown, ...a: unknown[]) { note('result', this, a); return a[0] },
      ...options
    })
    return [db.prepare(sql).all(), log]
  })
  same('plain use', calls({}, 'select probe(x) as v from t'))
  same('grouped use', calls({}, 'select g, probe(x) as v from t group by g order by g'))
  same('use over no rows', calls({}, 'select probe(x) as v from t where x > 100'))
  const windowed = { inverse: function (this: unknown, ...a: unknown[]) { return (a[0] as number) - (a[1] as number) } }
  same('plain use of a function that is also a window', calls(windowed, 'select probe(x) as v from t'))
  same('a window of a row and the one before', calls(windowed, 'select x, probe(x) over (order by x rows between 1 preceding and current row) as v from t'))
  same('a window by partition', calls(windowed, 'select x, probe(x) over (partition by g order by x rows between 1 preceding and 1 following) as v from t'))
  same('a window whose frame starts empty', calls(windowed, 'select x, probe(x) over (order by x rows between 2 following and 3 following) as v from t'))
  same('a window that never gets a row', calls(windowed, 'select probe(x) over (order by x) as v from t where x > 100'))
  same('a window up to the current row', calls({ ...windowed }, 'select x, probe(x) over (order by x rows between unbounded preceding and current row) as v from t'))
  same('a window as a sliding sum with no result function', withRows((db) => {
    db.aggregate('slide', { start: 0, step: (a: number, v: number) => a + v, inverse: (a: number, v: number) => a - v })
    return db.prepare('select x, slide(x) over (order by x rows between 1 preceding and current row) as v from t').all()
  }))
  same('a window with a result function', withRows((db) => {
    db.aggregate('slide', { start: () => ({ n: 0 }), step: (a: { n: number }, v: number) => { a.n += v; return a }, inverse: (a: { n: number }, v: number) => { a.n -= v; return a }, result: (a: { n: number }) => a.n * 10 })
    return db.prepare('select x, slide(x) over (order by x rows between 1 preceding and current row) as v from t').all()
  }))
  same('a window by partition with a running total', withRows((db) => {
    db.aggregate('slide', { start: 0, step: (a: number, v: number) => a + v, inverse: (a: number, v: number) => a - v })
    return db.prepare('select g, x, slide(x) over (partition by g order by x) as v from t').all()
  }))
  same('a function without an inverse is no window', withRows((db) => { db.aggregate('mysum', sum); return db.prepare('select mysum(x) over (order by x) as v from t').all() }))
  same('window start is called once per partition', withRows((db) => {
    let started = 0
    db.aggregate('slide', { start: () => ++started, step: (a: number, v: number) => a + v, inverse: (a: number, v: number) => a - v })
    return [db.prepare('select slide(x) over (partition by g order by x rows between 1 preceding and current row) as v from t').all(), started]
  }))
  same('a varargs window', withRows((db) => {
    db.aggregate('count', { start: 0, varargs: true, step: (a: number, ...r: unknown[]) => a + r.length, inverse: (a: number, ...r: unknown[]) => a - r.length })
    return db.prepare('select count(x, x) over (order by x rows between 1 preceding and current row) as v from t').all()
  }))
  same('an aggregate left half read releases its group', withRows((db) => {
    const log: string[] = []
    db.aggregate('probe', { start: () => { log.push('start'); return 0 }, step: (a: number, v: number) => { log.push(`step${String(v)}`); return a + v }, result: (a: number) => { log.push(`result${String(a)}`); return a } })
    const iterator = db.prepare('select g, probe(x) as v from t group by g').iterate()
    iterator.next()
    iterator.return()
    return [log, db.prepare('select probe(x) as v from t').get()]
  }))
  same('a window left half read releases its group', withRows((db) => {
    const log: string[] = []
    db.aggregate('probe', { start: () => { log.push('start'); return 0 }, step: (a: number, v: number) => { log.push(`step${String(v)}`); return a + v }, inverse: (a: number, v: number) => { log.push(`inv${String(v)}`); return a - v }, result: (a: number) => { log.push(`result${String(a)}`); return a } })
    const iterator = db.prepare('select x, probe(x) over (order by x rows between 1 preceding and current row) as v from t').iterate()
    iterator.next()
    iterator.return()
    return [log, db.prepare('select probe(x) as v from t').get()]
  }))
})

describe('a callback that throws', () => {
  const throwing = (where: 'start' | 'step' | 'result' | 'inverse', sql: string, error: () => unknown = () => new RangeError('boom')) => withRows((db) => {
    const options: Record<string, unknown> = { start: 0, step: (a: number, v: number) => a + v, inverse: (a: number, v: number) => a - v }
    options[where] = () => { throw error() }
    db.aggregate('bad', options)
    return db.prepare(sql).all()
  })
  same('start', throwing('start', 'select bad(x) as v from t'))
  same('start over no rows', throwing('start', 'select bad(x) as v from t where x > 100'))
  same('step', throwing('step', 'select bad(x) as v from t'))
  same('step, by group', throwing('step', 'select g, bad(x) as v from t group by g'))
  same('result', throwing('result', 'select bad(x) as v from t'))
  same('result over no rows', throwing('result', 'select bad(x) as v from t where x > 100'))
  same('inverse', throwing('inverse', 'select bad(x) over (order by x rows between 1 preceding and current row) as v from t'))
  same('a window result', throwing('result', 'select bad(x) over (order by x rows between 1 preceding and current row) as v from t'))
  it('the exception itself reaches the caller, and its code stays', () => {
    const attempt = (Database: new (path: string) => unknown): unknown => {
      const db = loose(new Database(':memory:'))
      db.exec(SETUP)
      db.aggregate('bad', { start: 0, step: (_a: number, _v: number) => { throw Object.assign(new Error('mine'), { code: 'MYCODE', extra: 1 }) } })
      try { db.prepare('select bad(x) from t').all() } catch (error) { return [(error as Error).message, (error as { code?: string }).code, (error as { extra?: number }).extra, (error as { errcode?: number }).errcode] }
      return 'no error'
    }
    expect(attempt(DatabaseSync)).toEqual(attempt(DatabaseSyncOf()))
    expect(attempt(DatabaseSync)).toEqual(['mine', 'MYCODE', 1, undefined])
  })
  same('a thrown string', throwing('step', 'select bad(x) as v from t', () => 'plain text'))
  same('the database is usable after a failure', withRows((db) => {
    let fail = true
    db.aggregate('flaky', { start: 0, step: (a: number, v: number) => { if (fail) throw new Error('first'); return a + v } })
    try { db.prepare('select flaky(x) as v from t').all() } catch { /* expected */ }
    fail = false
    return db.prepare('select flaky(x) as v from t').all()
  }))
  same('a function that closes the database is refused', withRows((db) => {
    let seen: unknown
    db.aggregate('closer', { start: 0, step: (a: number) => { try { db.close() } catch (error) { seen = (error as Error).message } return a } })
    db.prepare('select closer(x) as v from t').get()
    return seen === undefined ? 'closed' : 'refused'
  }))
})

describe('registering again', () => {
  same('an aggregate replaces an aggregate of the same name', withRows((db) => { db.aggregate('f', sum); db.aggregate('f', { start: 100, step: sum.step }); return db.prepare('select f(x) as v from t').get() }))
  same('an aggregate replaces a scalar function', withRows((db) => { db.function('f', (x) => x); db.aggregate('f', sum); return db.prepare('select f(x) as v from t').get() }))
  same('a scalar function replaces an aggregate', withRows((db) => { db.aggregate('f', sum); db.function('f', (x) => Number(x) * 2); return db.prepare('select f(x) as v from t').all() }))
  same('an aggregate for each argument count', withRows((db) => {
    db.aggregate('f', sum)
    db.aggregate('f', { start: 0, step: (a: number, v: number, w: number) => a + v + w })
    return [db.prepare('select f(x) as v from t').get(), db.prepare('select f(x, x) as v from t').get()]
  }))
  same('directOnly keeps an aggregate out of a view', withRows((db) => {
    db.aggregate('f', { ...sum, directOnly: true })
    db.exec('create view v as select f(x) as s from t')
    return db.prepare('select * from v').all()
  }))
  same('many groups, each started and finished', withRows((db) => {
    db.exec('create table big (x, g)')
    const insert = db.prepare('insert into big values (?, ?)') as unknown as { run (...args: unknown[]): unknown }
    for (let i = 0; i < 2000; i++) insert.run(i, i % 500)
    db.aggregate('f', sum)
    return db.prepare('select count(*) as c, sum(v) as s from (select f(x) as v from big group by g)').get()
  }))
  it('closing the database frees the callbacks', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(SETUP)
    loose(db).aggregate('f', { ...sum, inverse: (a: number, v: number) => a - v })
    loose(db).prepare('select f(x) over (order by x) as v from t').all()
    db.close()
    expect(db.isOpen).toBe(false)
  })
  it('the outcome helper sees a thrown value', () => {
    expect(outcome(() => { throw new Error('x') })).toEqual({ error: expect.objectContaining({ message: 'x' }) })
  })
})

/** Node's own class, loaded where the comparison needs a constructor. */
function DatabaseSyncOf (): new (path: string) => unknown {
  return NodeDatabaseSync as unknown as new (path: string) => unknown
}
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
