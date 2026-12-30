// Sessions and changesets, each case run against Node's own node:sqlite and this module on the same input:
// the bytes of a changeset, what applying one does, and every error must be the same.

import * as nodeSqlite from 'node:sqlite'
import { beforeAll, describe, expect, it } from 'vitest'
import { constants } from '../constants.js'
import { DatabaseSync } from '../database.js'
import { Session } from '../session.js'
import { outcome, same, type Database } from './support/compare.js'
import { loadTestEngine } from './support/engine.js'
import { createMemorySyncFs } from './support/memory-sync-fs.js'

const NodeDatabaseSync = nodeSqlite.DatabaseSync
const nodeConstants = nodeSqlite.constants
/** Node's `Session`, which its type declarations leave out as a value. */
const NodeSession = (nodeSqlite as unknown as { Session: typeof Session }).Session

beforeAll(loadTestEngine)

const SCHEMA = 'create table t(a integer primary key, b text unique, c); create table u(a integer primary key, b); create table np(a, b)'

type Maker = new (path: string, options?: object) => Database

/** A second database of the same implementation as `db`, with `schema`. */
function twin (db: Database, schema = SCHEMA): Database {
  const other = new (db.constructor as Maker)(':memory:')
  other.exec(schema)
  return other
}

const rows = (db: Database, table = 't'): unknown[] => db.prepare(`select * from ${table} order by 1`).all()

/** A database that has made changes: the changeset and the patchset of a session over `statements`. */
function recorded (statements: string, options?: object, schema = SCHEMA) {
  return (db: Database) => {
    db.exec(schema)
    const session = options === undefined ? db.createSession() : db.createSession(options)
    db.exec(statements)
    return { changeset: session.changeset(), patchset: session.patchset() }
  }
}

describe('the class', () => {
  it('has the members Node has', () => {
    expect(Object.getOwnPropertyNames(Session.prototype).sort()).toEqual(Object.getOwnPropertyNames(NodeSession.prototype).sort())
    expect(typeof Session.prototype[Symbol.dispose]).toBe('function')
    expect(typeof NodeSession.prototype[Symbol.dispose]).toBe('function')
    expect(Reflect.ownKeys(Session)).toEqual(Reflect.ownKeys(NodeSession))
    expect([Session.name, Session.length]).toEqual([NodeSession.name, NodeSession.length])
    expect([DatabaseSync.prototype.createSession.length, DatabaseSync.prototype.applyChangeset.length]).toEqual([0, 0])
  })

  it('is not constructible: Node\'s error for a construction, a Reflect.construct and a subclass', () => {
    class Mine extends Session {}
    class Theirs extends NodeSession {}
    const attempt = (make: () => unknown): unknown => outcome(make)
    expect(attempt(() => new Session())).toEqual(attempt(() => new NodeSession()))
    expect(attempt(() => Reflect.construct(Session, []))).toEqual(attempt(() => Reflect.construct(NodeSession, [])))
    expect(attempt(() => new Mine())).toEqual(attempt(() => new Theirs()))
    expect(outcome(() => new Session())).toEqual({ error: expect.objectContaining({ code: 'ERR_ILLEGAL_CONSTRUCTOR', message: 'Illegal constructor' }) as unknown })
  })

  it('makes a session of the exported class, whose changeset is a plain Uint8Array', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(SCHEMA)
    const session = db.createSession()
    expect(session).toBeInstanceOf(Session)
    expect(Object.getPrototypeOf(session)).toBe(Session.prototype)
    expect(Object.keys(session)).toEqual([])
    db.exec("insert into t values (1, 'x', 1)")
    expect(Object.getPrototypeOf(session.changeset())).toBe(Uint8Array.prototype)
    expect(Object.getPrototypeOf(session.patchset())).toBe(Uint8Array.prototype)
  })

  it('has the conflict constants Node has', () => {
    for (const name of ['SQLITE_CHANGESET_OMIT', 'SQLITE_CHANGESET_REPLACE', 'SQLITE_CHANGESET_ABORT', 'SQLITE_CHANGESET_DATA', 'SQLITE_CHANGESET_NOTFOUND', 'SQLITE_CHANGESET_CONFLICT', 'SQLITE_CHANGESET_CONSTRAINT', 'SQLITE_CHANGESET_FOREIGN_KEY']) {
      expect(constants[name], name).toBe((nodeConstants as Record<string, number>)[name])
    }
  })
})

