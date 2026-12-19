// `backup(sourceDb, path, options)` of node:sqlite: each case that can be run on both runs against Node's own
// node:sqlite (a real temporary folder) and this module (the memory twin of the app's files), and must agree; what
// Node does differently by nature (it copies page by page) is held to this module's own rules below.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync, backup as nodeBackup } from 'node:sqlite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { backup } from '../backup.js'
import { DatabaseSync } from '../database.js'
import { loadTestEngine } from './support/engine.js'
import { createMemorySyncFs, type MemorySyncFs } from './support/memory-sync-fs.js'

type Database = DatabaseSync | NodeDatabaseSync

interface Side {
  readonly name: string
  readonly Database: new (path: string, options?: object) => Database
  readonly backup: (...args: unknown[]) => Promise<number>
  /** A path of a file this side can write. */
  path (name: string): string
}

let folder: string
let fs: MemorySyncFs

const mine: Side = {
  name: 'this module',
  Database: DatabaseSync as Side['Database'],
  backup: backup as Side['backup'],
  path: (name) => `/orivon/app/backups/${name}`
}
// Node copies on a pool thread and does not hold its source: a source collected while the copy runs ends the process,
// so each Node-side source is kept until its copy has settled.
const copying = new Set<unknown>()
const nodeCopy = ((...args: [unknown, ...unknown[]]) => {
  const done = (nodeBackup as unknown as (...call: unknown[]) => Promise<number>)(...args)
  copying.add(args[0])
  return done.finally(() => { copying.delete(args[0]) })
}) as unknown as Side['backup']
const node: Side = {
  name: 'node:sqlite',
  Database: NodeDatabaseSync as Side['Database'],
  backup: nodeCopy,
  path: (name) => join(folder, name)
}

beforeAll(async () => {
  await loadTestEngine()
  folder = mkdtempSync(join(tmpdir(), 'orivon-sqlite-backup-'))
})
afterAll(() => { rmSync(folder, { recursive: true, force: true }) })
beforeEach(() => {
  fs = createMemorySyncFs()
  fs.install()
  fs.files.set('backups/keep.txt', { bytes: new Uint8Array([1]), length: 1 })
})
afterEach(() => { fs.uninstall() })

const shape = (error: unknown): unknown => {
  const { name, message, code, errcode, errstr } = (error ?? {}) as Record<string, unknown>
  return { name, message, code, errcode, errstr }
}

/** What a call did: threw at once, rejected later, or resolved. The two ways to fail are different in Node, so they are told apart. */
async function settled (run: () => Promise<unknown>): Promise<unknown> {
  let promise: Promise<unknown>
  try {
    promise = run()
  } catch (error) {
    return { threw: 'at the call', ...(shape(error) as object) }
  }
  expect(promise).toBeInstanceOf(Promise)
  try {
    return { resolved: await promise }
  } catch (error) {
    return { threw: 'as a rejection', ...(shape(error) as object) }
  }
}

/** Runs `scenario` on both sides and expects the same outcome. */
function both (label: string, scenario: (side: Side) => Promise<unknown>): void {
  it(label, async () => {
    const theirs = await settled(() => scenario(node))
    const ours = await settled(() => scenario(mine))
    expect(ours).toEqual(theirs)
  })
}

/** A database in memory with `rows` rows, in a table with a primary key. */
function filled (side: Side, rows = 50, path = ':memory:'): Database {
  const db = new side.Database(path)
  db.exec('create table t (id integer primary key, body text)')
  db.exec('begin')
  const insert = db.prepare('insert into t (body) values (?)')
  for (let i = 0; i < rows; i++) insert.run(`row ${String(i)} ${'x'.repeat(100)}`)
  db.exec('commit')
  return db
}

const count = (side: Side, path: string, sql = 'select count(*) as n from t'): number => {
  const db = new side.Database(path)
  try { return (db.prepare(sql).get() as { n: number }).n } finally { db.close() }
}

const pageCount = (db: Database): number => (db.prepare('pragma page_count').get() as { page_count: number }).page_count

