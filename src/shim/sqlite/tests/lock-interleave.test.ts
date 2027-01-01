// Every place where one realm can be overtaken by another. Two realms (each a
// thread or a page that holds its database whole) share one disk in memory;
// while one runs an operation, the other runs a whole one just before the
// k-th file call of the first, for every k. In the second part the first one
// was asleep for a minute at that call, so the other took its lock for a dead
// one's; in the third it died there. Whatever k is, each commit that was
// acknowledged is there at the end, no snapshot is torn, and the only error is
// "database is locked".

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncOrivonFs } from '../../fs/sync-orivon.js'
import { createMemorySyncFs, type MemorySyncFs } from './support/memory-sync-fs.js'

vi.setConfig({ testTimeout: 240_000 })

const SYNCHRONOUS = Symbol.for('orivon.synchronous')
const DEADLINE = Symbol.for('orivon.shim.call-deadline')
const TOKEN = Symbol.for('orivon.shim.realm-token')
const DB = 'shared.sqlite3'
const SCHEMA = 'create table t (id integer primary key, body text); create table counter (total integer); insert into counter values (0)'
const ASLEEP_MS = 60_000
const wasm = readFileSync(createRequire(import.meta.url).resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'))

type Kind = 'thread' | 'page'
type Database = InstanceType<typeof import('../database.js').DatabaseSync>
type Work = (realm: Realm) => void

const [date, clock] = [Date.now.bind(Date), performance.now.bind(performance)]
let disk: MemorySyncFs
let skew = 0
let running: Realm | undefined
let atCall: (realm: Realm) => void = () => {}
/** What was acknowledged, and what may have been committed by a transaction that failed. */
let committed = 0
let unsure = 0

/** One realm: its own copy of the modules and of the engine. */
class Realm {
  db: Database | undefined
  dead = false
  /** The realm's own name, which its modules keep on its global. */
  token: unknown
  constructor (readonly kind: Kind, readonly DatabaseSync: typeof import('../database.js').DatabaseSync, public orivon: object) {}

  /** Runs `work` as this realm: its file calls are its own kind's. */
  run<T> (work: () => T): T {
    const { orivon, [DEADLINE]: deadline, [TOKEN]: token } = globalThis as Record<PropertyKey, unknown>
    const outer = running
    running = this
    Object.assign(globalThis, { orivon: this.orivon, [DEADLINE]: undefined, [TOKEN]: this.token })
    try {
      return work()
    } finally {
      running = outer
      this.token = (globalThis as Record<symbol, unknown>)[TOKEN]
      Object.assign(globalThis, { orivon, [DEADLINE]: deadline, [TOKEN]: token })
    }
  }

  open (): Database { return this.db ??= this.run(() => new this.DatabaseSync(DB)) }
  close (): void {
    const db = this.db
    this.db = undefined
    this.run(() => { try { db?.close() } catch { /* its lock was taken */ } })
  }

  /** The engine of a realm that died, for another one: what the dead one held is let go of on a disk nobody reads. */
  buried (): this {
    const own = this.orivon
    this.orivon = twinOf(this.kind, createMemorySyncFs())
    this.dead = false
    this.close()
    this.orivon = own
    return this
  }
}

/** The page's calls: by path only, and a whole-file write empties the file before it fills it. */
function pageTwin (fs: SyncOrivonFs): Partial<SyncOrivonFs> {
  const { stat, mkdir, readdir, rm, rename } = fs
  return {
    stat, mkdir, readdir, rm, rename,
    readFile: (path) => { const { size } = stat(path); return fs.open!(path, 'r').read({ position: 0, length: size }) },
    writeFile: (path, data) => {
      try { stat(path) } catch { fs.writeFile(path, new Uint8Array(0)) }
      const file = fs.open!(path, 'r+')
      file.truncate(0)
      file.write({ position: 0, data })
    }
  }
}

function twinOf (kind: Kind, on: MemorySyncFs): object {
  const fs = on.orivonFs as unknown as SyncOrivonFs
  return { [SYNCHRONOUS]: { fs: kind === 'thread' ? fs : pageTwin(fs) } }
}

async function realm (kind: Kind): Promise<Realm> {
  vi.resetModules()
  const { loadSqliteEngine } = await import('../engine.js')
  await loadSqliteEngine({ wasmBinary: wasm })
  const { lockTiming } = await import('../lock-timing.js')
  // The other realm runs nothing while this one waits.
  lockTiming.graceMs = 0
  const { DatabaseSync } = await import('../database.js')
  // SQLite says "disk I/O error" for whatever a lock threw: what it was is kept for the message.
  const { DatabaseFile } = await import('../database-file.js')
  for (const name of ['lock', 'unlock'] as const) {
    const own = DatabaseFile.prototype[name] as (...args: unknown[]) => unknown
    DatabaseFile.prototype[name] = function (this: unknown, ...args: unknown[]): never {
      try { return own.apply(this, args) as never } catch (error) { why = error; throw error }
    }
  }
  return new Realm(kind, DatabaseSync, twinOf(kind, disk))
}

beforeEach(() => {
  disk = createMemorySyncFs()
  disk.hook = () => {
    const caller = running
    if (caller === undefined) return
    if (caller.dead) throw new Error('killed')
    atCall(caller)
    if (caller.dead) throw new Error('killed')
    // The end that carries a call out refuses one that comes late (worker/call-deadline.ts).
    const before = (globalThis as Record<symbol, number | undefined>)[DEADLINE]
    if (before !== undefined && Date.now() > before) throw Object.assign(new Error('too late'), { name: 'OrivonError', code: 'timeout', platformCode: 'ETIMEDOUT' })
  }
  // Not spies: those keep a record of every call, and there are millions.
  Date.now = () => date() + skew
  performance.now = () => clock() + skew
  committed = unsure = 0
})
afterEach(() => {
  atCall = () => {}
  Date.now = date
  performance.now = clock
  delete (globalThis as { orivon?: unknown }).orivon
})

let allowed: readonly number[] = [5]
/** What a lock last threw. */
let why: unknown
const refused = (error: unknown): void => {
  const { errcode, message } = error as { errcode?: number, message: string }
  if (!allowed.includes((errcode ?? 0) & 0xff)) throw new Error(`${message} (${String(errcode)}), a lock threw: ${String((why as Error | undefined)?.stack)}`, { cause: error })
}

function transaction (db: Database, before: string): void {
  let asked = false
  try {
    db.exec(before)
    db.exec("insert into t (body) values (hex(zeroblob(3000))); update counter set total = total + 1")
    // From here a failure does not say whether the commit is there.
    asked = true
    unsure++
    db.exec('commit')
    unsure--
    committed++
  } catch (error) {
    if (db.isTransaction) try { db.exec('rollback') } catch { /* its lock was taken */ }
    if ((error as { errcode?: number }).errcode === 5 && asked) unsure--
    refused(error)
  }
}

const SNAPSHOT = 'select (select count(*) from t) as n, (select total from counter) as total'
function snapshot (db: Database): { n: number, total: number } | undefined {
  try {
    return db.prepare(SNAPSHOT).get() as { n: number, total: number }
  } catch (error) {
    refused(error)
    return undefined
  }
}

const copyBack = (realm: Realm, how: string): void => {
  const db = realm.open()
  try { realm.run(() => { db.prepare(`pragma wal_checkpoint(${how})`).get() }) } catch (error) { refused(error) }
}

const WORK: Record<string, Work> = {
  write: (realm) => { const db = realm.open(); realm.run(() => { transaction(db, 'begin immediate') }) },
  'read, then write': (realm) => { const db = realm.open(); realm.run(() => { transaction(db, 'begin; select * from t') }) },
  read: (realm) => {
    const found = realm.run(() => snapshot(realm.open()))
    if (found !== undefined) expect(found.n).toBe(found.total)
  },
  'open, write and close': (realm) => { realm.close(); WORK['write']!(realm); realm.close() },
  close: (realm) => { realm.close() },
  // The answer says whether it could, which is no error.
  checkpoint: (realm) => { copyBack(realm, 'passive') },
  'checkpoint and restart': (realm) => { copyBack(realm, 'restart') },
  'checkpoint and truncate': (realm) => { copyBack(realm, 'truncate') }
}

const whole = (realm: Realm, where: string): void => {
  allowed = []
  const found = realm.run(() => ({ ...snapshot(realm.open()), ...(realm.open().prepare('pragma integrity_check').get() as object) })) as { n: number, total: number, integrity_check: string }
  expect({ where, sound: found.integrity_check, torn: found.n - found.total }).toEqual({ where, sound: 'ok', torn: 0 })
  expect({ where, lost: Math.max(committed - found.n, 0), unknown: Math.max(found.n - committed - unsure, 0) }).toEqual({ where, lost: 0, unknown: 0 })
  committed = found.n
  unsure = 0
}

/** Starts the count again: a page without the helper holds a database of 2 MiB at most. */
const emptied = (realm: Realm): void => {
  try { realm.run(() => { realm.open().exec('delete from t; update counter set total = 0') }) } catch (e) { throw new Error(`${String((e as Error).message)} after ${disk.calls.slice(-60).join(' ')}`) }
  committed = unsure = 0
}

const KINDS: ReadonlyArray<[Kind, Kind]> = [['thread', 'thread'], ['page', 'thread'], ['thread', 'page'], ['page', 'page']]
/** A page that holds its database whole keeps no write-ahead log. */
const PAIRS: ReadonlyArray<[Kind, Kind, string]> = [...KINDS.map(([a, b]): [Kind, Kind, string] => [a, b, 'a journal']), ['thread', 'thread', 'a write-ahead log']]
const COPIES = ['checkpoint', 'checkpoint and restart', 'checkpoint and truncate']
const FIRST = ['write', 'read, then write', 'read', 'open, write and close', 'close']
const SECOND = ['write', 'read', 'open, write and close']
const ofBoth = (mode: string, work: string[]): string[] => mode === 'a journal' ? work : [...work, ...COPIES]
const schemaIn = (mode: string): string => mode === 'a journal' ? SCHEMA : `pragma journal_mode = wal; ${SCHEMA}`

/** Runs `first` in `a`, and `overtake` before its k-th call, for each k until `first` makes fewer. */
function atEveryCall (prepare: () => void, a: () => Realm, first: string, overtake: () => void, check: (where: string) => void): number {
  for (let k = 0; ; k++) {
    if (k > 500) throw new Error(`${first} makes no end of calls: ${disk.calls.slice(-60).join(' ')}`)
    disk.calls.length = 0
    allowed = [5]
    prepare()
    let calls = 0
    let done = false
    let failed: unknown
    atCall = (caller) => {
      if (done || caller !== a() || calls++ < k) return
      done = true
      // Thrown here, it would be the failure of the file call it stands before.
      try { overtake() } catch (error) { failed = error }
    }
    WORK[first]!(a())
    atCall = () => {}
    if (failed !== undefined) throw new Error(`${first}, overtaken at call ${String(k)}`, { cause: failed })
    check(`${first}, overtaken at call ${String(k)}`)
    if (!done) return k
  }
}

/** Keeps a log short, which grows by each write here: every other time it is left with frames that are copied already. */
let rounds = 0
const trimmed = (mode: string, realm: Realm): void => {
  if (mode === 'a journal' || ++rounds % 5 !== 0) return
  copyBack(realm, rounds % 2 === 0 ? 'truncate' : 'passive')
  WORK['write']!(realm)
}

const attempt = (realm: Realm, sql: string): unknown => realm.run(() => {
  try {
    realm.open().exec(sql)
    return 'done'
  } catch (error) {
    const { message, errcode } = error as { message: string, errcode?: number }
    return { message, errcode }
  }
})
const LOCKED = { message: 'database is locked', errcode: 5 }

describe.each(KINDS)('a %s beside a %s', (one, two) => {
  it('a transaction begun in one keeps a write of the other out, and a rollback leaves nothing of it', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    expect(attempt(a, SCHEMA)).toBe('done')
    expect(attempt(a, "begin; insert into t (body) values ('a')")).toBe('done')
    expect(attempt(b, "insert into t (body) values ('b')")).toEqual(LOCKED)
    expect(b.run(() => b.open().prepare('select count(*) as n from t').get())).toEqual({ n: 0 })
    expect(attempt(a, 'rollback')).toBe('done')
    expect(attempt(b, "insert into t (body) values ('b')")).toBe('done')
    expect(a.run(() => a.open().prepare('select body from t').all())).toEqual([{ body: 'b' }])
  })

  it('two copies of the module in one realm, as two bundles of a page have, keep each other out', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    a.token = b.token = 'the same realm'
    expect(attempt(a, SCHEMA)).toBe('done')
    expect(attempt(a, "begin; insert into t (body) values ('a')")).toBe('done')
    expect(attempt(b, "insert into t (body) values ('b')")).toEqual(LOCKED)
    expect(attempt(a, 'commit')).toBe('done')
    expect(attempt(b, "insert into t (body) values ('b')")).toBe('done')
  })

  it('a read finds its answer when the other rolls back before any file call of it', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    expect(attempt(a, `${SCHEMA}; insert into t (body) values ('a')`)).toBe('done')
    for (let k = 0, over = false; !over; k++) {
      expect(attempt(b, "begin immediate; insert into t (body) values ('b')")).toBe('done')
      let calls = 0
      atCall = (caller) => { if (caller === a && calls++ === k) attempt(b, 'rollback') }
      // The journal it saw is gone when it goes to play it back.
      expect({ k, read: attempt(a, 'select * from t') }).toEqual({ k, read: 'done' })
      atCall = () => {}
      over = calls <= k
      attempt(b, 'rollback')
      expect(a.run(() => a.open().prepare('select body from t').all())).toEqual([{ body: 'a' }])
    }
  })
})

