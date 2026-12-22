// Several connections to one database file in one thread, each scenario run on
// this module (over memory files) and on Node's own node:sqlite (over a real
// folder), expecting one outcome.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Database from '../better-sqlite3.js'
import { DatabaseSync } from '../database.js'
import { lockTiming, pause } from '../lock-timing.js'
import { outcome, type Database as AnyDatabase } from './support/compare.js'
import { createMemorySyncFs, type MemorySyncFs } from './support/memory-sync-fs.js'
import { loadTestEngine } from './support/engine.js'

let fs: MemorySyncFs
let folder: string

beforeAll(loadTestEngine)
beforeEach(() => { fs = createMemorySyncFs(); fs.install(); folder = mkdtempSync(join(tmpdir(), 'orivon-sqlite-conn-')) })
afterEach(() => { fs.uninstall(); rmSync(folder, { recursive: true, force: true }) })

type Open = (name?: string, options?: object) => AnyDatabase
type Scenario = (open: Open, path: (name: string) => string) => unknown

function same (label: string, scenario: Scenario): void {
  it(label, () => {
    const run = (make: (path: string, options?: object) => AnyDatabase, path: (name: string) => string): unknown => {
      const opened: AnyDatabase[] = []
      const open: Open = (name = 'db', options) => {
        const db = options === undefined ? make(path(name)) : make(path(name), options)
        opened.push(db)
        return db
      }
      try {
        return outcome(() => scenario(open, path))
      } finally {
        for (const db of opened) if (db.isOpen) db.close()
      }
    }
    const mine = run((path, options) => options === undefined ? new DatabaseSync(path) : new DatabaseSync(path, options), (name) => `/orivon/app/${name}.sqlite3`)
    const theirs = run((path, options) => options === undefined ? new NodeDatabaseSync(path) : new NodeDatabaseSync(path, options), (name) => join(folder, `${name}.sqlite3`))
    expect(mine).toEqual(theirs)
  })
}

const count = (db: AnyDatabase, table = 't'): unknown => db.prepare(`select count(*) as n from ${table}`).get()
function two (open: Open, options?: object): [AnyDatabase, AnyDatabase] {
  const a = open('db')
  a.exec('create table t (x)')
  a.exec('insert into t values (1)')
  return [a, open('db', options)]
}

describe('two connections in one thread, as Node', () => {
  same('each sees what the other committed', (open) => {
    const [a, b] = two(open)
    b.exec('insert into t values (2)')
    a.exec('insert into t values (3)')
    return [count(a), count(b)]
  })

  same('BEGIN IMMEDIATE against a writer is busy', (open) => {
    const [a, b] = two(open)
    a.exec('begin immediate')
    const refused = outcome(() => b.exec('begin immediate'))
    const write = outcome(() => b.exec('insert into t values (2)'))
    a.exec('commit')
    b.exec('insert into t values (2)')
    return [refused, write, count(a)]
  })

  same('a reader during a write sees the committed rows', (open) => {
    const [a, b] = two(open)
    a.exec('begin immediate')
    a.exec('insert into t values (2)')
    const during = count(b)
    a.exec('commit')
    return [during, count(b)]
  })

  same('a commit is busy while another connection is reading, and succeeds after', (open) => {
    const [a, b] = two(open)
    b.exec('insert into t values (2)')
    const rows = b.prepare('select x from t').iterate()
    rows.next()
    a.exec('begin')
    a.exec('insert into t values (3)')
    const refused = outcome(() => a.exec('commit'))
    // PENDING is kept: no new reader gets in ahead of the writer.
    const newcomer = outcome(() => count(open('db')))
    rows.return?.()
    a.exec('commit')
    return [refused, newcomer, count(b)]
  })

  same('two deferred transactions cannot both write', (open) => {
    const [a, b] = two(open)
    a.exec('begin'); b.exec('begin')
    count(a); count(b)
    a.exec('insert into t values (2)')
    const refused = outcome(() => b.exec('insert into t values (3)'))
    b.exec('rollback')
    a.exec('commit')
    return [refused, count(b)]
  })

  same('a read-only connection beside a writer, opened first', (open) => {
    const a = open('db')
    a.exec('create table t (x)')
    a.close()
    const reader = open('db', { readOnly: true })
    const writer = open('db')
    writer.exec('insert into t values (1)')
    return [count(reader), outcome(() => reader.exec('insert into t values (2)'))]
  })

  same('a schema change is seen by the other', (open) => {
    const [a, b] = two(open)
    count(b)
    a.exec('alter table t add column y default 7')
    return b.prepare('select * from t').all()
  })

  same('an exclusive locking mode keeps the others out until close', (open) => {
    const [a, b] = two(open)
    a.exec('pragma locking_mode = exclusive')
    a.exec('insert into t values (2)')
    const refused = outcome(() => count(b))
    a.close()
    return [refused, count(b)]
  })

  same('ATTACH another file, and the same file', (open, path) => {
    const [a, b] = two(open)
    a.exec(`attach '${path('other')}' as other`)
    a.exec('create table other.u (x); insert into other.u select x from t')
    const again = outcome(() => a.exec(`attach '${path('db')}' as again`))
    const read = outcome(() => count(a, 'again.t'))
    const write = outcome(() => a.exec('insert into t values (5)'))
    return [again, read, write, count(a, 'other.u'), count(b)]
  })

  same('VACUUM INTO writes a database another connection opens', (open, path) => {
    const [a] = two(open)
    a.exec(`vacuum into '${path('copy')}'`)
    return [count(open('copy')), open('copy').prepare('pragma integrity_check').get()]
  })
})

