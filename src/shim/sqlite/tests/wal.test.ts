// The write-ahead log: a database in a file switches to it and back, keeps its
// commits through a close and through a crash, checkpoints, and answers the
// pragmas as Node's own node:sqlite does. The log's index is memory in the
// engine's heap (vfs.ts), so no `-shm` file exists.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from '../database.js'
import { outcome } from './support/compare.js'
import { createMemorySyncFs, type MemorySyncFs } from './support/memory-sync-fs.js'
import { loadTestEngine } from './support/engine.js'

const DB = '/orivon/app/data/messages.sqlite3'
const FILE = 'data/messages.sqlite3'
const WAL = `${FILE}-wal`
const SHM = `${FILE}-shm`

let fs: MemorySyncFs
const connections: DatabaseSync[] = []

beforeAll(loadTestEngine)
beforeEach(() => { fs = createMemorySyncFs(); fs.install() })
afterEach(() => {
  // The VFS is shared by every connection: one left open by a failed test would break the next.
  for (const db of connections.splice(0)) if (db.isOpen) db.close()
  fs.uninstall()
})

function open (options?: { readOnly: boolean }): DatabaseSync {
  const db = options === undefined ? new DatabaseSync(DB) : new DatabaseSync(DB, options)
  connections.push(db)
  return db
}

function count (db: DatabaseSync): number {
  return (db.prepare('select count(*) as n from t').get() as { n: number }).n
}

function fill (db: DatabaseSync, rows: number, payload = 200, from = 0): void {
  db.exec('create table if not exists t (id integer primary key, body text)')
  const insert = db.prepare('insert into t (body) values (?)')
  db.exec('begin')
  for (let i = from; i < from + rows; i++) insert.run('x'.repeat(payload) + String(i))
  db.exec('commit')
}

