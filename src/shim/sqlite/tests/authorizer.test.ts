// DatabaseSync#setAuthorizer, each case run against Node's own node:sqlite and
// this module on the same input: what the callback is asked, what each answer
// does and the errors a bad answer or a throw makes must be the same.

import { beforeAll, describe, expect, it } from 'vitest'
import { constants } from '../constants.js'
import { DatabaseSync } from '../database.js'
import { same } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'

beforeAll(loadTestEngine)

type Authorizer = (action: number, arg1: string | null, arg2: string | null, database: string | null, trigger: string | null) => unknown
interface Loose {
  setAuthorizer (callback: ((action: number, ...rest: Array<string | null>) => unknown) | null): unknown
  prepare (sql: string): { all (...args: unknown[]): unknown[], run (...args: unknown[]): unknown, get (...args: unknown[]): unknown }
  exec (sql: string): void
  close (): void
}
const loose = (db: unknown): Loose => db as Loose
const withRows = (scenario: (db: Loose) => unknown) => (db: unknown) => {
  loose(db).exec("create table t (x integer, g text); insert into t values (1,'a'),(2,'a'),(3,'b')")
  return scenario(loose(db))
}
const logging = (db: Loose, answer: (action: number) => number = () => constants.SQLITE_OK as number): unknown[][] => {
  const log: unknown[][] = []
  db.setAuthorizer((...args: unknown[]) => { log.push(args); return answer(args[0] as number) })
  return log
}

