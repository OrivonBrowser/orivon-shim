// One connection uses a database file at a time. The VFS keeps no locks and no shared write-ahead log index, so a second
// connection of the same engine on the file would lose the first one's commits and could corrupt the file
// (Node's own VFS shares both). vfs.ts therefore refuses the second open as `SQLITE_BUSY`, "database is locked", for the
// constructor, `ATTACH` and `VACUUM INTO` alike. `backup` asks the same list which files it must not replace.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { backup } from '../backup.js'
import Database from '../better-sqlite3.js'
import { DatabaseSync } from '../database.js'
import { loadTestEngine } from './support/engine.js'
import { createMemorySyncFs, type MemorySyncFs } from './support/memory-sync-fs.js'

const DB = '/orivon/app/data/two.db'
const FILE = 'data/two.db'
const OTHER = '/orivon/app/data/other.db'
const LOCKED = { code: 'ERR_SQLITE_ERROR', errcode: 5, errstr: 'database is locked' }

let fs: MemorySyncFs
const connections: DatabaseSync[] = []

beforeAll(loadTestEngine)
beforeEach(() => { fs = createMemorySyncFs(); fs.install() })
afterEach(() => {
  for (const db of connections.splice(0)) if (db.isOpen) db.close()
  fs.uninstall()
})

function open (path = DB, options?: { readOnly?: boolean, open?: boolean }): DatabaseSync {
  const db = new DatabaseSync(path, options)
  connections.push(db)
  return db
}

const rows = (db: DatabaseSync): string => (db.prepare("select group_concat(who) as w from t").get() as { w: string }).w
const insert = (db: DatabaseSync, who: string): void => { db.prepare('insert into t (who) values (?)').run(who) }

