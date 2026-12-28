// A database on a page's main thread, over the page's open files with the synchronous helper and without it: what is
// on the disk after a page killed in mid-commit, a helper that dies, a reload and a second writer. Node's own
// node:sqlite reads what is left.

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPage, type Page } from '../../fs/tests/support/page-sync-agent.js'
import type { WorkerLike, ToWorker } from '../../worker/protocol.js'
import { SYNCHRONOUS } from '../../worker/sync-channel.js'

// Every test starts a helper's thread and many run a commit dozens of times over.
vi.setConfig({ testTimeout: 120_000 })

const require = createRequire(import.meta.url)
const wasmPath = require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
const DB = 'app.sqlite3'
let root: string
let scratch: string
let peer: string
let page: Page | undefined
/** What the kill switch counts: every call by path that changes the disk, and every message to the helper. */
let kill: { at: number, seen: number }

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-page-peer-'))
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'page-peer-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  peer = join(scratch, 'peer.mjs')
  writeFileSync(peer, built.outputFiles[0]?.text ?? '')
})
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orivon-sqlite-page-')); kill = { at: Infinity, seen: 0 }; vi.resetModules() })
afterEach(async () => {
  await page?.close()
  page = undefined
  vi.restoreAllMocks()
  delete (globalThis as { document?: unknown }).document
  delete (globalThis as { addEventListener?: unknown }).addEventListener
  rmSync(root, { recursive: true, force: true })
})

const killed = (): void => {
  if (kill.seen++ >= kill.at) throw new Error('the page was killed')
}

interface Realm {
  readonly DatabaseSync: typeof import('../database.js').DatabaseSync
  readonly agent: typeof import('../../fs/sync-agent.js')
}

/** A fresh realm of one page: its own modules, its own helper when `helper`. */
async function realm (helper: boolean, options: { readonly dies?: string } = {}): Promise<Realm> {
  vi.resetModules()
  await page?.close()
  page = openPage(root, options)
  const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: Record<string, (...args: unknown[]) => unknown> }> }).orivon[SYNCHRONOUS]!.fs
  for (const name of ['writeFile', 'mkdir', 'rm', 'rename']) {
    const real = twin[name]!
    twin[name] = (...args) => { killed(); return real(...args) }
  }
  const engine = await import('../engine.js')
  const { readFileSync } = await import('node:fs')
  await engine.loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
  const { DatabaseSync } = await import('../database.js')
  const agent = await import('../../fs/sync-agent.js')
  vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
  if (helper) {
    agent.startSyncAgent((url) => {
      const worker: WorkerLike = page!.create(url)
      const post = worker.postMessage.bind(worker)
      worker.postMessage = (message: ToWorker) => {
        if (message.type === 'ipc' && (message.message as { op?: string }).op !== 'hello') killed()
        post(message)
      }
      return worker
    })
    await agent.syncAgentReady()
  }
  return { DatabaseSync, agent }
}

const settle = async (ms = 60): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms))

/** What Node's own SQLite finds in a copy of what is on the disk, its journal played back. */
function onDisk (name = DB): { integrity: string, rows: number } {
  const copy = mkdtempSync(join(tmpdir(), 'orivon-sqlite-page-check-'))
  try {
    mkdirSync(join(copy, name, '..'), { recursive: true })
    for (const file of [name, `${name}-journal`]) if (existsSync(join(root, file))) copyFileSync(join(root, file), join(copy, file))
    const db = new NodeDatabaseSync(join(copy, name))
    const { integrity_check: integrity } = db.prepare('pragma integrity_check').get() as { integrity_check: string }
    const { n } = db.prepare('select count(*) as n from t').get() as { n: number }
    db.close()
    return { integrity, rows: n }
  } finally {
    rmSync(copy, { recursive: true, force: true })
  }
}

function seed (rows: number): void {
  const db = new NodeDatabaseSync(join(root, DB))
  db.exec('create table t (id integer primary key, body text)')
  db.exec('begin')
  const insert = db.prepare('insert into t (body) values (?)')
  for (let i = 0; i < rows; i++) insert.run('s'.repeat(300))
  db.exec('commit')
  db.close()
}

const count = (db: InstanceType<Realm['DatabaseSync']>): number => (db.prepare('select count(*) as n from t').get() as { n: number }).n

