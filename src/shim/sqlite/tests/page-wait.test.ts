// A page that waits in `timeout` for a lock: it answers the file calls of its own threads from inside the wait, so one that
// holds the lock can commit and let it go. A page is stood in for by an `Atomics.wait` that refuses, as a browser's does
// there; the thread is a real one, and its files are the page's.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPage, type Page } from '../../fs/tests/support/page-sync-agent.js'
import type { HoldData } from './support/page-thread-entry.js'

vi.setConfig({ testTimeout: 60_000 })

const require = createRequire(import.meta.url)
const wasmPath = require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
const DB = 'app.sqlite3'
/** The tests' setup says Linux, whose rules a real Windows disk does not keep: there every realm is told what it runs on. */
const SYSTEM = process.platform === 'win32' ? 'Win32' : undefined
let scratch: string
let entry: string
let root: string
let page: Page | undefined
let threads: Worker[]
let server: { dispose: () => Promise<void> } | undefined

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-page-wait-'))
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'page-thread-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  entry = join(scratch, 'thread.mjs')
  writeFileSync(entry, built.outputFiles[0]?.text ?? '')
})
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orivon-sqlite-wait-')); threads = []; held = new Map(); if (SYSTEM !== undefined) vi.stubGlobal('navigator', { platform: SYSTEM }); vi.resetModules() })
afterEach(async () => {
  for (const thread of threads) await thread.terminate()
  await server?.dispose()
  server = undefined
  await page?.close()
  page = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { document?: unknown }).document
  delete (globalThis as { addEventListener?: unknown }).addEventListener
  rmSync(root, { recursive: true, force: true })
})

/** How many handles the page holds for its threads of each file. */
let held: Map<string, number>

/** The page's asynchronous files, which its threads' calls are made on while it does not wait. */
function filesOf (folder: string): object {
  const at = (path: string): string => join(folder, path)
  const told = async <T>(run: () => Promise<T>): Promise<T> => {
    try { return await run() } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException
      throw Object.assign(new Error(message), { name: 'OrivonError', code: code === 'ENOENT' ? 'notFound' : 'invalid', platformCode: code })
    }
  }
  const shape = (s: Awaited<ReturnType<typeof stat>>): object => ({ size: Number(s.size), isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: Number(s.mtimeMs) })
  let ids = 0
  return {
    stat: async (path: string) => await told(async () => shape(await stat(at(path)))),
    readFile: async (path: string) => await told(async () => new Uint8Array(await readFile(at(path)))),
    writeFile: async (path: string, data: Uint8Array) => { await told(async () => { await writeFile(at(path), data) }) },
    mkdir: async (path: string, opts?: object) => { await told(async () => { await mkdir(at(path), opts) }) },
    readdir: async (path: string) => await told(async () => await readdir(at(path))),
    rm: async (path: string, opts?: object) => { await told(async () => { await rm(at(path), opts) }) },
    rename: async (from: string, to: string) => { await told(async () => { await rename(at(from), at(to)) }) },
    open: async (path: string, flags: string) => await told(async () => {
      const handle = await open(at(path), flags)
      held.set(path, (held.get(path) ?? 0) + 1)
      return {
        id: String(++ids),
        read: async ({ position, length }: { position: number, length: number }) => { const b = new Uint8Array(length); const { bytesRead } = await handle.read(b, 0, length, position); return b.slice(0, bytesRead) },
        write: async ({ position, data }: { position: number, data: Uint8Array }) => (await handle.write(data, 0, data.length, position)).bytesWritten,
        stat: async () => shape(await handle.stat()),
        truncate: async (length: number) => { await handle.truncate(length) },
        sync: async () => { await handle.sync() },
        close: async () => { held.set(path, (held.get(path) ?? 0) - 1); await handle.close() }
      }
    })
  }
}

/** `holdInWait`: the thread holds the database, and lets it go, all while the page waits. */
interface Holder { hold (): Promise<void>, holdInWait (): void, readonly said: string[] }

/** The page, and a realm beside it that has the database open and waits to be told to hold it. */
async function beside (helper: boolean, holder: 'its own thread' | 'a child', ms: number, platform = SYSTEM): Promise<{ DatabaseSync: typeof import('../database.js').DatabaseSync, holder: Holder }> {
  page = openPage(root)
  ;(globalThis as { document?: unknown }).document = {}
  const wait = await import('../../worker/page-wait.js')
  const sync = await import('../../fs/sync-orivon.js')
  const { serveOrivon } = await import('../../worker/orivon-server.js')
  wait.offerPageFs({ fs: sync.trySyncFs, forFiles: () => sync.syncFsForFiles('fs.open'), retried: sync.retriedSync })
  const { loadSqliteEngine } = await import('../engine.js')
  await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
  const { DatabaseSync } = await import('../database.js')
  if (helper) {
    const agent = await import('../../fs/sync-agent.js')
    agent.startSyncAgent(page.create)
    await agent.syncAgentReady()
  }
  const data: HoldData = { root, wasmPath, path: DB, ms, ...(platform === undefined ? {} : { platform }) }
  let thread: Worker
  if (holder === 'its own thread') {
    const { port1, port2 } = new MessageChannel()
    const mail = wait.createPageMail()
    server = serveOrivon(port1, { fs: filesOf(root) }, undefined, mail)
    thread = new Worker(entry, { workerData: { ...data, served: { port: port2, mail } }, transferList: [port2 as never] })
  } else thread = new Worker(entry, { workerData: data })
  threads.push(thread)
  const said: string[] = []
  thread.on('message', (message: string) => { said.push(message) })
  const heard = async (word: string): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const listen = (message: string): void => {
        if (message !== word) return
        thread.off('message', listen)
        thread.off('error', reject)
        resolve()
      }
      thread.on('error', reject)
      thread.on('message', listen)
    })
  }
  await heard('ready')
  vi.spyOn(Atomics, 'wait').mockImplementation(() => { throw new TypeError('Atomics.wait cannot be called in this context') })
  return {
    DatabaseSync,
    holder: {
      said,
      hold: async () => { const holds = heard('holds'); thread.postMessage('hold'); await holds },
      holdInWait: () => { thread.postMessage('hold'); wait.waitOnPage(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400) }
    }
  }
}

