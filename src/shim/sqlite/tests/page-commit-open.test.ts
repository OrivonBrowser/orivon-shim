// A page without the synchronous helper commits by putting a new file in the database's place, which Windows refuses while
// anybody has it open: a thread of the page, a child, another tab. Each gives it back when the page asks. The other realms are
// threads with files of their own, and on Linux a stand-in refuses what Windows does (support/windows-names.ts).

import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPage, type Page } from '../../fs/tests/support/page-sync-agent.js'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { HoldData } from './support/page-thread-entry.js'
import { timesOpen, windowsNames } from './support/windows-names.js'

vi.setConfig({ testTimeout: 120_000 })

const require = createRequire(import.meta.url)
const wasmPath = require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
const DB = 'app.sqlite3'
const COMMITS = 20
let scratch: string
let entry: string
let root: string
let page: Page
let realms: Worker[]
let servers: Array<{ dispose: () => Promise<void> }>

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-commit-open-'))
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'page-thread-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  // The page's harness reads the helper's file two folders up from itself.
  mkdirSync(join(scratch, 'tests', 'support'), { recursive: true })
  entry = join(scratch, 'tests', 'support', 'realm.mjs')
  writeFileSync(entry, built.outputFiles[0]?.text ?? '')
  copyFileSync(join(import.meta.dirname, '..', '..', 'fs', 'sync-agent-worker.js'), join(scratch, 'sync-agent-worker.js'))
})
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })
beforeEach(() => { vi.stubGlobal('navigator', { platform: 'Win32' }); realms = []; servers = []; vi.resetModules() })
afterEach(async () => {
  for (const realm of realms) await realm.terminate()
  for (const server of servers) await server.dispose()
  await page.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { document?: unknown }).document
  delete (globalThis as { addEventListener?: unknown }).addEventListener
  rmSync(root, { recursive: true, force: true })
})

type Kind = 'a thread of the page' | 'a child' | 'another tab'

/** Says `word` to `realm`, and waits for an answer that begins with `answer`. */
async function told (realm: Worker, word: string | undefined, answer: string): Promise<string> {
  return await new Promise((resolve, reject) => {
    const listen = (message: string): void => {
      if (!message.startsWith(answer)) return
      realm.off('message', listen)
      realm.off('error', reject)
      resolve(message)
    }
    realm.on('error', reject)
    realm.on('message', listen)
    if (word !== undefined) realm.postMessage(word)
  })
}

/** The page's module, the realms beside it that have the database open, and what was refused. */
async function beside (kinds: readonly Kind[]): Promise<{ DatabaseSync: typeof import('../database.js').DatabaseSync, others: Worker[], told: { refused: number } }> {
  const disk = await createRealDiskFs()
  root = disk.root
  page = openPage(root)
  ;(globalThis as { document?: unknown }).document = {}
  const wait = await import('../../worker/page-wait.js')
  const sync = await import('../../fs/sync-orivon.js')
  const { serveOrivon } = await import('../../worker/orivon-server.js')
  wait.offerPageFs({ fs: sync.trySyncFs, forFiles: () => sync.syncFsForFiles('fs.open'), retried: sync.retriedSync })
  const { loadSqliteEngine } = await import('../engine.js')
  await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
  const { DatabaseSync } = await import('../database.js')
  for (const kind of kinds) {
    const data: HoldData = { root, wasmPath, path: DB, ms: 20, platform: 'Win32', tab: kind === 'another tab' }
    let realm: Worker
    if (kind === 'a thread of the page') {
      const { port1, port2 } = new MessageChannel()
      const mail = wait.createPageMail()
      servers.push(serveOrivon(port1, disk.orivon, undefined, mail))
      realm = new Worker(entry, { workerData: { ...data, served: { port: port2, mail } }, transferList: [port2 as never] })
    } else realm = new Worker(entry, { workerData: data })
    realms.push(realm)
    await told(realm, undefined, 'ready')
  }
  vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
  return { DatabaseSync, others: realms, told: windowsNames(page, root, DB) }
}