describe('what it returns', () => {
  // The engine's default page size is not Node's (8 KiB and 4 KiB), so the page count of anything past a few pages is its own.
  both('a Promise, of 2 pages for a database with one empty table', (side) => {
    const db = new side.Database(':memory:')
    db.exec('create table t(a integer primary key, b)')
    return side.backup(db, side.path('empty.db'))
  })
  both('the number of pages of the source, for a table that is small', (side) => side.backup(filled(side, 5), side.path('small.db')).then((pages) => [pages, pageCount(filled(side, 5))]))
  both('the pages of the source it copied, when it holds no free page', async (side) => {
    const db = filled(side, 400)
    const pages = await side.backup(db, side.path('larger.db'))
    return pages === pageCount(db)
  })

  it('a database with no table is one page written, where Node copies none', async () => {
    expect(await nodeCopy(new NodeDatabaseSync(':memory:'), node.path('none.db'))).toBe(0)
    expect(await backup(new DatabaseSync(':memory:'), mine.path('none.db'))).toBe(1)
    expect(count(mine, mine.path('none.db'), 'select count(*) as n from sqlite_master')).toBe(0)
  })

  it('and fewer pages than the source when a source in a file holds free pages, where Node copies them', async () => {
    const make = (side: Side, path: string): Database => {
      const db = filled(side, 400, path)
      db.exec('delete from t where id > 100')
      return db
    }
    const theirs = make(node, join(folder, 'free-source.db'))
    const ours = make(mine, '/orivon/app/data/free-source.db')
    expect(await node.backup(theirs, node.path('free.db'))).toBe(pageCount(theirs))
    const written = await mine.backup(ours, mine.path('free.db'))
    const pageSize = (ours.prepare('pragma page_size').get() as { page_size: number }).page_size
    expect(written).toBeLessThan(pageCount(ours))
    expect(written).toBe((fs.contents('backups/free.db')?.length ?? 0) / pageSize)
    expect(count(mine, mine.path('free.db'))).toBe(100)
  })

  both('the pages of the source, when the destination is ":memory:" and nothing is written', async (side) => {
    const db = filled(side, 100)
    return (await side.backup(db, ':memory:')) === pageCount(db)
  })
  both('the pages of the source, when the destination is empty', async (side) => {
    const db = filled(side, 100)
    return (await side.backup(db, '')) === pageCount(db)
  })
  it('writes no file for ":memory:" or an empty destination', async () => {
    await backup(filled(mine), ':memory:')
    await backup(filled(mine), '')
    expect([...fs.files.keys()]).toEqual(['backups/keep.txt'])
  })
})

describe('what the copy holds', () => {
  const describing = (side: Side, path: string, source: Database): unknown => {
    const db = new side.Database(path)
    const read = (sql: string): unknown => db.prepare(sql).get()
    try {
      return {
        count: read('select count(*) as n, min(id) as low, max(id) as high from t'),
        sample: read('select body from t where id = 7'),
        version: read('pragma user_version'),
        application: read('pragma application_id'),
        pageSize: (read('pragma page_size') as { page_size: number }).page_size === (source.prepare('pragma page_size').get() as { page_size: number }).page_size,
        integrity: read('pragma integrity_check'),
        schema: db.prepare("select type, name, sql from sqlite_master order by name").all()
      }
    } finally { db.close() }
  }

  both('every row, the settings kept in the header, the page size and the schema', async (side) => {
    const db = filled(side, 120)
    db.exec('create index t_body on t (body); pragma user_version = 7; pragma application_id = 1234')
    await side.backup(db, side.path('copy.db'))
    return describing(side, side.path('copy.db'), db)
  })
  both('a copy that is a database of its own: the source goes on changing without it', async (side) => {
    const db = filled(side, 10)
    await side.backup(db, side.path('copy.db'))
    db.exec("insert into t (body) values ('after')")
    return { copy: count(side, side.path('copy.db')), source: (db.prepare('select count(*) as n from t').get() as { n: number }).n }
  })
  both('a destination that is a database already, replaced whole', async (side) => {
    const old = filled(side, 3, side.path('old.db'))
    old.close()
    await side.backup(filled(side, 20), side.path('old.db'))
    return count(side, side.path('old.db'))
  })
  both('a destination spelled as a Buffer, as bytes and as a file: URL', async (side) => {
    const db = filled(side, 4)
    const target = (name: string): string => side.path(name)
    const results: unknown[] = []
    results.push(await side.backup(db, Buffer.from(target('as-buffer.db'))))
    results.push(await side.backup(db, new Uint8Array(Buffer.from(target('as-bytes.db')))))
    results.push(await side.backup(db, new URL(`file://${target('as-url.db')}`)))
    return [...results, count(side, target('as-buffer.db')), count(side, target('as-bytes.db')), count(side, target('as-url.db'))]
  })
  both('a database in a file as the source', async (side) => {
    const source = filled(side, 30, side === node ? join(folder, 'source.db') : '/orivon/app/data/source.db')
    await side.backup(source, side.path('from-file.db'))
    return count(side, side.path('from-file.db'))
  })
  both('an attached database, named by source', async (side) => {
    const db = new side.Database(':memory:')
    db.exec("attach ':memory:' as other; create table other.t (id integer primary key, body text); insert into other.t (body) values ('x'), ('y'), ('z')")
    await side.backup(db, side.path('attached.db'), { source: 'other' })
    return count(side, side.path('attached.db'))
  })
  both('a rate does not change the copy', async (side) => {
    await side.backup(filled(side, 60), side.path('rate.db'), { rate: 3 })
    return count(side, side.path('rate.db'))
  })
  both('a source, a target and a progress of undefined are the defaults', async (side) => {
    await side.backup(filled(side, 8), side.path('defaults.db'), { source: undefined, target: undefined, progress: undefined, rate: undefined })
    return count(side, side.path('defaults.db'))
  })
  both('names of databases are not case sensitive', async (side) => {
    await side.backup(filled(side, 8), side.path('upper.db'), { source: 'MAIN', target: 'Main' })
    return count(side, side.path('upper.db'))
  })
  both('the target main', async (side) => {
    await side.backup(filled(side, 8), side.path('main.db'), { target: 'main' })
    return count(side, side.path('main.db'))
  })
})