/** What Node's own SQLite finds once every realm is done. */
function rows (): string[] {
  const db = new NodeDatabaseSync(join(root, DB))
  const found = (db.prepare('select body from t order by id').all() as Array<{ body: string }>).map(({ body }) => body)
  db.close()
  return found
}

describe.each([['with the helper', true], ['without the helper', false]] as const)('a page %s that waits for a lock', (_, helper) => {
  it.each(['its own thread', 'a child'] as const)('gets it once %s commits, and both rows are there', async (who) => {
    const { DatabaseSync, holder } = await beside(helper, who, 300)
    const db = new DatabaseSync(DB, { timeout: 5000 })
    expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: 1 })
    await holder.hold()
    const from = performance.now()
    try {
      db.prepare("insert into t (body) values ('page')").run()
    } catch (error) {
      // SQLite says no more than that a call of the disk failed.
      throw new Error(`${String(error)}; the page's files answered: ${page?.failures.join(', ') ?? ''}`, { cause: error })
    }
    // It waited for the other's commit, and not for its own timeout.
    expect(performance.now() - from).toBeGreaterThan(100)
    expect(performance.now() - from).toBeLessThan(3000)
    db.close()
    expect(rows()).toEqual(['first', 'held', 'page'])
  })

  it('gives up at its timeout when its own thread holds on', async () => {
    const { DatabaseSync, holder } = await beside(helper, 'its own thread', 1500)
    const db = new DatabaseSync(DB, { timeout: 200 })
    await holder.hold()
    expect(() => { db.prepare("insert into t (body) values ('page')").run() }).toThrow('database is locked')
    // The thread was not disturbed: the page is back at its event loop when it commits.
    await vi.waitFor(() => { expect(holder.said).toContain('let go') }, 5000)
    db.close()
    expect(rows()).toEqual(['first', 'held'])
  })
})

describe('a database a thread of the page has open', () => {
  it.each([
    ['2 commits', 2, false],
    ['10 commits', 10, false],
    ['2 commits, opened again while the page waits', 2, true],
    ['10 commits, opened again while the page waits', 10, true]
  ] as const)('is given back for each of %s, where the system lets no file take the name of an open one', async (_, commits, inWait) => {
    // On Windows a thread learns to have the file open under a lock only (page-commit-open.test.ts): this one never does.
    const { DatabaseSync, holder } = await beside(false, 'its own thread', 10, 'Linux')
    let refused = 0
    const own = page as Page
    own.refuses = (name, path) => name === 'rename' && path.startsWith(`${DB}.`) && !path.includes('.lock') && (held.get(DB) ?? 0) > 0 ? (refused++, 'EPERM') : undefined
    const db = new DatabaseSync(DB, { timeout: 5000 })
    const wanted = ['first']
    const letGo = async (times: number): Promise<void> => { await vi.waitFor(() => { expect(holder.said.filter((word) => word === 'let go').length).toBe(times) }, 5000) }
    let holds = 0
    for (let commit = 1; commit <= commits; commit++) {
      expect(held.get(DB)).toBe(1)
      db.prepare('insert into t (body) values (?)').run(`page ${commit}`)
      wanted.push(`page ${commit}`)
      // Refused once, and never after the thread's file was given back.
      expect(refused).toBe(commit)
      expect(held.get(DB)).toBe(0)
      // The thread writes on, to the file that has the name now, and the page after it.
      if (inWait) {
        holder.holdInWait()
        await letGo(++holds)
        wanted.push('held')
      }
      await holder.hold()
      await letGo(++holds)
      wanted.push('held')
    }
    expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: wanted.length })
    db.close()
    expect(rows()).toEqual(wanted)
  })

  it('is never written whole, which a program or a child would find empty for a moment', async () => {
    const { holder } = await beside(false, 'its own thread', 10)
    const calls = (page as Page).calls
    calls.length = 0
    await holder.hold()
    await vi.waitFor(() => { expect(holder.said).toContain('let go') }, 5000)
    expect(calls).not.toContain('writeFile')
    expect(rows()).toEqual(['first', 'held'])
  })
})