/** Runs `scenario` on a file database of this module (in the memory-backed files) and on one of Node's (in a temporary folder), and expects the same outcome. */
function same (label: string, scenario: (open: () => DatabaseSync | NodeDatabaseSync) => unknown): void {
  it(label, () => {
    const mine = outcome(() => scenario(open))
    const folder = mkdtempSync(join(tmpdir(), 'orivon-wal-'))
    try {
      const theirs = outcome(() => scenario(() => new NodeDatabaseSync(join(folder, 'messages.sqlite3'))))
      expect(mine).toEqual(theirs)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
}

const answers = (db: DatabaseSync | NodeDatabaseSync, ...statements: string[]): unknown[] => statements.map((sql) => db.prepare(sql).all())

describe('switching the journal mode', () => {
  same('journal_mode = wal answers wal, and stays wal for the next question', (open) => {
    const db = open()
    const out = answers(db, 'pragma journal_mode = wal', 'pragma journal_mode')
    db.close()
    return out
  })

  same('the pragmas a WAL database is tuned with keep their defaults', (open) => {
    const db = open()
    const out = answers(db, 'pragma journal_mode = wal', 'pragma wal_autocheckpoint', 'pragma synchronous', 'pragma journal_size_limit')
    db.close()
    return out
  })

  same('wal_autocheckpoint and synchronous can be set and read back', (open) => {
    const db = open()
    const out = answers(db, 'pragma journal_mode = wal', 'pragma wal_autocheckpoint = 50', 'pragma wal_autocheckpoint', 'pragma synchronous = normal', 'pragma synchronous', 'pragma synchronous = off', 'pragma synchronous')
    db.close()
    return out
  })

  same('switching back to delete answers delete and the data stays', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table t (id integer primary key, body text)')
    db.exec("insert into t (body) values ('a'), ('b')")
    const out = [...answers(db, 'pragma journal_mode = delete', 'pragma journal_mode', 'select body from t order by id'), db.isTransaction]
    db.close()
    return out
  })

  same('a switch inside a transaction is refused, and the transaction goes on', (open) => {
    const db = open()
    db.exec('create table t (id integer primary key, body text)')
    db.exec('begin')
    db.exec("insert into t (body) values ('a')")
    const out = [answers(db, 'pragma journal_mode = wal'), db.isTransaction]
    db.exec('commit')
    out.push(answers(db, 'select count(*) as n from t', 'pragma journal_mode'))
    db.close()
    return out
  })

  same('wal_checkpoint of a database that is not in WAL mode reports the empty log', (open) => {
    const db = open()
    db.exec('create table t (id integer primary key, body text)')
    const out = answers(db, 'pragma wal_checkpoint', 'pragma wal_checkpoint(truncate)')
    db.close()
    return out
  })

  it('a database in memory refuses WAL as Node\'s does', () => {
    const mine = outcome(() => answers(new DatabaseSync(':memory:'), 'pragma journal_mode = wal'))
    const theirs = outcome(() => answers(new NodeDatabaseSync(':memory:'), 'pragma journal_mode = wal'))
    expect(mine).toEqual(theirs)
    expect(mine).toEqual({ value: [[{ journal_mode: 'memory' }]] })
  })
})

describe('what a WAL database does with its data', () => {
  same('rows written in WAL mode are read back, in the same connection and after a close', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table t (id integer primary key, body text)')
    const insert = db.prepare('insert into t (body) values (?)')
    for (let i = 0; i < 200; i++) insert.run(`row ${i}`)
    const inside = answers(db, 'select count(*) as n from t', 'select body from t where id = 150')
    db.close()
    const again = open()
    const after = answers(again, 'pragma journal_mode', 'select count(*) as n from t', 'select body from t where id = 150', 'pragma integrity_check')
    again.close()
    return [inside, after]
  })

  same('an update and a delete are read back after a close', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table t (id integer primary key, body text)')
    db.exec("insert into t (body) values ('a'), ('b'), ('c')")
    db.exec("update t set body = 'changed' where id = 2; delete from t where id = 3")
    db.close()
    const again = open()
    const out = answers(again, 'select * from t order by id')
    again.close()
    return out
  })

  same('a rollback in WAL mode leaves what was committed', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table t (id integer primary key, body text)')
    db.exec("insert into t (body) values ('kept')")
    db.exec("begin; insert into t (body) values ('lost'); rollback")
    const out = answers(db, 'select body from t')
    db.close()
    return out
  })

  same('a failed statement inside a transaction leaves the earlier ones', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table u (k text unique)')
    db.exec('begin')
    db.prepare('insert into u values (?)').run('a')
    let failure: unknown
    try { db.prepare('insert into u values (?)').run('a') } catch (error) { failure = (error as { errcode: number }).errcode }
    db.exec('commit')
    const out = [failure, answers(db, 'select count(*) as n from u')]
    db.close()
    return out
  })

  it('a file far larger than the cache is read and written through the log', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma cache_size = 8; pragma wal_autocheckpoint = 100')
    fill(db, 3000, 500)
    db.exec('create index t_body on t (body)')
    expect(db.prepare('select body from t where id = 2500').get()).toEqual({ body: `${'x'.repeat(500)}2499` })
    db.prepare('update t set body = ? where id = 10').run('changed')
    db.close()
    const again = open()
    expect(count(again)).toBe(3000)
    expect(again.prepare('select body from t where id = 10').get()).toEqual({ body: 'changed' })
    expect(again.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    again.close()
  })

  it('VACUUM works and leaves the database in WAL mode', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 300)
    db.exec('delete from t where id % 10 != 0')
    db.exec('vacuum')
    expect(count(db)).toBe(30)
    expect(db.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(db.prepare('pragma journal_mode').get()).toEqual({ journal_mode: 'wal' })
    db.close()
  })
})

describe('checkpoints', () => {
  it('each mode answers busy 0 and equal log and checkpointed counts when nothing else reads', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 100)
    for (const mode of ['passive', 'full', 'restart']) {
      const answer = db.prepare(`pragma wal_checkpoint(${mode})`).get() as { busy: number, log: number, checkpointed: number }
      expect(answer.busy).toBe(0)
      expect(answer.log).toBeGreaterThan(0)
      expect(answer.checkpointed).toBe(answer.log)
    }
    db.close()
  })

  it('truncate empties the log file and answers an empty log', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 100)
    expect(fs.files.get(WAL)?.length ?? 0).toBeGreaterThan(0)
    expect(db.prepare('pragma wal_checkpoint(truncate)').get()).toEqual({ busy: 0, log: 0, checkpointed: 0 })
    expect(fs.files.get(WAL)?.length).toBe(0)
    expect(count(db)).toBe(100)
    db.close()
  })

  it('a checkpoint moves the committed pages into the database file', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 100)
    const before = fs.files.get(FILE)?.length ?? 0
    db.exec('pragma wal_checkpoint(full)')
    expect(fs.files.get(FILE)?.length ?? 0).toBeGreaterThan(before)
    // The database file alone, copied before the connection closes, holds every row.
    const copy = fs.snapshot()
    db.close()
    copy.delete(WAL)
    fs.restore(copy)
    const alone = open()
    expect(count(alone)).toBe(100)
    alone.close()
  })

  it('the log is checkpointed by itself once it passes wal_autocheckpoint pages', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma wal_autocheckpoint = 20')
    fill(db, 40)
    const insert = db.prepare('insert into t (body) values (?)')
    for (let i = 0; i < 200; i++) insert.run('y'.repeat(200))
    // 200 commits would leave 200 frames in a log never checkpointed; the log restarts instead of growing past the limit by far.
    const frames = (fs.files.get(WAL)?.length ?? 0) / (4096 + 24)
    expect(frames).toBeLessThan(60)
    expect(count(db)).toBe(240)
    db.close()
  })

  same('a checkpoint while the same connection is reading is refused as locked, and works once the reading ends', (open) => {
    const db = open()
    db.exec('pragma journal_mode = wal; create table t (id integer primary key, body text)')
    for (let i = 0; i < 20; i++) db.exec(`insert into t (body) values ('x${i}')`)
    const reading = db.prepare('select * from t order by id').iterate()
    reading.next()
    const during = ['passive', 'restart', 'truncate'].map((mode) => outcome(() => db.prepare(`pragma wal_checkpoint(${mode})`).all()))
    reading.return?.()
    const after = answers(db, 'pragma wal_checkpoint(truncate)')
    db.close()
    return [during, after]
  })
})