describe.each([['wal'], ['delete']])('journal_mode = %s', (mode) => {
  it('a second open is refused, and the first connection keeps every commit', () => {
    const a = open()
    a.exec(`pragma journal_mode = ${mode}; create table t (id integer primary key, who text)`)
    insert(a, 'a1')
    expect(() => new DatabaseSync(DB)).toThrow(expect.objectContaining({ ...LOCKED, message: 'database is locked' }) as Error)
    insert(a, 'a2')
    insert(a, 'a3')
    expect(rows(a)).toBe('a1,a2,a3')
    a.close()
    const again = open()
    expect(rows(again)).toBe('a1,a2,a3')
    expect(again.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
  })

  it('the refused open leaves the file as it was, and the first connection able to checkpoint and grow it', () => {
    const a = open()
    a.exec(`pragma journal_mode = ${mode}; create table t (id integer primary key, who text)`)
    insert(a, 'a1')
    const before = fs.contents(FILE)
    expect(() => new DatabaseSync(DB)).toThrow(expect.objectContaining(LOCKED) as Error)
    expect(fs.contents(FILE)).toEqual(before)
    if (mode === 'wal') a.exec('pragma wal_checkpoint(truncate)')
    for (let i = 0; i < 200; i++) insert(a, `row ${String(i)} ${'x'.repeat(200)}`)
    a.close()
    const again = open()
    expect(again.prepare('select count(*) as n from t').get()).toEqual({ n: 201 })
    expect(again.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
  })
})

describe('what counts as the same file', () => {
  it.each(['data/two.db', './data/two.db', 'data//two.db', 'backups/../data/two.db', '/orivon/app/data/../data/two.db'])('%s', (spelling) => {
    const a = open()
    a.exec('create table t (id integer primary key, who text)')
    expect(() => new DatabaseSync(spelling)).toThrow(expect.objectContaining(LOCKED) as Error)
  })

  it('a read-only second connection is refused too', () => {
    open().exec('create table t (x)')
    expect(() => new DatabaseSync(DB, { readOnly: true })).toThrow(expect.objectContaining(LOCKED) as Error)
  })

  it('a connection opened later with open() is refused at that call, and the database stays closed', () => {
    open().exec('create table t (x)')
    const later = open(DB, { open: false })
    expect(later.isOpen).toBe(false)
    expect(() => { later.open() }).toThrow(expect.objectContaining(LOCKED) as Error)
    expect(later.isOpen).toBe(false)
  })

  it('another file, and a database in memory, open beside it', () => {
    const a = open()
    a.exec('create table t (x)')
    const other = open(OTHER)
    other.exec('create table t (x)')
    expect(new DatabaseSync(':memory:').prepare('select 1 as one').get()).toEqual({ one: 1 })
    expect(other.isOpen).toBe(true)
  })

  it('the file is free again once the connection closes, and a refused open leaves nothing held', () => {
    const a = open()
    a.exec('create table t (x)')
    expect(() => new DatabaseSync(DB)).toThrow(expect.objectContaining(LOCKED) as Error)
    a.close()
    open().close()
    open().close()
  })

  it('a path outside the app\'s files is refused by the file layer as before, not as locked', () => {
    open().exec('create table t (x)')
    expect(() => new DatabaseSync('/etc/orivon-two.db')).toThrow(expect.not.objectContaining({ errcode: 5 }) as Error)
  })
})

describe('ATTACH and VACUUM INTO', () => {
  it('ATTACH of the connection\'s own file is refused', () => {
    const a = open()
    a.exec('create table t (x)')
    expect(() => { a.exec(`attach '${DB}' as again`) }).toThrow(expect.objectContaining(LOCKED) as Error)
    expect(a.prepare('pragma database_list').all()).toHaveLength(1)
  })

  it('ATTACH of a file another connection has open is refused, and one nobody has open attaches', () => {
    const a = open()
    a.exec('create table t (x)')
    const b = open(OTHER)
    expect(() => { b.exec(`attach '${DB}' as a`) }).toThrow(expect.objectContaining(LOCKED) as Error)
    a.close()
    b.exec(`attach '${DB}' as a`)
    b.exec('create table a.u (y)')
    b.exec('detach a')
    open().exec('select 1')
  })

  it('VACUUM INTO a file a connection has open is refused and leaves that file whole', () => {
    const a = open()
    a.exec('create table t (id integer primary key, who text)')
    insert(a, 'a1')
    const b = open(OTHER)
    b.exec('create table t (x)')
    const before = fs.contents(FILE)
    expect(() => { b.exec(`vacuum into '${DB}'`) }).toThrow(expect.objectContaining(LOCKED) as Error)
    expect(fs.contents(FILE)).toEqual(before)
    b.exec("vacuum into '/orivon/app/data/copy.db'")
    expect(fs.files.has('data/copy.db')).toBe(true)
  })

  it('VACUUM without INTO, which works through a temporary file, still runs', () => {
    const a = open()
    a.exec('create table t (id integer primary key, who text)')
    insert(a, 'a1')
    a.exec('vacuum')
    expect(rows(a)).toBe('a1')
  })
})

describe('the better-sqlite3 adapter shares the engine, so it shares the rule', () => {
  it('its second connection to an open file is refused with SQLite\'s own message', () => {
    const first = new Database(DB)
    try {
      first.exec('create table t (x)')
      expect(() => new Database(DB)).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY', message: 'database is locked' }) as Error)
      expect(() => new DatabaseSync(DB)).toThrow(expect.objectContaining(LOCKED) as Error)
    } finally {
      first.close()
    }
  })
})

// vfs.ts keeps the files its VFS has open (what a second open is refused against), and database.ts the connections open
// (which backup lists through `sqlite3_db_filename`). Each case below asks both about one file, so a case where they
// disagree fails here. A database in memory has no file name, in either list, however its `file:` name is spelled.
describe('backup refuses to replace exactly the files a second open is refused for', () => {
  const HELD = /over a database this connection has open/

  /** Whether opening `path` is refused as locked, and whether a backup onto it is refused as a database in use. */
  async function refusals (path: string): Promise<{ open: boolean, backup: boolean }> {
    let refusedOpen = false
    try {
      new DatabaseSync(path).close()
    } catch (error) {
      refusedOpen = (error as { errcode?: number }).errcode === 5
    }
    const source = open(':memory:')
    source.exec('create table s (y); insert into s values (1)')
    const refusedBackup = await backup(source, path).then(() => false, (error: Error) => HELD.test(error.message))
    return { open: refusedOpen, backup: refusedBackup }
  }

  it.each([
    ['the connection\'s own file', DB, true],
    ['a spelling of it', '/orivon/app/data/../data/two.db', true],
    ['a relative spelling of it', FILE, true],
    ['another file', OTHER, false]
  ])('%s', async (_name, path, held) => {
    open().exec('create table t (x)')
    expect(await refusals(path)).toEqual({ open: held, backup: held })
  })

  it('a database attached to another connection', async () => {
    const attached = '/orivon/app/data/attached.db'
    open(attached).close()
    const holder = open(OTHER)
    holder.exec(`attach '${attached}' as other`)
    expect(await refusals(attached)).toEqual({ open: true, backup: true })
    holder.exec('detach other')
    expect(await refusals(attached)).toEqual({ open: false, backup: false })
  })

  it('a file once the connection that had it is closed', async () => {
    const a = open()
    a.exec('create table t (x)')
    a.close()
    expect(await refusals(DB)).toEqual({ open: false, backup: false })
  })

  it.each(['file:/orivon/app/data/two.db?mode=memory&cache=shared', 'file:/orivon/app/data/two.db?vfs=memdb'])('a database in memory that a name like the file opens holds no file: %s', async (name) => {
    open(name).exec('create table t (x)')
    expect(await refusals(DB)).toEqual({ open: false, backup: false })
  })
})