it('a page that holds the database whole is told by name when another realm has made it larger than it can hold', async () => {
  const [page, thread] = [await realm('page'), await realm('thread')]
  expect(attempt(page, SCHEMA)).toBe('done')
  expect(attempt(thread, 'insert into t (body) values (hex(zeroblob(1200000)))')).toBe('done')
  for (const sql of ['select * from t', "insert into t (body) values ('p')"]) expect((attempt(page, sql) as { message: string }).message).toContain('is over 2 MiB and the page\'s synchronous helper is not running')
  expect(attempt(thread, 'delete from t; vacuum')).toBe('done')
  expect(attempt(page, "insert into t (body) values ('p')")).toBe('done')
  expect(thread.run(() => thread.open().prepare('select body from t').all())).toEqual([{ body: 'p' }])
})

/** The rows' texts in one string, or the error. */
const bodies = (realm: Realm): unknown => realm.run(() => {
  try {
    return (realm.open().prepare("select group_concat(body, '') as all_of_it from (select body from t order by id)").get() as { all_of_it: string }).all_of_it
  } catch (error) {
    const { message, errcode } = error as { message: string, errcode?: number }
    return { message, errcode }
  }
})
const add = (realm: Realm, body: string): unknown => attempt(realm, `insert into t (body) values ('${body}')`)
/** What `PRAGMA wal_checkpoint` answers: whether something kept it from finishing. */
const checkpoint = (realm: Realm, how: string): unknown => realm.run(() => (realm.open().prepare(`pragma wal_checkpoint(${how})`).get() as { busy: number }).busy)