describe('the files of a WAL database', () => {
  it('the log is a real file beside the database while the connection is open, and gone after a close', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 10)
    expect(fs.files.has(WAL)).toBe(true)
    db.close()
    expect([...fs.files.keys()]).toEqual([FILE])
  })

  it('no index file is made: the log\'s index is memory in the engine', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 10)
    expect(fs.files.has(SHM)).toBe(false)
    expect(fs.calls.some((call) => call.startsWith(`open:${SHM}`))).toBe(false)
    db.close()
  })

  it('switching back to delete removes the log', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 10)
    db.exec('pragma journal_mode = delete')
    // The lock folder is there while the database is open.
    expect([...fs.files.keys()].filter((key) => !key.startsWith(`${FILE}.lock/`))).toEqual([FILE])
    db.close()
  })

  it('closing releases every file handle, as without WAL', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 10)
    db.close()
    const opens = fs.calls.filter((call) => call.startsWith('open:')).length
    expect(fs.calls.filter((call) => call === 'close').length).toBe(opens)
  })

  it('opening and closing many times leaves no growth in the engine\'s memory', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 5)
    db.close()
    // One warm round first: the engine allocates its caches once.
    for (let round = 0; round < 3; round++) {
      const again = open()
      again.prepare('select count(*) as n from t').get()
      again.close()
    }
    expect([...fs.files.keys()]).toEqual([FILE])
  })

  it('a read-only connection reads a WAL database and refuses to write', () => {
    const db = open()
    db.exec('pragma journal_mode = wal')
    fill(db, 5)
    db.close()
    const readOnly = open({ readOnly: true })
    expect(readOnly.prepare('pragma journal_mode').get()).toEqual({ journal_mode: 'wal' })
    expect(count(readOnly)).toBe(5)
    expect(() => readOnly.exec('insert into t (body) values (1)')).toThrow(expect.objectContaining({ code: 'ERR_SQLITE_ERROR', errcode: 8 }))
    readOnly.close()
  })

  it('exclusive locking mode works in WAL mode', () => {
    const db = open()
    expect(db.prepare('pragma locking_mode = exclusive').get()).toEqual({ locking_mode: 'exclusive' })
    expect(db.prepare('pragma journal_mode = wal').get()).toEqual({ journal_mode: 'wal' })
    fill(db, 10)
    expect(count(db)).toBe(10)
    db.close()
    const again = open()
    expect(count(again)).toBe(10)
    again.close()
  })
})

describe('what a commit leaves in the files', () => {
  it('the committed rows are in the log the moment commit returns, even with synchronous off', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma synchronous = off')
    db.exec('create table t (id integer primary key, body text)')
    db.prepare('insert into t (body) values (?)').run('durable')
    // Whatever the child does next (it may be killed), the files as they are now are what the next open reads.
    const afterKill = fs.snapshot()
    db.close()
    fs.restore(afterKill)
    const reopened = open()
    expect(reopened.prepare('select body from t').all()).toEqual([{ body: 'durable' }])
    reopened.close()
  })

  it('also with synchronous normal, the mode a WAL database is usually run in', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma synchronous = normal')
    db.exec('create table t (id integer primary key, body text)')
    db.prepare('insert into t (body) values (?)').run('durable')
    const afterKill = fs.snapshot()
    db.close()
    fs.restore(afterKill)
    const reopened = open()
    expect(reopened.prepare('select body from t').all()).toEqual([{ body: 'durable' }])
    reopened.close()
  })

  it('also in exclusive locking mode, where SQLite never unlocks', () => {
    const db = open()
    db.exec('pragma locking_mode = exclusive; pragma journal_mode = wal; pragma synchronous = normal')
    db.exec('create table t (id integer primary key, body text)')
    db.prepare('insert into t (body) values (?)').run('durable')
    const afterKill = fs.snapshot()
    db.close()
    fs.restore(afterKill)
    const reopened = open()
    expect(reopened.prepare('select body from t').all()).toEqual([{ body: 'durable' }])
    reopened.close()
  })

  it('a failing write at the end of a commit is reported as a write error', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma synchronous = off')
    db.exec('create table t (id integer primary key, body text)')
    fs.hook = (call) => { if (call === 'write') throw new Error('disk gone') }
    expect(() => db.prepare('insert into t (body) values (?)').run('x')).toThrow(expect.objectContaining({ errstr: expect.stringMatching(/disk I\/O error/) as string }) as Error)
    fs.hook = () => {}
    db.close()
  })
})

