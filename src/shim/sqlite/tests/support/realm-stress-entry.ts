// One realm of realm-stress.test.ts, as a thread or as a process: a page (with
// or without its synchronous helper), a thread served by the test's event loop,
// or a forked child whose calls are answered where it runs. It writes tagged
// pairs of rows, reads snapshots, and says each tag only once its commit has
// returned.

import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { startSyncAgent, syncAgentReady } from '../../../fs/sync-agent.js'
import { openPage } from '../../../fs/tests/support/page-sync-agent.js'
import { createOrivonClient } from '../../../worker/orivon-client.js'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { lockTiming } from '../../lock-timing.js'
import { installDiskSyncFs } from './disk-sync-fs.js'
import { saysPlatform, windowsNames } from './windows-names.js'

export interface RealmData { kind: 'page' | 'page with its helper' | 'thread' | 'child', name: string, root: string, wasmPath: string, path: string, /** The least a row's text is long. */ row: number, /** Whether the program sets write-ahead mode. */ log: boolean, /** No file takes the name of an open one. */ windows: boolean, ms: number, staleMs: number, port?: MessagePort }
export interface RealmSays { committed?: string, read?: true, busy?: true, torn?: string, error?: string, over?: true }

const data = (workerData ?? JSON.parse(process.argv[2] ?? '{}')) as RealmData
const say = (message: RealmSays): void => { if (parentPort === null) process.send?.(message); else parentPort.postMessage(message) }
const turn = async (ms: number): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, ms)) }

if (data.windows) saysPlatform('Win32')
await loadSqliteEngine({ wasmBinary: readFileSync(data.wasmPath) })
Object.assign(lockTiming, { staleMs: data.staleMs })
if (data.kind === 'thread') (globalThis as unknown as { orivon: unknown }).orivon = createOrivonClient(data.port!)
else if (data.kind === 'child') installDiskSyncFs(data.root)
else {
  const page = openPage(data.root)
  if (data.windows) windowsNames(page, data.root, data.path)
  // A page's main thread may not block.
  Atomics.wait = (() => { throw new TypeError('Atomics.wait cannot be called in this context') }) as typeof Atomics.wait
  if (data.kind === 'page with its helper') {
    startSyncAgent(page.create)
    await syncAgentReady()
  }
}

let db: DatabaseSync | undefined
const until = Date.now() + data.ms
for (let round = 0; Date.now() < until; round++) {
  const chance = Math.random()
  try {
    if (db === undefined) {
      db = new DatabaseSync(data.path, { timeout: 4000 })
      if (data.log) db.exec('pragma journal_mode = wal')
    }
    if (chance < 0.5) {
      const tag = `${data.name}-${String(round)}`
      const many = Math.random() < 0.1
      // A page cache this small spills: the database is then written before the commit too.
      db.exec(`pragma cache_size = ${many ? 4 : 2000}; begin ${Math.random() < 0.5 ? 'immediate' : ''}`)
      if (Math.random() < 0.3) db.prepare('select count(*) from a').get()
      for (const table of ['a', 'b']) {
        const insert = db.prepare(`insert into ${table} (tag, body) values (?, ?)`)
        for (let i = 0; i < (many ? 30 : 1); i++) insert.run(tag, 'x'.repeat(data.row + round % (data.row * 4)))
      }
      db.exec(Math.random() < 0.1 ? 'rollback; begin; commit' : 'commit')
      if ((db.prepare('select count(*) as n from a where tag = ?').get(tag) as { n: number }).n !== 0) say({ committed: tag })
    } else if (data.log && chance < 0.53) {
      db.prepare(`pragma wal_checkpoint(${['passive', 'full', 'restart', 'truncate'][round % 4] ?? ''})`).get()
    } else if (chance < 0.95) {
      const found = db.prepare('select (select count(*) from a) as a, (select count(*) from b) as b, (select sum(length(body)) from a) as x, (select sum(length(body)) from b) as y').get() as { a: number, b: number, x: number, y: number }
      say(found.a === found.b && found.x === found.y ? { read: true } : { torn: JSON.stringify(found) })
    } else {
      db.close()
      db = undefined
    }
  } catch (error) {
    const { errcode, message, cause } = error as { errcode?: number, message: string, cause?: unknown }
    // A write whose snapshot is old, and a log being read again, are SQLite's own kinds of busy in write-ahead mode.
    if (((errcode ?? 0) & 0xff) === 5) say({ busy: true })
    else say({ error: `${data.kind}: ${message} (${String(errcode)}) ${String(cause ?? '')}` })
    if (db?.isTransaction === true) try { db.exec('rollback') } catch (again) { say({ error: `${data.kind}: rollback: ${(again as Error).message}` }) }
  }
  await turn(Math.random() * 6)
}
try { db?.close() } catch (error) { say({ error: `${data.kind}: close: ${(error as Error).message}` }) }
await turn(50)
say({ over: true })
if (parentPort === null) process.disconnect()