/** A transaction that changes old pages and adds new ones, spilling the page cache as it goes. */
function change (db: InstanceType<Realm['DatabaseSync']>, cachePages = 4): void {
  db.exec(`pragma cache_size = ${String(cachePages)}; begin`)
  db.exec("update t set body = 'u' || body where id % 7 = 0")
  const insert = db.prepare('insert into t (body) values (?)')
  for (let i = 0; i < 60; i++) insert.run('n'.repeat(300))
  db.exec('commit')
}

describe.each([['with the helper', true], ['without the helper', false]] as const)('a database on the page %s', (_name, helper) => {
  it('is a file Node reads, and nothing is left beside it', async () => {
    const { DatabaseSync } = await realm(helper)
    const db = new DatabaseSync(DB)
    db.exec('create table t (id integer primary key, body text)')
    db.prepare('insert into t (body) values (?)').run('a')
    change(db)
    expect(count(db)).toBe(61)
    db.close()
    await settle()
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 61 })
    expect(readdirSync(root).filter((name) => !name.startsWith('.'))).toEqual([DB])
  })

  it('keeps a database whose folder is named like a lock folder', async () => {
    const { DatabaseSync } = await realm(helper)
    mkdirSync(join(root, 'project.lock'))
    const db = new DatabaseSync('project.lock/data.db')
    db.exec('create table t (id integer primary key, body text)')
    db.prepare('insert into t (body) values (?)').run('a')
    change(db)
    expect(count(db)).toBe(61)
    db.close()
    await settle()
    expect(onDisk('project.lock/data.db')).toEqual({ integrity: 'ok', rows: 61 })
  })

  it.each([
    ['delete', ''],
    ['truncate', ''],
    ['persist', ''],
    ['delete', 'pragma synchronous = off'],
    ['delete', 'pragma locking_mode = exclusive']
  ])('a page killed at any call of a commit leaves the old state or the new one (journal %s %s)', async (mode, extra) => {
    seed(120)
    const before = join(scratch, `seed-${String(helper)}.db`)
    copyFileSync(join(root, DB), before)
    const run = async (at: number): Promise<{ calls: number, committed: boolean }> => {
      rmSync(root, { recursive: true, force: true })
      root = mkdtempSync(join(tmpdir(), 'orivon-sqlite-page-'))
      copyFileSync(before, join(root, DB))
      kill = { at: Infinity, seen: 0 }
      const { DatabaseSync } = await realm(helper)
      const db = new DatabaseSync(DB)
      db.exec(`pragma journal_mode = ${mode}; ${extra}`)
      kill = { at, seen: 0 }
      let committed = true
      try { change(db) } catch { committed = false }
      const calls = kill.seen
      // What was posted before the death is still carried out; nothing after it is.
      await settle()
      return { calls, committed }
    }
    const { calls } = await run(Infinity)
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 180 })
    const stride = Math.max(1, Math.floor(calls / 25))
    for (let at = 0; at < calls; at += at > calls - 8 ? 1 : stride) {
      const { committed } = await run(at)
      const found = onDisk()
      expect({ at, ...found }).toEqual({ at, integrity: 'ok', rows: committed ? 180 : found.rows === 180 ? 180 : 120 })
    }
    // The next page opens what the last one left, a journal included.
    kill = { at: Infinity, seen: 0 }
    await run(calls >> 1)
    kill = { at: Infinity, seen: 0 }
    const { DatabaseSync } = await realm(helper)
    const db = new DatabaseSync(DB, { timeout: 100 })
    rmSync(join(root, `${DB}.lock`), { recursive: true, force: true })
    expect([120, 180]).toContain(count(db))
    expect(db.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    db.close()
    await settle()
    expect(onDisk().integrity).toBe('ok')
  }, 120_000)

  it('a reload during a long transaction loses that transaction only, and the next page is not locked out', async () => {
    seed(100)
    const listeners: Array<(event: object) => void> = []
    Object.assign(globalThis, { document: {}, addEventListener: (name: string, listener: (event: object) => void) => { if (name === 'pagehide') listeners.push(listener) } })
    const first = await realm(helper)
    // The helper is given a `create` of its own here, so the page it stands for is not a document.
    const db = new first.DatabaseSync(DB)
    db.exec('pragma cache_size = 4; begin')
    const insert = db.prepare('insert into t (body) values (?)')
    for (let i = 0; i < 200; i++) insert.run('r'.repeat(300))
    first.agent.pageHiding(false)
    for (const listener of listeners) listener({ persisted: false })
    await settle()
    const second = await realm(helper)
    const again = new second.DatabaseSync(DB)
    expect(count(again)).toBe(100)
    expect(again.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    again.exec("insert into t (body) values ('after')")
    again.close()
    await settle()
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 101 })
  })

  // The stand-in disk is the host's, and Windows refuses to replace an open file.
  it.skipIf(process.platform === 'win32')('a Worker writing the same database at once loses no row of either', async () => {
    seed(1)
    const { DatabaseSync } = await realm(helper)
    const worker = new Worker(peer, { workerData: { root, wasmPath, path: DB, rows: 40 } })
    const said = (word: string): Promise<void> => new Promise((resolve, reject) => {
      worker.on('message', (message) => { if (message === word) resolve() })
      worker.on('error', reject)
    })
    const done = said('done')
    await said('ready')
    const db = new DatabaseSync(DB, { timeout: 30_000 })
    const insert = db.prepare('insert into t (body) values (?)')
    for (let i = 0; i < 40; i++) {
      insert.run(`page ${i}`)
      await settle(i % 7)
    }
    await done
    await settle(200)
    expect(count(db)).toBe(81)
    db.close()
    await settle()
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 81 })
  }, 90_000)
})