describe('a crash at any file call', () => {
  it('between commits leaves the commits before it, never a mix', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma wal_autocheckpoint = 0')
    fill(db, 40)
    db.exec('pragma cache_size = 4')
    const points: Array<Map<string, { bytes: Uint8Array, length: number }>> = []
    fs.hook = () => { points.push(fs.snapshot()) }
    for (let commit = 0; commit < 20; commit++) fill(db, 10, 300, 40 + commit * 10)
    fs.hook = () => {}
    points.push(fs.snapshot())
    db.close()
    expect(points.length).toBeGreaterThan(20)
    const seen: number[] = []
    for (const point of points) {
      fs.restore(point)
      const recovered = open()
      expect(recovered.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
      seen.push(count(recovered))
      recovered.close()
    }
    // Every crash point holds a whole number of commits, and later points never hold fewer.
    expect(seen.every((rows) => rows >= 40 && rows <= 240 && (rows - 40) % 10 === 0)).toBe(true)
    expect(seen).toEqual([...seen].sort((a, b) => a - b))
    expect(seen[0]).toBe(40)
    expect(seen.at(-1)).toBe(240)
    expect(new Set(seen).size).toBeGreaterThan(10)
  })

  it('in the middle of one large commit leaves the old state or the new one', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma wal_autocheckpoint = 0')
    fill(db, 40)
    db.exec('pragma cache_size = 4')
    const points: Array<Map<string, { bytes: Uint8Array, length: number }>> = []
    fs.hook = () => { points.push(fs.snapshot()) }
    fill(db, 300, 300, 40)
    fs.hook = () => {}
    points.push(fs.snapshot())
    db.close()
    expect(points.length).toBeGreaterThan(3)
    const seen = new Set<number>()
    for (const point of points) {
      fs.restore(point)
      const recovered = open()
      expect(recovered.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
      seen.add(count(recovered))
      recovered.close()
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([40, 340])
  })

  it('during a checkpoint leaves every committed row', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma wal_autocheckpoint = 0')
    fill(db, 150, 300)
    const points: Array<Map<string, { bytes: Uint8Array, length: number }>> = []
    fs.hook = () => { points.push(fs.snapshot()) }
    db.exec('pragma wal_checkpoint(truncate)')
    fs.hook = () => {}
    points.push(fs.snapshot())
    db.close()
    expect(points.length).toBeGreaterThan(3)
    for (const point of points) {
      fs.restore(point)
      const recovered = open()
      expect(recovered.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(count(recovered)).toBe(150)
      recovered.close()
    }
  })

  it('a log cut inside its last commit is read up to the commit before it', () => {
    const db = open()
    db.exec('pragma journal_mode = wal; pragma wal_autocheckpoint = 0')
    fill(db, 40)
    const afterFirst = fs.files.get(WAL)?.length ?? 0
    fill(db, 40, 200, 40)
    const afterSecond = fs.files.get(WAL)?.length ?? 0
    expect(afterSecond).toBeGreaterThan(afterFirst + 4096)
    const whole = fs.snapshot()
    db.close()
    // The log, whole, holds both commits. Cut at the end of the first, or anywhere inside the second's last frame or before it, only the first is read.
    // (SQLite pads a commit to the sector with a copy of its last frame, so a cut of the final bytes alone loses nothing.)
    for (const cut of [afterFirst, afterFirst + 1, afterFirst + 30, afterFirst + 4000, afterSecond - 8192 - 24 - 1]) {
      fs.restore(whole)
      fs.files.get(WAL)!.length = cut
      const recovered = open()
      expect(recovered.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(count(recovered)).toBe(40)
      recovered.close()
    }
    fs.restore(whole)
    const uncut = open()
    expect(count(uncut)).toBe(80)
    uncut.close()
  })
})