/** What two connections are asked in turn, the second one's statements marked. */
const IN_TURN = [
  [1, SCHEMA], [0, 'pragma journal_mode = wal'], [1, 'pragma journal_mode'], [0, "insert into t (body) values ('a')"], [1, 'select * from t'],
  [1, "insert into t (body) values ('b')"], [0, 'select * from t'],
  // A reader keeps what it reads, and its write comes too late.
  [1, 'begin'], [1, 'select * from t'], [0, "insert into t (body) values ('c')"], [1, 'select * from t'],
  [0, 'pragma wal_checkpoint(truncate)'], [0, 'pragma wal_checkpoint(restart)'], [1, "insert into t (body) values ('late')"], [1, 'commit'], [1, 'select * from t'],
  // One writer at a time, beside readers.
  [0, 'begin immediate'], [0, "insert into t (body) values ('d')"], [1, 'select * from t'], [1, 'begin immediate'], [1, "insert into t (body) values ('e')"], [1, 'pragma wal_checkpoint'],
  [0, 'commit'], [1, 'select * from t'], [1, 'begin; delete from t; rollback'], [0, 'select * from t'],
  [0, 'pragma wal_checkpoint(truncate)'], [1, 'pragma wal_checkpoint(full)'], [1, "insert into t (body) values ('f')"], [0, 'select * from t'],
  [0, 'pragma journal_mode = delete'], [1, 'pragma journal_mode'], [0, 'vacuum'], [1, 'select count(*) as n from t']
] as const
type Sql = Pick<Database, 'exec' | 'prepare'>
const answers = (ask: (which: 0 | 1, work: (db: Sql) => unknown) => unknown): unknown[] => IN_TURN.map(([which, sql]) => ask(which, (db) => {
  try {
    // How much of the log a checkpoint could copy is not compared: a realm copies nothing while another reads or writes.
    if (sql.startsWith('pragma wal_checkpoint')) return { sql, answered: db.prepare(sql).all().length }
    if (/^(?:select|pragma)/.test(sql)) return { sql, rows: db.prepare(sql).all() }
    db.exec(sql)
    return { sql }
  } catch (error) {
    const { message, errcode } = error as { message: string, errcode?: number }
    return { sql, message, errcode }
  }
}))