describe('the bytes of a changeset and of a patchset', () => {
  same('an insert', recorded("insert into t values (1, 'x', 1.5)"))
  same('several inserts, in several tables', recorded("insert into t values (1, 'x', 1.5), (2, 'y', null); insert into u values (7, 'seven')"))
  same('an update', (db) => {
    db.exec(SCHEMA)
    db.exec("insert into t values (1, 'x', 1), (2, 'y', 2)")
    const session = db.createSession()
    db.exec("update t set c = 99 where a = 1")
    return { changeset: session.changeset(), patchset: session.patchset() }
  })
  same('a delete', (db) => {
    db.exec(SCHEMA)
    db.exec("insert into t values (1, 'x', 1), (2, 'y', 2)")
    const session = db.createSession()
    db.exec('delete from t where a = 2')
    return { changeset: session.changeset(), patchset: session.patchset() }
  })
  same('an insert, an update and a delete together', (db) => {
    db.exec(SCHEMA)
    db.exec("insert into t values (1, 'x', 1), (2, 'y', 2), (3, 'z', 3)")
    const session = db.createSession()
    db.exec("update t set c = 11 where a = 1; delete from t where a = 2; insert into t values (4, 'w', 4)")
    return { changeset: session.changeset(), patchset: session.patchset() }
  })
  same('an update of the primary key is a delete and an insert', (db) => {
    db.exec(SCHEMA)
    db.exec("insert into t values (1, 'x', 1)")
    const session = db.createSession()
    db.exec('update t set a = 10 where a = 1')
    return { changeset: session.changeset(), patchset: session.patchset() }
  })
  same('a table with no primary key records nothing', recorded("insert into np values (1, 2); update np set b = 3"))
  same('an insert and its delete cancel out', recorded("insert into t values (1, 'x', 1); delete from t where a = 1"))
  same('a rollback leaves nothing', recorded("begin; insert into t values (1, 'x', 1); rollback"))
  same('no change at all is empty', recorded(''))
  same('every type of value, with long text, a blob and a 64-bit key', recorded(
    "insert into t values (9223372036854775000, 'héllo \u{1F600}', x'010203'), (-5, 'a', null), (6, '" + 'k'.repeat(300) + "', 1e300), (7, 'e', x''), (8, '', -0.0)"
  ))
  same('a composite primary key', recorded("insert into k values (1, 'a', 10), (1, 'b', 20); update k set v = 30 where p = 1 and q = 'a'", undefined, 'create table k(p, q, v, primary key (p, q))'))
  same('a table named with a space and a quote', recorded('insert into "a b""c" values (1, 2)', undefined, 'create table "a b""c"(a integer primary key, b)'))
  same('a table made after the session', (db) => {
    const session = db.createSession()
    db.exec('create table later(a integer primary key, b); insert into later values (1, 2)')
    return { changeset: session.changeset(), patchset: session.patchset() }
  })
  same('the changes of one table, when named', recorded("insert into t values (1, 'x', 1); insert into u values (1, 2)", { table: 'u' }))
  same('the changes of a table that does not exist', recorded("insert into t values (1, 'x', 1)", { table: 'nope' }))
  same('every table, when the name is empty', recorded("insert into t values (1, 'x', 1); insert into u values (1, 2)", { table: '' }))
  same('an attached database', (db) => {
    db.exec(SCHEMA)
    db.exec("attach ':memory:' as other; create table other.o(a integer primary key, b)")
    const attached = db.createSession({ db: 'other' })
    const main = db.createSession()
    db.exec("insert into other.o values (1, 2); insert into t values (3, 'q', 4)")
    return { attached: attached.changeset(), main: main.changeset() }
  })
  same('a database that does not exist records nothing', recorded("insert into t values (1, 'x', 1)", { db: 'nope' }))
  same('the same session read twice, and again after more changes', (db) => {
    db.exec(SCHEMA)
    const session = db.createSession()
    db.exec("insert into t values (1, 'x', 1)")
    const first = session.changeset()
    const again = session.changeset()
    db.exec("insert into t values (2, 'y', 2)")
    return { first, again, later: session.changeset() }
  })
  same('two sessions on one database each record the changes made while they existed', (db) => {
    db.exec(SCHEMA)
    const early = db.createSession()
    db.exec("insert into t values (1, 'x', 1)")
    const late = db.createSession()
    db.exec("insert into t values (2, 'y', 2)")
    return { early: early.changeset(), late: late.changeset() }
  })
})