/** What Node's own SQLite finds in the file now, whoever has it open. */
function rows (): string[] {
  const db = new NodeDatabaseSync(join(root, DB), { readOnly: true })
  const found = (db.prepare('select body from t order by id').all() as Array<{ body: string }>).map(({ body }) => body)
  expect(db.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
  db.close()
  return found
}

const failureOf = (run: () => unknown): { message: string, errcode?: number } | undefined => {
  try { run() } catch (error) { return error as { message: string, errcode?: number } }
  return undefined
}

describe('a commit of a page over a database that is open in', () => {
  it.each<{ kinds: Kind[] }>([
    { kinds: ['a child'] }, { kinds: ['a thread of the page'] }, { kinds: ['another tab'] },
    { kinds: ['a child', 'another tab'] }, { kinds: ['a child', 'a child'] }, { kinds: ['a thread of the page', 'a child', 'another tab'] }
  ])('$kinds puts the new file in its place, each time, and all read it', async ({ kinds }) => {
    const { DatabaseSync, others, told: refusals } = await beside(kinds)
    const db = new DatabaseSync(DB, { timeout: 5000 })
    const wanted = kinds.map(() => 'first')
    for (let commit = 1; commit <= COMMITS; commit++) {
      db.prepare('insert into t (body) values (?)').run(`page ${String(commit)}`)
      wanted.push(`page ${String(commit)}`)
      for (const other of others) expect(await told(other, 'read', 'read')).toBe(`read ${String(wanted.length)}`)
      if (commit % 4 !== 0) continue
      for (const other of others) { await told(other, 'hold', 'let go'); wanted.push('held') }
      expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: wanted.length })
    }
    if (process.platform === 'linux') expect(refusals.refused).toBeGreaterThan(0)
    db.close()
    expect(rows()).toEqual(wanted)
  })

  it('a realm that asks for it while the page waits goes on with the new file', async () => {
    const { DatabaseSync, others } = await beside(['a child', 'another tab'])
    const db = new DatabaseSync(DB, { timeout: 5000 })
    let count = 2
    for (let commit = 0; commit < COMMITS; commit++) {
      const reads = others.map(async (other) => await told(other, 'read', 'read'))
      db.prepare("insert into t (body) values ('page')").run()
      count++
      for (const read of await Promise.all(reads)) expect([`read ${String(count - 1)}`, `read ${String(count)}`]).toContain(read)
    }
    db.close()
    expect(rows()).toHaveLength(count)
  })
})

// Only a system that refuses the rename has anything to say here.
describe.skipIf(process.platform === 'darwin')('a commit of a page over a database that a realm has open and does not give back', () => {
  it('waits, says that the database is locked, and leaves the file as it was', async () => {
    const { DatabaseSync, others: [child] } = await beside(['a child'])
    const db = new DatabaseSync(DB)
    const awake = told(child as Worker, undefined, 'awake')
    await told(child as Worker, 'sleep', 'sleeps')
    const from = performance.now()
    expect(failureOf(() => db.prepare("insert into t (body) values ('page')").run())).toMatchObject({ message: 'database is locked', errcode: 5 })
    expect(performance.now() - from).toBeGreaterThan(500)
    expect(performance.now() - from).toBeLessThan(2000)
    expect(rows()).toEqual(['first'])
    expect(existsSync(join(root, `${DB}.orivon-shim-commit`))).toBe(false)
    expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: 1 })
    await awake
    db.prepare("insert into t (body) values ('page')").run()
    expect(await told(child as Worker, 'read', 'read')).toBe('read 2')
    db.close()
    expect(rows()).toEqual(['first', 'page'])
  })

  it.each(['journal_mode = truncate', 'journal_mode = persist', 'journal_mode = memory', 'synchronous = off', 'locking_mode = exclusive'])('says so with %s too, and loses nothing', async (pragma) => {
    const { DatabaseSync, others: [child] } = await beside(['a child'])
    const db = new DatabaseSync(DB)
    db.exec(`pragma ${pragma}`)
    const awake = told(child as Worker, undefined, 'awake')
    await told(child as Worker, 'sleep', 'sleeps')
    expect(failureOf(() => db.prepare("insert into t (body) values ('page')").run())).toMatchObject({ message: 'database is locked', errcode: 5 })
    expect(rows()).toEqual(['first'])
    await awake
    db.prepare("insert into t (body) values ('after')").run()
    db.close()
    expect(rows()).toEqual(['first', 'after'])
    expect(await told(child as Worker, 'read', 'read')).toBe('read 2')
  })

  it.each(['commit', 'rollback'])('keeps the transaction, for a program that asks for its %s then', async (word) => {
    const { DatabaseSync, others: [child] } = await beside(['a child'])
    const db = new DatabaseSync(DB)
    const awake = told(child as Worker, undefined, 'awake')
    await told(child as Worker, 'sleep', 'sleeps')
    db.exec("begin; insert into t (body) values ('page')")
    expect(failureOf(() => { db.exec('commit') })).toMatchObject({ message: 'database is locked', errcode: 5 })
    expect(db.isTransaction).toBe(true)
    await awake
    db.exec(word)
    expect(db.isTransaction).toBe(false)
    const wanted = word === 'commit' ? ['first', 'page'] : ['first']
    expect(rows()).toEqual(wanted)
    expect(await told(child as Worker, 'read', 'read')).toBe(`read ${String(wanted.length)}`)
    db.close()
  })

  it('is not held up by one that has learnt of it: that has the file open in its transactions only', async () => {
    const { DatabaseSync, others: [child] } = await beside(['a child'])
    const db = new DatabaseSync(DB)
    for (let commit = 1; commit <= 3; commit++) {
      db.prepare("insert into t (body) values ('page')").run()
      await told(child as Worker, 'read', 'read')
      if (process.platform === 'linux') expect(timesOpen(join(root, DB))).toBe(0)
    }
    await told(child as Worker, 'sleep', 'sleeps')
    db.prepare("insert into t (body) values ('page')").run()
    db.close()
    expect(rows()).toHaveLength(5)
  })
})