describe('the argument', () => {
  for (const [label, value] of [['nothing', undefined], ['a number', 5], ['a string', 'x'], ['an object', {}]] as const) {
    same(`${label} is refused`, (db) => loose(db).setAuthorizer(value as never))
  }
  same('null removes it, and so does a function replace one', withRows((db) => [db.setAuthorizer(null), db.setAuthorizer(() => 0), db.setAuthorizer(null)]))
  it('a closed database is refused, whether the argument is right or not', () => {
    const db = new DatabaseSync(':memory:')
    db.close()
    expect(() => db.setAuthorizer(() => 0)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_STATE', message: 'database is not open' }))
    expect(() => db.setAuthorizer(5 as never)).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })
})

describe('what the callback is asked', () => {
  const asked = (sql: string) => withRows((db) => {
    const log = logging(db)
    db.prepare(sql)
    return log
  })
  same('a select', asked('select x, g from t where x > 1'))
  same('an insert', asked("insert into t values (9, 'z')"))
  same('an update', asked("update t set x = 5 where g = 'a'"))
  same('a delete', asked('delete from t where x = 1'))
  same('a create table', asked('create table u (a)'))
  same('a pragma', asked('pragma user_version'))
  same('a function and an aggregate', asked('select abs(x), count(*) from t'))
  same('a transaction', asked('begin'))
  same('a statement that creates an index', asked('create index i on t (x)'))
  same('a statement that drops a table', asked('drop table t'))
  same('a statement through a view and a trigger', withRows((db) => {
    db.exec("create view v as select x from t; create trigger tr after insert on t begin insert into t values (100, 'q'); end")
    const log = logging(db)
    db.prepare('select * from v')
    db.prepare("insert into t values (7, 'k')")
    return log
  }))
  same('exec asks too', withRows((db) => { const log = logging(db); db.exec('select 1'); return log }))
  same('each argument is a number or text or nothing, and the callback is called with five of them', withRows((db) => {
    const seen: string[] = []
    db.setAuthorizer(function (this: unknown, ...args: unknown[]) {
      seen.push(`${this === undefined ? 'undefined' : 'other'} ${String(args.length)} ${args.map((a) => a === null ? 'null' : typeof a).join()}`)
      return 0
    })
    db.prepare('select x from t')
    return [...new Set(seen)]
  }))
  same('a statement is asked again when the schema changes under it', withRows((db) => {
    const statement = db.prepare('select x from t')
    const log = logging(db)
    statement.all()
    db.exec('create table w (a)')
    statement.all()
    return log
  }))
  same('the callback is not asked when a statement runs unchanged', withRows((db) => {
    const statement = db.prepare('select x from t')
    const log = logging(db)
    statement.all()
    statement.all()
    return log
  }))
})

describe('what an answer does', () => {
  same('OK lets it through', withRows((db) => { db.setAuthorizer(() => constants.SQLITE_OK); return db.prepare('select x from t').all() }))
  same('DENY refuses the statement', withRows((db) => { db.setAuthorizer(() => constants.SQLITE_DENY); return db.prepare('select x from t') }))
  same('DENY refuses exec', withRows((db) => { db.setAuthorizer(() => constants.SQLITE_DENY); return db.exec('select 1') }))
  same('DENY of one action only', withRows((db) => { db.setAuthorizer((action) => action === constants.SQLITE_INSERT ? constants.SQLITE_DENY : 0); return [db.prepare('select x from t').all(), db.prepare("insert into t values (1, 'x')")] }))
  same('IGNORE of a column reads NULL', withRows((db) => { db.setAuthorizer((action) => action === constants.SQLITE_READ ? constants.SQLITE_IGNORE : 0); return db.prepare('select x, g from t').all() }))
  same('IGNORE of an insert writes nothing', withRows((db) => {
    db.setAuthorizer((action) => action === constants.SQLITE_INSERT ? constants.SQLITE_IGNORE : 0)
    const result = db.prepare("insert into t values (11, 'i')").run()
    db.setAuthorizer(null)
    return [result, db.prepare('select count(*) as c from t').get()]
  }))
  const answers: Array<[string, unknown]> = [['undefined', undefined], ['null', null], ['a string', 'x'], ['a fraction', 1.5], ['true', true], ['a bigint', 1n], ['an object', {}], ['NaN', Number.NaN], ['2^32', 2 ** 32], ['2^31', 2 ** 31], ['-2^31 - 1', -(2 ** 31) - 1], ['minus zero', -0], ['3', 3], ['-1', -1], ['99', 99], ['0', 0], ['1', 1], ['2', 2]]
  for (const [label, answer] of answers) same(`the answer ${label}`, withRows((db) => { db.setAuthorizer(() => answer); return db.prepare('select x from t').all().length }))
  same('a throw is the error of the call that asked', withRows((db) => { db.setAuthorizer(() => { throw new RangeError('refused here') }); return db.prepare('select x from t') }))
  same('a throw reaches exec too', withRows((db) => { db.setAuthorizer(() => { throw new Error('in exec') }); return db.exec('select x from t') }))
  same('a thrown string', withRows((db) => { db.setAuthorizer(() => { throw 'plain text' }); return db.exec('select x from t') }))
  same('the database works once the authorizer is removed after a throw', withRows((db) => {
    db.setAuthorizer(() => { throw new Error('once') })
    try { db.prepare('select x from t') } catch { /* expected */ }
    db.setAuthorizer(null)
    return db.prepare('select count(*) as c from t').get()
  }))
  same('a throw in the tag store\'s prepare', withRows((db) => {
    db.setAuthorizer(() => { throw new Error('in store') })
    return (db as unknown as { createTagStore (): { all (strings: unknown): unknown } }).createTagStore().all(['select x from t'])
  }))
})

describe('replacing and removing', () => {
  same('a new callback replaces the old', withRows((db) => {
    const log: string[] = []
    db.setAuthorizer(() => { log.push('first'); return 0 })
    db.setAuthorizer(() => { log.push('second'); return 0 })
    db.prepare('select 1')
    return log
  }))
  same('null removes it', withRows((db) => {
    const log: string[] = []
    db.setAuthorizer(() => { log.push('asked'); return 0 })
    db.setAuthorizer(null)
    db.prepare('select 1')
    return log
  }))
  same('a callback that removes itself', withRows((db) => {
    const log: number[] = []
    db.setAuthorizer(() => { log.push(1); db.setAuthorizer(null); return 0 })
    db.prepare('select x from t')
    db.prepare('select x from t')
    return log
  }))
  same('a callback that replaces itself', withRows((db) => {
    const log: string[] = []
    db.setAuthorizer(() => { log.push('a'); db.setAuthorizer(() => { log.push('b'); return 0 }); return 0 })
    db.prepare('select x from t')
    db.prepare('select x from t')
    return log
  }))
  it('closing the database releases the callback, and a statement from it is gone', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('create table t (x)')
    db.setAuthorizer(() => 0)
    const statement = db.prepare('select x from t')
    db.close()
    expect(() => statement.all()).toThrow(expect.objectContaining({ code: 'ERR_INVALID_STATE' }))
  })
  it('a callback that closes the database is refused, since the database is running it', () => {
    const db = new DatabaseSync(':memory:')
    let refused: unknown
    db.setAuthorizer(() => { try { db.close() } catch (error) { refused = (error as { code?: string }).code } return 0 })
    db.prepare('select 1')
    expect(refused).toBe('ERR_INVALID_STATE')
    expect(db.isOpen).toBe(true)
  })
})