describe('createSession', () => {
  const asks = (...args: unknown[]) => (db: Database) => {
    db.exec(SCHEMA)
    return (db as unknown as { createSession (...args: unknown[]): unknown }).createSession(...args)
  }
  same('with no arguments', asks())
  for (const [label, value] of [['null', null], ['a number', 5], ['a string', 'x'], ['undefined', undefined], ['true', true]] as const) {
    same(`options that are ${label}`, asks(value))
  }
  same('options that are an array', asks([]))
  same('options that are a function', asks(() => undefined))
  same('a table that is not a string', asks({ table: 1 }))
  same('a table that is null', asks({ table: null }))
  same('a table that is undefined', asks({ table: undefined }))
  same('a db that is not a string', asks({ db: 1 }))
  same('a db that is null', asks({ db: null }))
  same('a db that is undefined', asks({ db: undefined }))
  same('an empty db name', asks({ db: '' }))
  same('a second argument is ignored', asks({}, 1, 2))
  same('a table or db that the object only inherits is ignored', asks(Object.create({ table: 5, db: 5 })))
  same('a table that is inherited and a string is not the table', (db) => {
    db.exec(SCHEMA)
    const session = db.createSession(Object.create({ table: 'u' }))
    db.exec("insert into t values (1, 'x', 1); insert into u values (1, 1)")
    return session.changeset()
  })
  same('options are read for table, then db', (db) => {
    const seen: string[] = []
    const options = { get table () { seen.push('table'); return 't' }, get db () { seen.push('db'); return 'main' } }
    ;(db as unknown as { createSession (options: object): unknown }).createSession(options)
    return seen
  })
  same('the options are checked before the database is', (db) => {
    db.close()
    return (db as unknown as { createSession (...args: unknown[]): unknown }).createSession({ table: 1 })
  })
  same('on a database that is closed', (db) => {
    db.close()
    return db.createSession()
  })
  same('on a database that was never opened', (db) => db.createSession(), { open: false })
})

describe('closing a session', () => {
  // A session that outlives its database is freed twice by Node before 24.20 once it is collected, which ends the test's
  // process: each is held for as long as that process runs.
  const outlived: unknown[] = []
  const held = <T>(session: T): T => { outlived.push(session); return session }
  const method = (name: 'changeset' | 'patchset' | 'close') => (db: Database) => {
    db.exec(SCHEMA)
    const session = db.createSession()
    session.close()
    return session[name]()
  }
  same('close', (db) => db.createSession().close())
  same('a second close', method('close'))
  same('changeset after close', method('changeset'))
  same('patchset after close', method('patchset'))
  same('dispose closes', (db) => {
    const session = db.createSession()
    session[Symbol.dispose]()
    return outcome(() => session.changeset())
  })
  same('dispose twice does nothing', (db) => {
    const session = db.createSession()
    session[Symbol.dispose]()
    return session[Symbol.dispose]()
  })
  same('the changeset of a session closed with the database', (db) => {
    const session = held(db.createSession())
    db.close()
    return outcome(() => session.changeset())
  })
  same('close after the database closed', (db) => {
    const session = held(db.createSession())
    db.close()
    return session.close()
  })
  same('dispose after the database closed does nothing', (db) => {
    const session = held(db.createSession())
    db.close()
    return session[Symbol.dispose]()
  })
  // Node frees such a session a second time once it is collected, which ends the process: its sessions are closed first.
  it('a database closes with sessions open, and open again afterwards', () => {
    const answers = (db: Database, leavesOpen: boolean) => (): unknown => {
      const sessions = [db.createSession(), db.createSession({ table: 't' })]
      if (!leavesOpen) for (const session of sessions) session.close()
      db.close()
      db.open()
      db.exec(SCHEMA)
      const session = db.createSession()
      db.exec("insert into t values (1, 'x', 1)")
      return session.changeset()
    }
    expect(outcome(answers(new DatabaseSync(':memory:'), true))).toEqual(outcome(answers(new NodeDatabaseSync(':memory:'), false)))
  })
  same('a session closed, then another made', (db) => {
    db.exec(SCHEMA)
    db.createSession().close()
    const session = db.createSession()
    db.exec("insert into t values (1, 'x', 1)")
    return session.changeset()
  })
  same('a closed session records no more', (db) => {
    db.exec(SCHEMA)
    const session = db.createSession()
    const other = db.createSession()
    session.close()
    db.exec("insert into t values (1, 'x', 1)")
    return other.changeset()
  })
  it('the same methods of this module refuse the same way', () => {
    const calls = (proto: typeof Session.prototype) => [proto.changeset, proto.patchset, proto.close, proto[Symbol.dispose]].map((fn) => outcome(() => fn.call({} as never)))
    expect(calls(Session.prototype)).toEqual(calls(NodeSession.prototype as unknown as typeof Session.prototype))
  })
  it('a session nobody references is deleted when it is collected, and the database still closes', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec(SCHEMA)
    for (let i = 0; i < 20; i++) db.createSession()
    await new Promise((resolve) => setTimeout(resolve, 0))
    db.close()
    expect(db.isOpen).toBe(false)
  })
})

