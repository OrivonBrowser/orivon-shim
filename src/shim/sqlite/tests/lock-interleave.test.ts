// Every place where one realm can be overtaken by another. Two realms (each a
// thread or a page that holds its database whole) share one disk in memory;
// while one runs an operation, the other runs a whole one just before the
// k-th file call of the first, for every k. In the second part the first one
// was asleep for a minute at that call, so the other took its lock for a dead
// one's; in the third it died there. Whatever k is, each commit that was
// acknowledged is there at the end, no snapshot is torn, and the only error is
// "database is locked".

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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

const WORK: Record<string, Work> = {
  write: (realm) => { const db = realm.open(); realm.run(() => { transaction(db, 'begin immediate') }) },
  'read, then write': (realm) => { const db = realm.open(); realm.run(() => { transaction(db, 'begin; select * from t') }) },
  read: (realm) => {
    const found = realm.run(() => snapshot(realm.open()))
    if (found !== undefined) expect(found.n).toBe(found.total)
  },
  'open, write and close': (realm) => { realm.close(); WORK['write']!(realm); realm.close() },
  close: (realm) => { realm.close() }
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
const FIRST = ['write', 'read, then write', 'read', 'open, write and close', 'close']
const SECOND = ['write', 'read', 'open, write and close']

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
const add = (realm: Realm, body: string): unknown => attempt(realm, `insert into t (body) values ('${body}')`)
const bodies = (realm: Realm): unknown => realm.run(() => {
  try {
    return (realm.open().prepare("select group_concat(body, '') as all_of_it from (select body from t order by id)").get() as { all_of_it: string }).all_of_it
  } catch (error) {
    const { message, errcode } = error as { message: string, errcode?: number }
    return { message, errcode }
  }
})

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

  it('a write-ahead log is one realm\'s until it closes the database', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    expect(attempt(a, SCHEMA)).toBe('done')
    expect(attempt(b, 'select * from t')).toBe('done')
    const { journal_mode: mode } = a.run(() => a.open().prepare('pragma journal_mode = wal').get()) as { journal_mode: string }
    // A page that holds the database whole keeps no log.
    expect(mode).toBe(one === 'thread' ? 'wal' : 'delete')
    if (mode !== 'wal') return
    expect(attempt(a, "insert into t (body) values ('a')")).toBe('done')
    expect(attempt(b, "insert into t (body) values ('b')")).toEqual(LOCKED)
    a.close()
    b.close()
    if (two !== 'thread') return
    expect(attempt(b, "insert into t (body) values ('b')")).toBe('done')
    expect(attempt(a, 'select * from t')).toEqual(LOCKED)
    b.close()
    expect(a.run(() => a.open().prepare('select body from t').all())).toEqual([{ body: 'a' }, { body: 'b' }])
    // The index one realm made of a log is not one of the log another made since.
    for (const [realm, body] of [[a, 'c'], [b, 'd'], [a, 'e'], [b, 'f']] as const) {
      expect(attempt(realm, `pragma journal_mode = wal; insert into t (body) values ('${body}')`)).toBe('done')
      expect(attempt(realm, 'pragma journal_mode = delete; select * from t')).toBe('done')
    }
    expect(a.run(() => a.open().prepare('select group_concat(body, \'\') as all_of_it from t').get())).toEqual({ all_of_it: 'abcdef' })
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

/** A thread killed with a write transaction open, whose mark is old by now: `prepared` is a realm that can be used again for it. */
async function deadWriter (prepared: Realm | undefined): Promise<Realm | undefined> {
  if (prepared === undefined) return undefined
  expect(attempt(prepared, "begin immediate; insert into t (body) values ('lost')")).toBe('done')
  prepared.dead = true
  skew += ASLEEP_MS
  return prepared
}

describe.each(['thread', 'page'] as const)('a %s whose file calls take long', (two) => {
  // Longer than a dead realm's mark may take to be moved, shorter than a lock is held without a sign of life.
  it.each([['a writer that was killed', true], ['nobody', false]] as const)('is told "database is locked" at most, after %s', async (_name, killed) => {
    const LATE_MS = 6000
    const setup = await realm('thread')
    expect(attempt(setup, SCHEMA)).toBe('done')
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
      expect({ k, then: add(b, 'c'), read: bodies(b) }).toEqual({ k, then: 'done', read: sum += 'c' })
      b.close()
      dying?.buried()
      if (!reached) break
    }
    expect([...answers]).toContain('"done"')
  })
})

describe.each(KINDS)('a %s overtaken by a %s', (one, two) => {
  it('at any file call, loses nothing and tears nothing', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    a.run(() => { a.open().exec(SCHEMA) })
    for (const first of FIRST) {
      for (const second of SECOND) {
        const calls = atEveryCall(() => { a.open(); b.open() }, () => a, first, () => { WORK[second]!(b) }, (where) => {
          whole(b, `${where} by ${second}`)
          whole(a, `${where} by ${second}`)
        })
        expect(calls).toBeGreaterThan(first === 'close' ? 0 : 3)
        emptied(b)
      }
    }
    a.close()
    b.close()
    expect([...disk.files.keys()]).toEqual([DB])
  })

  it('asleep for a minute at any file call, writes nothing of what it had begun', async () => {
    const [a, b] = [await realm(one), await realm(two)]
    a.run(() => { a.open().exec(SCHEMA) })
    for (const first of FIRST) {
      for (const second of SECOND) {
        atEveryCall(() => { a.open(); b.open(); WORK['read']!(a) }, () => a, first, () => {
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
    b.run(() => { b.open().exec(SCHEMA) })
    for (const first of ['write', 'open, write and close']) {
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
        WORK['write']!(b)
        whole(b, `${first}, killed at call ${String(k)}, then a write`)
        a.buried()
        emptied(b)
      }
    }
  })
})