/** A thread killed with a write transaction open, whose mark is old by now: `prepared` is a realm that can be used again for it. */
async function deadWriter (prepared: Realm | undefined): Promise<Realm | undefined> {
  if (prepared === undefined) return undefined
  expect(attempt(prepared, "begin immediate; insert into t (body) values ('lost')")).toBe('done')
  prepared.dead = true
  skew += ASLEEP_MS
  return prepared
}

describe('a write-ahead log set by one realm', () => {
  it('gives two realms the rows and the errors that two connections have in Node', async () => {
    const [a, b] = [await realm('thread'), await realm('thread')]
    const scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-wal-'))
    const [first, second] = [new NodeDatabaseSync(join(scratch, DB)), new NodeDatabaseSync(join(scratch, DB))]
    try {
      const mine = answers((which, work) => { const own = which === 0 ? a : b; return own.run(() => work(own.open())) })
      expect(JSON.parse(JSON.stringify(mine))).toEqual(JSON.parse(JSON.stringify(answers((which, work) => work((which === 0 ? first : second) as unknown as Sql)))))
    } finally {
      first.close()
      second.close()
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  const both = async (): Promise<[Realm, Realm]> => {
    const [a, b] = [await realm('thread'), await realm('thread')]
    expect(attempt(b, SCHEMA)).toBe('done')
    expect(attempt(a, "pragma journal_mode = wal; insert into t (body) values ('a')")).toBe('done')
    return [a, b]
  }

  it('is read and written by the other, which had the database open before', async () => {
    const [a, b] = await both()
    expect(bodies(b)).toBe('a')
    expect(add(b, 'b')).toBe('done')
    expect(bodies(a)).toBe('ab')
    expect(add(a, 'c')).toBe('done')
    expect(add(b, 'd')).toBe('done')
    expect([bodies(a), bodies(b)]).toEqual(['abcd', 'abcd'])
    a.close()
    expect(add(b, 'e')).toBe('done')
    expect(bodies(a)).toBe('abcde')
    a.close()
    b.close()
    expect([...disk.files.keys()]).toEqual([DB])
    // As beside another process: the mode is changed by the only connection.
    expect([bodies(a), bodies(b)]).toEqual(['abcde', 'abcde'])
    expect(attempt(a, 'pragma journal_mode = delete')).toEqual(LOCKED)
    b.close()
    expect(attempt(a, 'pragma journal_mode = delete')).toBe('done')
    expect(attempt(b, "pragma journal_mode = wal; insert into t (body) values ('f')")).toBe('done')
    expect([bodies(a), bodies(b)]).toEqual(['abcdef', 'abcdef'])
  })

  it('is out of reach of a page that holds the database whole, until the journal mode is another', async () => {
    const [a, b] = await both()
    const page = await realm('page')
    for (const refused of [bodies(page), add(page, 'p')] as Array<{ message: string }>) expect(refused.message).toContain('is in write-ahead log mode and the page\'s synchronous helper is not running')
    expect(add(a, 'b')).toBe('done')
    page.close()
    b.close()
    expect(attempt(a, 'pragma journal_mode = delete')).toBe('done')
    expect([bodies(page), add(page, 'p'), bodies(a)]).toEqual(['ab', 'done', 'abp'])
  })

  it('keeps what a transaction reads while the other commits, and a checkpoint gives up with no error', async () => {
    const [a, b] = await both()
    expect(attempt(b, 'begin; select * from t')).toBe('done')
    for (let i = 0; i < 40; i++) expect(add(a, 'x')).toBe('done')
    expect(bodies(b)).toBe('a')
    for (const how of ['passive', 'full', 'restart', 'truncate']) expect({ how, busy: checkpoint(a, how) }).toEqual({ how, busy: how === 'passive' ? 0 : 1 })
    expect(add(a, 'y')).toBe('done')
    // As in one realm: what it read is not the last any more.
    expect(add(b, 'z')).toEqual({ message: 'database is locked', errcode: 517 })
    expect([bodies(b), attempt(b, 'commit')]).toEqual(['a', 'done'])
    expect(checkpoint(a, 'truncate')).toBe(0)
    expect(bodies(b)).toBe(`a${'x'.repeat(40)}y`)
  })

  it('is started again by a long transaction beside readers', async () => {
    const [a, b] = await both()
    // Copied into the database, and left where it is: nobody else had it open.
    expect(checkpoint(a, 'passive')).toBe(0)
    expect(bodies(b)).toBe('a')
    expect(attempt(a, "begin immediate; insert into t (body) values ('b')")).toBe('done')
    expect(bodies(b)).toBe('a')
    expect(attempt(a, 'rollback')).toBe('done')
    expect([bodies(b), add(b, 'c'), bodies(a), add(a, 'd'), bodies(b)]).toEqual(['a', 'done', 'ac', 'done', 'acd'])
  })

  // `restart` leaves SQLite's index as it was, all of it copied: the next writer starts the log again, unless somebody reads.
  it.each(['passive', 'full', 'restart', 'truncate'])('keeps the commit made beside a reader after wal_checkpoint(%s)', async (how) => {
    const [a, b] = await both()
    expect(checkpoint(a, how)).toBe(0)
    expect(attempt(b, 'begin; select * from t')).toBe('done')
    expect(add(a, 'b')).toBe('done')
    expect([bodies(a), bodies(b), attempt(b, 'commit')]).toEqual(['ab', 'a', 'done'])
    expect([bodies(b), add(b, 'c'), bodies(a), add(a, 'd'), bodies(b)]).toEqual(['ab', 'done', 'abc', 'done', 'abcd'])
  })

  it.each(['its writer', 'its checkpointer'])('keeps the commit made beside a reader after %s emptied it and was told it had failed', async (who) => {
    const [a, b] = await both()
    if (who === 'its writer') expect(checkpoint(a, 'full')).toBe(0)
    expect(bodies(b)).toBe('a')
    const [served, log] = [disk.hook, disk.files.get(`${DB}-wal`)!]
    // A checkpoint cuts the database to its size first.
    let before = who === 'its writer' ? 0 : 1
    disk.hook = (call) => {
      served(call)
      if (call !== 'truncate' || before-- !== 0) return
      log.length = 0
      throw Object.assign(new Error('no answer'), { name: 'OrivonError', code: 'timeout', platformCode: 'ETIMEDOUT' })
    }
    if (who === 'its writer') expect(add(a, 'x')).toMatchObject({ message: 'disk I/O error' })
    else expect(checkpoint(a, 'passive')).toBe(0)
    expect(before).toBeLessThan(0)
    expect(attempt(b, 'begin; select * from t')).toBe('done')
    expect(add(a, 'b')).toBe('done')
    expect([bodies(a), bodies(b), attempt(b, 'commit'), bodies(b)]).toEqual(['ab', 'a', 'done', 'ab'])
  })

  it('is written at once after a writer that was killed, by one that sets a timeout', async () => {
    const [a, b] = await both()
    expect(bodies(b)).toBe('a')
    expect(attempt(b, 'pragma busy_timeout = 1000')).toBe('done')
    await deadWriter(a)
    expect([add(b, 'b'), bodies(b)]).toEqual(['done', 'ab'])
    a.buried()
  })

  it('is one log for two connections of a realm beside another realm', async () => {
    const [a, b] = await both()
    const second = Object.assign(new Realm('thread', a.DatabaseSync, a.orivon), { token: a.token })
    const all = [a, b, second]
    let sum = 'a'
    for (let round = 0; round < 60; round++) {
      const body = String.fromCharCode(98 + round % 24)
      expect(add(all[round % 3]!, body)).toBe('done')
      sum += body
      expect({ round, read: all.map(bodies) }).toEqual({ round, read: [sum, sum, sum] })
      if (round % 7 === 6) expect(checkpoint(all[round % 2]!, ['passive', 'full', 'restart', 'truncate'][round % 4]!)).toBe(0)
    }
    // One of them reading keeps the log for all.
    expect(attempt(second, 'begin; select * from t')).toBe('done')
    expect([add(b, 'x'), add(a, 'y'), checkpoint(b, 'truncate'), checkpoint(a, 'truncate')]).toEqual(['done', 'done', 1, 1])
    expect([bodies(second), attempt(second, 'commit'), checkpoint(b, 'truncate')]).toEqual([sum, 'done', 0])
    expect(all.map(bodies)).toEqual([`${sum}xy`, `${sum}xy`, `${sum}xy`])
    for (const each of all) each.close()
    expect([...disk.files.keys()]).toEqual([DB])
  })

  it('is written again after a commit cut short, which nobody reads', async () => {
    const [a, b] = await both()
    expect(add(a, 'b')).toBe('done')
    const log = disk.files.get(`${DB}-wal`)!
    const before = log.length
    expect(add(a, 'torn')).toBe('done')
    // Killed before the end of its page was in the file.
    a.dead = true
    log.length = before + 4000
    skew += ASLEEP_MS
    expect(bodies(b)).toBe('ab')
    const c = await realm('thread')
    expect(add(b, 'c')).toBe('done')
    expect([bodies(b), bodies(c)]).toEqual(['abc', 'abc'])
    expect(checkpoint(c, 'truncate')).toBe(0)
    expect(add(c, 'd')).toBe('done')
    expect([bodies(b), bodies(c)]).toEqual(['abcd', 'abcd'])
    a.buried()
  })

  it.each(['begin; select * from t', "begin immediate; insert into t (body) values ('lost')"])('started again while the other slept after "%s" is not written by it', async (begun) => {
    const [a, b] = await both()
    expect(bodies(b)).toBe('a')
    expect(attempt(a, begun)).toBe('done')
    expect(checkpoint(b, 'truncate')).toBe(1)
    skew += ASLEEP_MS
    expect(checkpoint(b, 'truncate')).toBe(0)
    expect(add(b, 'b')).toBe('done')
    const before = disk.contents(`${DB}-wal`)
    expect(attempt(a, "insert into t (body) values ('late'); commit")).toMatchObject({ message: 'disk I/O error' })
    expect(disk.contents(`${DB}-wal`)).toEqual(before)
    a.close()
    expect([bodies(b), bodies(a)]).toEqual(['ab', 'ab'])
    expect(add(a, 'c')).toBe('done')
    expect(bodies(b)).toBe('abc')
  })
})

describe.each([['thread', 'a journal'], ['page', 'a journal'], ['thread', 'a write-ahead log']] as const)('a %s whose file calls take long, with %s', (two, mode) => {
  // Longer than a dead realm's mark may take to be moved, shorter than a lock is held without a sign of life.
  it.each([['a writer that was killed', true], ['nobody', false]] as const)('is told "database is locked" at most, after %s', async (_name, killed) => {
    const LATE_MS = 6000
    const setup = await realm('thread')
    expect(attempt(setup, schemaIn(mode))).toBe('done')
    let sum = ''
    const b = await realm(two)
    const answers = new Set<string>()
    for (let k = 0; ; k++) {
      const dying = await deadWriter(killed ? setup : undefined)
      let calls = 0
      atCall = (caller) => { if (caller === b && calls++ === k) skew += LATE_MS }
      const answer = add(b, 'b')
      atCall = () => {}
      const reached = calls > k
      answers.add(JSON.stringify(answer))
      if (answer === 'done') sum += 'b'
      expect({ k, answer: answer === 'done' ? LOCKED : answer }).toMatchObject({ k, answer: { message: 'database is locked' } })
      skew += ASLEEP_MS
      // In write-ahead mode the first write after a dead writer reads the log again, and is told so once: `timeout` tries again by itself.
      const told = mode === 'a write-ahead log' && killed ? add(b, 'c') : LOCKED
      if (told !== 'done') expect(told).toEqual(LOCKED)
      expect({ k, then: told === 'done' ? told : add(b, 'c'), read: bodies(b) }).toEqual({ k, then: 'done', read: sum += 'c' })
      b.close()
      dying?.buried()
      if (!reached) break
    }
    // Late or not, the first write is that one.
    expect(answers.has('"done"')).toBe(!(killed && mode === 'a write-ahead log'))
  })
})

describe.each(PAIRS)('a %s overtaken by a %s, with %s', (one, two, mode) => {
  it('at any file call, loses nothing and tears nothing', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    a.run(() => { a.open().exec(schemaIn(mode)) })
    for (const first of ofBoth(mode, FIRST)) {
      for (const second of ofBoth(mode, SECOND)) {
        const calls = atEveryCall(() => { a.open(); b.open(); trimmed(mode, b) }, () => a, first, () => { WORK[second]!(b) }, (where) => {
          whole(b, `${where} by ${second}`)
          whole(a, `${where} by ${second}`)
        })
        expect(calls).toBeGreaterThan(first === 'close' ? 0 : mode === 'a journal' ? 3 : 1)
        emptied(b)
      }
    }
    a.close()
    b.close()
    expect([...disk.files.keys()]).toEqual([DB])
  })

  it('asleep for a minute at any file call, writes nothing of what it had begun', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    a.run(() => { a.open().exec(schemaIn(mode)) })
    for (const first of ofBoth(mode, FIRST)) {
      for (const second of ofBoth(mode, SECOND)) {
        atEveryCall(() => { a.open(); b.open(); trimmed(mode, b); WORK['read']!(a) }, () => a, first, () => {
          skew += ASLEEP_MS
          const own = allowed
          allowed = [5]
          WORK[second]!(b)
          // The one that slept may find its lock gone, which is an I/O error.
          allowed = [...own, 10]
        }, (where) => {
          // A connection whose lock was taken is opened again, as after any I/O error.
          a.close()
          whole(b, `${where} by ${second}, asleep`)
          whole(a, `${where} by ${second}, asleep`)
        })
        emptied(b)
      }
    }
  })

  it('killed at any file call, leaves what was committed', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    b.run(() => { b.open().exec(schemaIn(mode)) })
    for (const first of ofBoth(mode, ['write', 'open, write and close'])) {
      for (let k = 0, over = false; !over; k++) {
        if (k > 500) throw new Error(`${first} makes no end of calls`)
        disk.calls.length = 0
        allowed = [5]
        WORK['read']!(a)
        let calls = 0
        atCall = (caller) => { if (caller === a && calls++ === k) a.dead = true }
        allowed = [5, 0, 1, 10, 14]
        try { WORK[first]!(a) } catch { /* the engine of a dead realm answers nothing that counts */ }
        atCall = () => {}
        over = !a.dead
        a.dead = true
        skew += ASLEEP_MS
        whole(b, `${first}, killed at call ${String(k)}`)
        if (mode !== 'a journal') {
          // It reads the log again once it has the dead writer's lock: what it read before may not be all of it, and SQLite says "busy", once.
          allowed = [5]
          WORK['write']!(b)
          allowed = []
        }
        WORK['write']!(b)
        whole(b, `${first}, killed at call ${String(k)}, then a write`)
        a.buried()
        emptied(b)
      }
    }
  })
})