describe('applyChangeset arguments', () => {
  const applying = (...args: unknown[]) => (db: Database) => {
    db.exec(SCHEMA)
    return (db as unknown as { applyChangeset (...args: unknown[]): unknown }).applyChangeset(...args)
  }
  const empty = new Uint8Array(0)
  same('an empty changeset applies', applying(empty))
  same('a Buffer is a Uint8Array', applying(Buffer.alloc(0)))
  same('no arguments', applying())
  same('an ArrayBuffer', applying(new ArrayBuffer(0)))
  same('a DataView', applying(new DataView(new ArrayBuffer(0))))
  same('another typed array', applying(new Int8Array(0)))
  same('an array', applying([]))
  same('a string', applying(''))
  same('null', applying(null))
  same('options that are null', applying(empty, null))
  same('options that are a number', applying(empty, 5))
  same('options that are a string', applying(empty, 'x'))
  same('options that are undefined', applying(empty, undefined))
  same('options that are an array', applying(empty, []))
  same('options that are a function', applying(empty, () => undefined))
  same('onConflict that is not a function', applying(empty, { onConflict: 'x' }))
  same('onConflict that is a number', applying(empty, { onConflict: 1 }))
  same('onConflict that is null', applying(empty, { onConflict: null }))
  same('onConflict that is undefined', applying(empty, { onConflict: undefined }))
  same('filter that is not a function', applying(empty, { filter: 'x' }))
  same('filter that is null', applying(empty, { filter: null }))
  same('filter that is undefined: a filter the object has must be a function', applying(empty, { filter: undefined }))
  same('a filter the object only inherits is ignored, even when it is not a function', applying(empty, Object.create({ filter: 5 })))
  same('an onConflict the object only inherits is checked', applying(empty, Object.create({ onConflict: 5 })))
  same('both wrong: onConflict is named first', applying(empty, { filter: 1, onConflict: 1 }))
  same('a bad changeset is named before bad options', applying('x', { onConflict: 1 }))
  same('a bad changeset and bad options, both of the wrong type', applying(1, 1))
  same('a closed database is named before any bad argument', (db) => {
    db.close()
    return (db as unknown as { applyChangeset (...args: unknown[]): unknown }).applyChangeset(1, 1)
  })
  same('a database that is closed', (db) => {
    db.close()
    return db.applyChangeset(empty)
  })
  same('bytes that are not a changeset', applying(new Uint8Array([1, 2, 3])))
  same('a changeset that is a table header and nothing else', applying(new Uint8Array([84, 1, 1, 116, 0])))
  same('the options are read for onConflict, then filter', (db) => {
    const seen: string[] = []
    const options = { get onConflict () { seen.push('onConflict'); return () => 0 }, get filter () { seen.push('filter'); return () => true } }
    db.exec(SCHEMA)
    db.applyChangeset(empty, options)
    return seen
  })
})