describe('what only one route does', () => {
  it('holds a database over 2 MiB open with the helper, and refuses it by name without', async () => {
    seed(9000)
    expect(statSync(join(root, DB)).size).toBeGreaterThan(2 * 1024 * 1024)
    const without = await realm(false)
    expect(() => new without.DatabaseSync(DB)).toThrow(expect.objectContaining({ message: expect.stringContaining('over 2 MiB') as string }))
    const held = await realm(true)
    const db = new held.DatabaseSync(DB)
    // A cache that holds the whole file: a small one spills, and syncs, thousands of times over a file this size, which a
    // busy disk turns into minutes. The spilling commit is what the tests of a small database above do.
    change(db, 2000)
    db.close()
    await settle()
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 9060 })
  }, 60_000)

  it('without the helper, growing past 2 MiB is "database or disk is full" and the database stays as it was', async () => {
    seed(10)
    const { DatabaseSync } = await realm(false)
    const db = new DatabaseSync(DB)
    db.exec('pragma cache_size = 4')
    expect(() => { db.exec('begin'); const insert = db.prepare('insert into t (body) values (?)'); for (let i = 0; i < 9000; i++) insert.run('g'.repeat(300)); db.exec('commit') })
      .toThrow(expect.objectContaining({ errcode: 13 }))
    if (db.isTransaction) db.exec('rollback')
    expect(count(db)).toBe(10)
    db.close()
    expect(onDisk()).toEqual({ integrity: 'ok', rows: 10 })
  })

  it('without the helper, the database is replaced by a rename, and no journal is written', async () => {
    seed(10)
    const { DatabaseSync } = await realm(false)
    const db = new DatabaseSync(DB)
    const twin = (globalThis as unknown as { orivon: Record<symbol, { fs: { rename: (from: string, to: string) => void } }> }).orivon[SYNCHRONOUS]!.fs
    const rename = vi.spyOn(twin, 'rename')
    db.exec("insert into t (body) values ('one')")
    // The lock is renames inside its own folder; the database takes its new content by one.
    expect(rename.mock.calls.filter(([, to]) => !to.startsWith(`${DB}.lock/`))).toEqual([[`${DB}.orivon-shim-commit`, DB]])
    expect(existsSync(join(root, `${DB}-journal`))).toBe(false)
    db.close()
  })

  it.each([['the database', DB], ['the journal', `${DB}-journal`]])('a helper that dies in the middle of writing %s: the commit throws or is whole, and the database is sound', async (_what, dies) => {
    seed(120)
    const { DatabaseSync } = await realm(true, { dies })
    const real = performance.now.bind(performance)
    const start = real()
    // The page waits a minute for a helper that is silent: here a second.
    vi.spyOn(performance, 'now').mockImplementation(() => start + (real() - start) * 60)
    const db = new DatabaseSync(DB)
    let committed = true
    try { change(db) } catch { committed = false }
    await settle()
    const found = onDisk()
    expect(found.integrity).toBe('ok')
    expect(committed ? [180] : [120, 180]).toContain(found.rows)
    vi.mocked(performance.now).mockRestore()
    const next = await realm(false)
    rmSync(join(root, `${DB}.lock`), { recursive: true, force: true })
    const again = new next.DatabaseSync(DB)
    expect(count(again)).toBe(found.rows)
    expect(again.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    again.close()
  }, 90_000)
})