describe('timeout', () => {
  it('is waited out before SQLITE_BUSY', () => {
    const a = new DatabaseSync('t.sqlite3')
    a.exec('create table t (x)')
    const b = new DatabaseSync('t.sqlite3', { timeout: 150 })
    a.exec('begin immediate')
    const from = performance.now()
    expect(() => b.exec('begin immediate')).toThrow(expect.objectContaining({ errcode: 5, message: 'database is locked' }))
    expect(performance.now() - from).toBeGreaterThanOrEqual(140)
    a.exec('commit')
    b.exec('begin immediate')
    b.exec('commit')
    a.close()
    b.close()
  })
})

describe('better-sqlite3 on two connections', () => {
  it('writes through one, reads through the other, and reports SQLITE_BUSY', () => {
    const a = new Database('b.sqlite3')
    a.exec('create table t (x)')
    const b = new Database('b.sqlite3', { timeout: 20 })
    a.transaction(() => { a.prepare('insert into t values (?)').run(1) }).immediate()
    expect(b.prepare('select count(*) from t').pluck().get()).toBe(1)
    a.exec('begin immediate')
    expect(() => b.exec('insert into t values (2)')).toThrow(expect.objectContaining({ name: 'SqliteError', code: 'SQLITE_BUSY' }))
    a.exec('commit')
    b.close()
    a.close()
    expect([...fs.files.keys()]).toEqual(['b.sqlite3'])
  })
})

describe('the lock folder', () => {
  const there = (path: string): boolean => { try { fs.orivonFs.stat(path); return true } catch { return false } }
  const marks = (): string[] => [...fs.files.keys()].filter((path) => path.startsWith('t.sqlite3.lock/s-'))

  it('is beside the database while it is open, and gone when the last connection closes', () => {
    const a = new DatabaseSync('t.sqlite3')
    a.exec('create table t (x)')
    const b = new DatabaseSync('t.sqlite3')
    b.exec('insert into t values (1)')
    expect([there('t.sqlite3.lock'), marks().length]).toEqual([true, 1])
    a.close()
    expect(there('t.sqlite3.lock')).toBe(true)
    b.close()
    expect(there('t.sqlite3.lock')).toBe(false)
    expect([...fs.files.keys()]).toEqual(['t.sqlite3'])
  })

  /** Another thread's files, as a thread that died reading left them. */
  function deadReader (): void {
    fs.orivonFs.mkdir('t.sqlite3.lock')
    fs.orivonFs.writeFile('t.sqlite3.lock/s-dead.1', new Uint8Array([1]))
  }

  it('a mark that reads keeps a writer out until it has not been written for staleMs', () => {
    const db = new DatabaseSync('t.sqlite3')
    db.exec('create table t (x)')
    db.close()
    deadReader()
    const other = new DatabaseSync('t.sqlite3')
    expect(() => other.exec('insert into t values (1)')).toThrow(expect.objectContaining({ errcode: 5 }))
    const staleMs = lockTiming.staleMs
    lockTiming.staleMs = 30
    try {
      pause(60)
      other.exec('insert into t values (1)')
      expect(count(other)).toEqual({ n: 1 })
    } finally {
      lockTiming.staleMs = staleMs
      other.close()
    }
  })

  it('taken from a silent writer, lets that writer write nothing', () => {
    const staleMs = lockTiming.staleMs
    const db = new DatabaseSync('t.sqlite3')
    db.exec('create table t (x)')
    db.close()
    lockTiming.staleMs = 40
    try {
      const holder = new DatabaseSync('t.sqlite3')
      holder.exec('begin immediate')
      holder.exec('insert into t values (1)')
      const before = fs.contents('t.sqlite3')
      // Another thread clears it: its mark goes and the state names nobody.
      for (const path of [...fs.files.keys()]) if (path.startsWith('t.sqlite3.lock/s-')) fs.files.delete(path)
      fs.files.get('t.sqlite3.lock/state')?.bytes.fill(0)
      pause(30)
      expect(() => holder.exec('commit')).toThrow(expect.objectContaining({ code: 'ERR_SQLITE_ERROR' }))
      expect(fs.contents('t.sqlite3')).toEqual(before)
      try { holder.close() } catch { /* the rollback fails as the commit did */ }
    } finally {
      lockTiming.staleMs = staleMs
    }
  })
})