/** The changeset of `statements` run against `before` on a source database; the schema is SCHEMA's. */
function change (db: Database, before: string, statements: string): { changeset: Uint8Array, patchset: Uint8Array } {
  const source = twin(db)
  source.exec(before)
  const session = source.createSession()
  source.exec(statements)
  return { changeset: session.changeset(), patchset: session.patchset() }
}

describe('applying a changeset', () => {
  const FILLED = "insert into t values (1, 'x', 10), (2, 'y', 20), (3, 'z', 30)"
  same('inserts, updates and deletes reach a database that holds what they were made against', (db) => {
    const { changeset } = change(db, FILLED, "update t set c = 11 where a = 1; delete from t where a = 2; insert into t values (4, 'w', 40); insert into u values (1, 'one')")
    const target = twin(db)
    target.exec(FILLED)
    return { applied: target.applyChangeset(changeset), t: rows(target), u: rows(target, 'u') }
  })
  same('the changeset of an empty session applies and changes nothing', (db) => {
    const { changeset } = change(db, FILLED, '')
    const target = twin(db)
    target.exec(FILLED)
    return { applied: target.applyChangeset(changeset), t: rows(target) }
  })
  same('a patchset applies as a changeset does', (db) => {
    const { patchset } = change(db, FILLED, "update t set c = 11 where a = 1; delete from t where a = 2; insert into t values (4, 'w', 40)")
    const target = twin(db)
    target.exec(FILLED)
    return { applied: target.applyChangeset(patchset), t: rows(target) }
  })
  same('a Buffer and a view into a larger buffer apply', (db) => {
    const { changeset } = change(db, FILLED, "insert into t values (4, 'w', 40)")
    const wide = new Uint8Array(changeset.length + 20)
    wide.set(changeset, 7)
    const results = [Buffer.from(changeset), wide.subarray(7, 7 + changeset.length)].map((bytes) => {
      const target = twin(db)
      target.exec(FILLED)
      return { applied: target.applyChangeset(bytes), t: rows(target) }
    })
    return results
  })
  same('the changeset is not changed, and applies twice to two databases', (db) => {
    const { changeset } = change(db, FILLED, "insert into t values (4, 'w', 40)")
    const copy = [...changeset]
    const one = twin(db)
    const two = twin(db)
    one.exec(FILLED)
    two.exec(FILLED)
    return { one: one.applyChangeset(changeset), two: two.applyChangeset(changeset), unchanged: [...changeset].join() === copy.join() }
  })
  same('inside a transaction, which stays open', (db) => {
    const { changeset } = change(db, FILLED, "insert into t values (4, 'w', 40)")
    const target = twin(db)
    target.exec(FILLED)
    target.exec('begin')
    return { applied: target.applyChangeset(changeset), open: target.isTransaction, t: rows(target) }
  })
  same('into a database made read-only', (db) => {
    const { changeset } = change(db, FILLED, "insert into t values (4, 'w', 40)")
    const target = twin(db)
    target.exec(FILLED)
    target.exec('pragma query_only = 1')
    return target.applyChangeset(changeset)
  })
  same('a table the target lacks is skipped', (db) => {
    const { changeset } = change(db, FILLED, "insert into t values (4, 'w', 40)")
    const target = new (db.constructor as Maker)(':memory:')
    return { applied: target.applyChangeset(changeset) }
  })
  same('a changeset made from a session of another database name', (db) => {
    db.exec(SCHEMA)
    db.exec("attach ':memory:' as o; create table o.t(a integer primary key, b text unique, c)")
    const session = db.createSession({ db: 'o' })
    db.exec("insert into o.t values (1, 'x', 1)")
    const target = twin(db)
    return { applied: target.applyChangeset(session.changeset()), t: rows(target) }
  })
})