describe('a reader that waits for a writer', () => {
  it('is no reader to that writer: its mark is down from its second look on', async () => {
    const [writer, reader, waiting] = [await realm('thread'), await realm('thread'), await realm('thread')]
    writer.run(() => { writer.open().exec(SCHEMA) })
    reader.run(() => { reader.open().exec('begin'); reader.open().prepare(SNAPSHOT).get() })
    writer.run(() => { writer.open().exec("begin immediate; insert into t (body) values ('x')") })
    expect(() => { writer.run(() => { writer.open().exec('commit') }) }).toThrow('database is locked')
    const others = new Set(disk.files.keys())
    // At each call of the one that waits: whether its mark is up.
    const looks: boolean[] = []
    atCall = (at) => { if (at === waiting) looks.push([...disk.files].some(([path, { bytes }]) => path.includes('.lock/s-') && !others.has(path) && bytes[0] === 1)) }
    expect(() => waiting.run(() => new waiting.DatabaseSync(DB, { timeout: 300 }).prepare(SNAPSHOT).get())).toThrow('database is locked')
    atCall = () => {}
    expect(looks.length).toBeGreaterThan(60)
    expect(looks.filter(Boolean).length).toBeLessThan(8)
    expect(looks.lastIndexOf(true)).toBeLessThan(40)
    reader.close()
    writer.run(() => { writer.open().exec('commit') })
    writer.close()
  })
})