describe('arguments are checked at the call, in Node\'s order', () => {
  const asks = (build: (side: Side, db: Database) => unknown[], rows = 3) => async (side: Side): Promise<unknown> => side.backup(...build(side, filled(side, rows)))
  const withOptions = (options: unknown) => asks((side, db) => [db, side.path('o.db'), options])

  both('nothing at all', (side) => side.backup())
  both('a source that is undefined', (side) => side.backup(undefined, side.path('a.db')))
  both('a source that is null', (side) => side.backup(null, side.path('a.db')))
  both('a source that is a string', (side) => side.backup(':memory:', side.path('a.db')))
  both('a source that is a number', (side) => side.backup(5, side.path('a.db')))
  both('a source that is closed', (side) => {
    const db = new side.Database(':memory:')
    db.close()
    return side.backup(db, side.path('a.db'))
  })
  both('a source that was never opened', (side) => side.backup(new side.Database(':memory:', { open: false }), side.path('a.db')))
  both('a closed source is named before a bad path', (side) => {
    const db = new side.Database(':memory:')
    db.close()
    return side.backup(db, 5)
  })
  both('a closed source is named before bad options', (side) => {
    const db = new side.Database(':memory:')
    db.close()
    return side.backup(db, side.path('a.db'), 5)
  })
  for (const [label, path] of [['missing', undefined], ['a number', 5], ['null', null], ['an object', {}], ['an array', []], ['a string with a null byte', 'a\0b'], ['bytes with a null byte', new Uint8Array([97, 0, 98])]] as const) {
    both(`a path that is ${label}`, asks((_side, db) => label === 'missing' ? [db] : [db, path]))
  }
  both('a URL of another scheme', asks((_side, db) => [db, new URL('http://example.test/x')]))
  both('a bad path is named before bad options', asks((_side, db) => [db, 5, 5]))

  for (const [label, options] of [['null', null], ['a number', 5], ['a string', 'x'], ['true', true]] as const) {
    both(`options that are ${label}`, withOptions(options))
  }
  both('options that are explicitly undefined: an error, as an object is required once an argument is given', withOptions(undefined))
  both('options that are an array', withOptions([]))
  both('options that are an empty object', withOptions({}))
  for (const [label, rate] of [['a string', 'x'], ['a fraction', 1.5], ['NaN', Number.NaN], ['Infinity', Infinity], ['past 2 ** 31 - 1', 2 ** 31], ['far past it', 2 ** 40], ['null', null], ['a bigint', 1n], ['a boolean', true]] as const) {
    both(`a rate that is ${label}`, withOptions({ rate }))
  }
  for (const rate of [5, -1, 2 ** 31 - 1, -(2 ** 31), 100]) both(`a rate of ${String(rate)}`, withOptions({ rate }))
  for (const [label, value] of [['a number', 5], ['null', null], ['an object', {}]] as const) {
    both(`a source that is ${label}`, withOptions({ source: value }))
    both(`a target that is ${label}`, withOptions({ target: value }))
  }
  for (const [label, value] of [['a string', 'x'], ['null', null], ['a number', 1], ['an object', {}]] as const) {
    both(`a progress that is ${label}`, withOptions({ progress: value }))
  }
  both('the rate is named before the source', withOptions({ source: 1, rate: 'x', target: 1, progress: 1 }))
  both('the source is named before the target', withOptions({ source: 1, target: 1, progress: 1 }))
  both('the source is named before the progress', withOptions({ source: 1, progress: 1 }))
  both('the target is named before the progress', withOptions({ target: 1, progress: 1 }))
  both('the target is named after the rate', withOptions({ rate: 'x', target: 1 }))
  both('the progress is named after the rate', withOptions({ progress: 1, rate: 'x' }))

  both('every option is read, in the order rate, source, target, progress', async (side) => {
    const seen: string[] = []
    const options = {
      get progress () { seen.push('progress'); return undefined },
      get target () { seen.push('target'); return undefined },
      get source () { seen.push('source'); return undefined },
      get rate () { seen.push('rate'); return undefined }
    }
    await side.backup(filled(side, 2), side.path('read.db'), options)
    return seen
  })
  it('an object that is not a database is refused where Node stops the process', () => {
    expect(() => backup({}, '/orivon/app/backups/x.db')).toThrow(expect.objectContaining({ name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "sourceDb" argument must be an instance of DatabaseSync.' }))
    expect(() => backup([], '/orivon/app/backups/x.db')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
    expect(() => backup(() => undefined, '/orivon/app/backups/x.db')).toThrow(expect.objectContaining({ code: 'ERR_INVALID_ARG_TYPE' }))
  })
  it('has Node\'s name and length', () => {
    expect([backup.name, backup.length]).toEqual([nodeBackup.name, nodeBackup.length])
  })
})

describe('a copy that cannot be made rejects, as Node\'s does', () => {
  both('into a folder that does not exist', (side) => side.backup(filled(side, 2), side.path('missing/x.db')))
  both('from a database the source does not hold', (side) => side.backup(filled(side, 2), side.path('x.db'), { source: 'nope' }))
  both('into a database the destination does not hold', (side) => side.backup(filled(side, 2), side.path('x.db'), { target: 'nope' }))
  both('a source with no name', (side) => side.backup(filled(side, 2), side.path('x.db'), { source: '' }))
  both('a target with no name', (side) => side.backup(filled(side, 2), side.path('x.db'), { target: '' }))
  both('an unknown source is named before an unknown target', (side) => side.backup(filled(side, 2), side.path('x.db'), { source: 'nope', target: 'nope' }))

  it('leaves no file behind when it fails', async () => {
    await expect(backup(filled(mine, 2), mine.path('x.db'), { source: 'nope' })).rejects.toMatchObject({ message: 'unknown database nope' })
    await expect(backup(filled(mine, 2), mine.path('missing/x.db'))).rejects.toMatchObject({ errcode: 14 })
    expect([...fs.files.keys()]).toEqual(['backups/keep.txt'])
  })
})

describe('where it differs from Node, as the table says', () => {
  const SOURCE = '/orivon/app/data/source.db'

  it('calls progress once, after the copy is made and before it replaces the destination, with the pages written and none remaining', async () => {
    const db = filled(mine, 300)
    const seen: unknown[] = []
    let atTheCall: number | undefined
    const pages = await backup(db, mine.path('p.db'), {
      rate: 1,
      progress: function (this: unknown, ...args: unknown[]) {
        seen.push([this, args])
        atTheCall = fs.files.has('backups/p.db') ? 1 : 0
      }
    })
    expect(seen).toEqual([[null, [{ totalPages: pages, remainingPages: 0 }]]])
    expect(atTheCall).toBe(0)
    expect(count(mine, mine.path('p.db'))).toBe(300)
  })

  it('does not wait for a progress callback that returns a promise', async () => {
    await expect(backup(filled(mine, 3), mine.path('p.db'), { progress: () => new Promise(() => undefined) })).resolves.toBeGreaterThan(0)
  })

  it('leaves the destination as it was when progress throws, and writes no other file', async () => {
    filled(mine, 2, '/orivon/app/backups/old.db').close()
    const before = fs.contents('backups/old.db')
    const stop = new Error('stop')
    await expect(backup(filled(mine, 40), mine.path('old.db'), { progress: () => { throw stop } })).rejects.toBe(stop)
    expect(fs.contents('backups/old.db')).toEqual(before)
    expect([...fs.files.keys()].some((key) => key.includes('backup-'))).toBe(false)
  })

  it('replaces a destination that is not a database, where Node rejects with "file is not a database"', async () => {
    writeFileSync(node.path('junk.db'), 'not a database at all')
    await expect(nodeCopy(filled(node, 3), node.path('junk.db'))).rejects.toMatchObject({ message: 'file is not a database', errcode: 26 })
    fs.files.set('backups/junk.db', { bytes: new TextEncoder().encode('not a database at all'), length: 21 })
    await backup(filled(mine, 3), mine.path('junk.db'))
    expect(count(mine, mine.path('junk.db'))).toBe(3)
  })

  it('accepts a rate of 0, where Node never finishes', async () => {
    await expect(backup(filled(mine, 3), mine.path('r0.db'), { rate: 0 })).resolves.toBeGreaterThan(0)
  })

  it('refuses a source inside a transaction, with the engine\'s error code', async () => {
    const db = filled(mine, 3)
    db.exec('begin')
    db.exec("insert into t (body) values ('pending')")
    await expect(backup(db, mine.path('tx.db'))).rejects.toMatchObject({ code: 'ERR_SQLITE_ERROR', errcode: 1, message: 'cannot back up a database from within a transaction' })
    expect([...fs.files.keys()]).toEqual(['backups/keep.txt'])
    db.exec('rollback')
    await backup(db, mine.path('tx.db'))
    expect(count(mine, mine.path('tx.db'))).toBe(3)
  })

  it('refuses a destination that is a file the source has open, or its journal, however it is spelled', async () => {
    const db = filled(mine, 5, SOURCE)
    const before = fs.contents('data/source.db')
    for (const spelling of [SOURCE, 'data/source.db', './data/source.db', 'backups/../data/source.db', `${SOURCE}-journal`]) {
      await expect(backup(db, spelling), spelling).rejects.toMatchObject({ code: 'ERR_SQLITE_ERROR', message: 'cannot back up over a database this connection has open' })
    }
    expect(fs.contents('data/source.db')).toEqual(before)
  })

  it('copies a database in a file by VACUUM INTO, and one in memory from the engine\'s export', async () => {
    const calls = (): string[] => fs.calls.filter((call) => call.startsWith('open:'))
    const inFile = filled(mine, 20, SOURCE)
    await backup(inFile, mine.path('a.db'))
    const afterFile = calls().length
    await backup(filled(mine, 20), mine.path('b.db'))
    expect(calls().length).toBeGreaterThan(afterFile)
    expect(count(mine, mine.path('a.db'))).toBe(20)
    expect(count(mine, mine.path('b.db'))).toBe(20)
  })

  it('takes a source that is not closed by the copy, and leaves it usable', async () => {
    const db = filled(mine, 10, SOURCE)
    const before = fs.contents('data/source.db')
    await backup(db, mine.path('c.db'))
    expect(fs.contents('data/source.db')).toEqual(before)
    db.exec("insert into t (body) values ('later')")
    expect((db.prepare('select count(*) as n from t').get() as { n: number }).n).toBe(11)
  })

  it('is a snapshot of what was committed when it was asked for', async () => {
    const db = filled(mine, 10)
    const done = backup(db, mine.path('s.db'))
    db.exec("insert into t (body) values ('later')")
    await done
    expect(count(mine, mine.path('s.db'))).toBe(10)
  })

  it('refuses a destination outside the app\'s files', async () => {
    await expect(backup(filled(mine, 2), '/etc/orivon-backup-test.db')).rejects.toBeInstanceOf(Error)
    expect([...fs.files.keys()]).toEqual(['backups/keep.txt'])
  })

  it('where the page has no synchronous file calls, a file refuses by name and ":memory:" still answers', async () => {
    fs.uninstall()
    const db = filled(mine, 3)
    const refusal = await backup(db, mine.path('page.db')).catch((error: unknown) => error)
    expect(refusal).toMatchObject({ name: 'OrivonShimError', reason: 'not-built' })
    expect((refusal as Error).message).toMatch(/synchronous file calls/)
    await expect(backup(db, ':memory:')).resolves.toBeGreaterThan(0)
  })
})