/** Applies the change of `statements` to a target holding `target`, with the handlers given, and reports what every one saw and left behind. */
function conflict (before: string, statements: string, target: string, handlers: { onConflict?: (kind: number) => unknown, filter?: (table: string) => unknown }) {
  return (db: Database) => {
    const { changeset } = change(db, before, statements)
    const database = twin(db)
    database.exec(target)
    const seen: unknown[][] = []
    const options: Record<string, unknown> = {}
    if (handlers.filter !== undefined) options.filter = (table: string) => { seen.push(['filter', table]); return handlers.filter?.(table) }
    if (handlers.onConflict !== undefined) options.onConflict = (kind: number) => { seen.push(['conflict', kind]); return handlers.onConflict?.(kind) }
    const result = outcome(() => database.applyChangeset(changeset, Object.keys(options).length === 0 ? undefined : options))
    return { result, seen, t: rows(database), u: rows(database, 'u') }
  }
}

describe('conflicts', () => {
  const FILLED = "insert into t values (1, 'x', 10), (2, 'y', 20), (3, 'z', 30)"
  const CHANGED = "insert into t values (1, 'x', 99), (2, 'y', 20), (3, 'z', 30)"
  const UPDATE = 'update t set c = 11 where a = 1'
  same('with no handler a conflict aborts and nothing is applied', conflict(FILLED, UPDATE, CHANGED, {}))
  same('data conflict: the row differs from what the change expected', conflict(FILLED, UPDATE, CHANGED, { onConflict: () => constants.SQLITE_CHANGESET_OMIT }))
  same('data conflict resolved by replacing', conflict(FILLED, UPDATE, CHANGED, { onConflict: () => constants.SQLITE_CHANGESET_REPLACE }))
  same('data conflict resolved by aborting', conflict(FILLED, UPDATE, CHANGED, { onConflict: () => constants.SQLITE_CHANGESET_ABORT }))
  same('not found: an update of a row that is not there, omitted', conflict(FILLED, UPDATE, "insert into t values (2, 'y', 20)", { onConflict: () => 0 }))
  same('not found, replaced: SQLite refuses it as misuse', conflict(FILLED, UPDATE, "insert into t values (2, 'y', 20)", { onConflict: () => 1 }))
  same('not found, aborted', conflict(FILLED, UPDATE, "insert into t values (2, 'y', 20)", { onConflict: () => 2 }))
  same('a delete of a row that is not there', conflict(FILLED, 'delete from t where a = 1', "insert into t values (2, 'y', 20)", { onConflict: () => 0 }))
  same('a delete of a row that differs, replaced', conflict(FILLED, 'delete from t where a = 2', "insert into t values (1, 'x', 10), (2, 'y', 77)", { onConflict: () => 1 }))
  same('conflict: an insert of a key that is taken, omitted', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (4, 'q', 0)", { onConflict: () => 0 }))
  same('conflict, replaced', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (4, 'q', 0)", { onConflict: () => 1 }))
  same('conflict, aborted', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (4, 'q', 0)", { onConflict: () => 2 }))
  same('constraint: an insert that breaks a unique column, omitted', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (9, 'w', 0)", { onConflict: () => 0 }))
  same('constraint, replaced: SQLite refuses it as misuse', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (9, 'w', 0)", { onConflict: () => 1 }))
  same('constraint, aborted', conflict(FILLED, "insert into t values (4, 'w', 40)", "insert into t values (9, 'w', 0)", { onConflict: () => 2 }))
  same('the handler is called once for each conflict', conflict(FILLED, "update t set c = c + 1", "insert into t values (1, 'x', 0), (2, 'y', 0), (3, 'z', 0)", { onConflict: () => 0 }))
  same('applying a change twice conflicts on every row', (db) => {
    const { changeset } = change(db, '', "insert into t values (1, 'x', 1), (2, 'y', 2); insert into u values (1, 1)")
    const target = twin(db)
    const seen: number[] = []
    const first = target.applyChangeset(changeset)
    const second = target.applyChangeset(changeset, { onConflict: (kind: number) => { seen.push(kind); return 0 } })
    const third = target.applyChangeset(changeset)
    return { first, second, third, seen }
  })
  for (const [label, value] of [['undefined', undefined], ['null', null], ['true', true], ['a string', 'x'], ['a fraction', 1.5], ['a bigint', 1n], ['an object', {}], ['3', 3], ['-1', -1], ['NaN', Number.NaN], ['2 ** 31', 2 ** 31]] as const) {
    same(`a handler that answers ${label} is refused by SQLite as misuse`, conflict(FILLED, UPDATE, CHANGED, { onConflict: () => value }))
  }
  same('a handler that answers 1.0 answers 1', conflict(FILLED, UPDATE, CHANGED, { onConflict: () => 1.0 }))
  same('a foreign key that fails at the end is a conflict of its own kind', (db) => {
    const schema = 'create table p(a integer primary key); create table c(a integer primary key, p references p(a))'
    const source = twin(db, schema)
    source.exec('pragma foreign_keys = 0; insert into p values (1)')
    const session = source.createSession()
    source.exec('insert into c values (1, 1)')
    const changeset = session.changeset()
    const target = twin(db, schema)
    const seen: number[] = []
    const result = outcome(() => target.applyChangeset(changeset, { onConflict: (kind: number) => { seen.push(kind); return 2 } }))
    return { result, seen, c: rows(target, 'c') }
  })
})

describe('filters', () => {
  const FILLED = "insert into t values (1, 'x', 10), (2, 'y', 20)"
  const CHANGES = "update t set c = 11 where a = 1; insert into u values (1, 'one'); insert into t values (4, 'w', 40)"
  for (const [label, answer] of [['true', true], ['false', false], ['undefined', undefined], ['null', null], ['1', 1], ['0', 0], ['a string', 'no'], ['an empty string', ''], ['an object', {}]] as const) {
    same(`a filter that answers ${label}`, conflict(FILLED, CHANGES, FILLED, { filter: () => answer }))
  }
  same('a filter is called once for each table, with its name', conflict(FILLED, CHANGES, FILLED, { filter: () => true }))
  same('a filter that skips one table', conflict(FILLED, CHANGES, FILLED, { filter: (table) => table === 'u' }))
  same('a filtered table raises no conflict', conflict(FILLED, CHANGES, "insert into t values (1, 'x', 99), (2, 'y', 20)", { filter: (table) => table !== 't', onConflict: () => 2 }))
  same('both handlers, a conflict in the table that is applied', conflict(FILLED, CHANGES, "insert into t values (1, 'x', 99), (2, 'y', 20)", { filter: () => true, onConflict: () => 0 }))
  same('every table skipped leaves the database as it was', conflict(FILLED, CHANGES, FILLED, { filter: () => false }))
})

describe('a callback that throws', () => {
  const FILLED = "insert into t values (1, 'x', 10)"
  const CHANGES = "update t set c = 11 where a = 1; insert into u values (1, 'one')"
  const CHANGED = "insert into t values (1, 'x', 99)"
  class Boom extends Error {}
  same('in a filter: the call throws that error and applies nothing from then on', conflict(FILLED, CHANGES, FILLED, { filter: () => { throw new Boom('in the filter') } }))
  same('in a filter that is not asked again', conflict(FILLED, CHANGES, FILLED, { filter: (table) => { if (table === 'u') throw new Boom('u'); return true } }))
  same('in onConflict: the call throws that error and rolls back', conflict(FILLED, CHANGES, CHANGED, { onConflict: () => { throw new Boom('in the handler') } }))
  same('in onConflict, with a filter that is asked once', conflict(FILLED, CHANGES, CHANGED, { filter: () => true, onConflict: () => { throw new Boom('in the handler') } }))
  same('a value that is not an error', conflict(FILLED, CHANGES, CHANGED, { onConflict: () => { throw 'text' } }))
  it('the error is the very object thrown', () => {
    const { changeset } = (() => {
      const source = new DatabaseSync(':memory:')
      source.exec(SCHEMA)
      source.exec("insert into t values (1, 'x', 10)")
      const session = source.createSession()
      source.exec('update t set c = 11')
      return { changeset: session.changeset() }
    })()
    const target = new DatabaseSync(':memory:')
    target.exec(SCHEMA)
    target.exec("insert into t values (1, 'x', 99)")
    const thrown = new Error('mine')
    let caught: unknown
    try { target.applyChangeset(changeset, { onConflict: () => { throw thrown } }) } catch (error) { caught = error }
    expect(caught).toBe(thrown)
    expect(target.prepare('select c from t').get()).toEqual({ c: 99 })
    // The database is usable afterwards, and a later apply is not poisoned by the error.
    expect(target.applyChangeset(changeset, { onConflict: () => 1 })).toBe(true)
    expect(target.prepare('select c from t').get()).toEqual({ c: 11 })
  })
})

describe('what a callback is called with', () => {
  it('a filter and onConflict each get one argument and no receiver, as Node calls them', () => {
    const calls = (Database: Maker): unknown[] => {
      const source = new Database(':memory:')
      source.exec(SCHEMA)
      source.exec("insert into t values (1, 'x', 1)")
      const session = source.createSession()
      source.exec('update t set c = 2')
      const changeset = session.changeset()
      const target = new Database(':memory:')
      target.exec(SCHEMA)
      target.exec("insert into t values (1, 'x', 9)")
      const seen: unknown[] = []
      target.applyChangeset(changeset, {
        filter: function (...args: unknown[]) { seen.push(['filter', args, this]); return true },
        onConflict: function (...args: unknown[]) { seen.push(['conflict', args, this]); return 0 }
      })
      return seen
    }
    expect(calls(DatabaseSync as unknown as Maker)).toEqual(calls(NodeDatabaseSync as unknown as Maker))
  })

  it('the database cannot be closed from inside a handler, and the apply goes on', () => {
    const source = new DatabaseSync(':memory:')
    source.exec(SCHEMA)
    const session = source.createSession()
    source.exec("insert into t values (1, 'x', 1)")
    const changeset = session.changeset()
    const target = new DatabaseSync(':memory:')
    target.exec(SCHEMA)
    target.exec("insert into t values (1, 'q', 9)")
    let closing: unknown
    expect(target.applyChangeset(changeset, { onConflict: () => { try { target.close() } catch (error) { closing = error } return 1 } })).toBe(true)
    expect(closing).toMatchObject({ code: 'ERR_INVALID_STATE' })
    expect(target.isOpen).toBe(true)
    expect(target.prepare('select b from t').get()).toEqual({ b: 'x' })
  })

  it('the database can be read from inside a handler', () => {
    const source = new DatabaseSync(':memory:')
    source.exec(SCHEMA)
    const session = source.createSession()
    source.exec("insert into t values (1, 'x', 1)")
    const changeset = session.changeset()
    const target = new DatabaseSync(':memory:')
    target.exec(SCHEMA)
    target.exec("insert into t values (1, 'q', 9)")
    let seen: unknown
    target.applyChangeset(changeset, { onConflict: () => { seen = target.prepare('select b from t').get(); return 0 } })
    expect(seen).toEqual({ b: 'q' })
  })
})

describe('on a database in a file', () => {
  it('records and applies as one in memory does, and closes with its sessions open', () => {
    const fs = createMemorySyncFs()
    fs.install()
    try {
      const statements = "insert into t values (1, 'x', 1.5), (2, 'y', null); update t set c = 3 where a = 1"
      const memory = new DatabaseSync(':memory:')
      memory.exec(SCHEMA)
      const inMemory = memory.createSession()
      memory.exec(statements)
      const onDisk = new DatabaseSync('/orivon/app/data/session.db')
      onDisk.exec(SCHEMA)
      const session = onDisk.createSession()
      onDisk.exec(statements)
      expect(session.changeset()).toEqual(inMemory.changeset())
      expect(session.patchset()).toEqual(inMemory.patchset())
      const target = new DatabaseSync('/orivon/app/data/target.db')
      target.exec(SCHEMA)
      expect(target.applyChangeset(session.changeset())).toBe(true)
      expect(rows(target)).toEqual(rows(memory))
      target.createSession()
      target.close()
      onDisk.close()
      const reopened = new DatabaseSync('/orivon/app/data/target.db')
      expect(rows(reopened)).toEqual(rows(memory))
    } finally {
      fs.uninstall()
    }
  })
})
