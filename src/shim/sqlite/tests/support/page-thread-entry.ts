// A thread of the page for page-wait.test.ts, whose files the page answers, or a realm with files of its own as a child
// has: it holds a write transaction for a while, each time it is told to.

import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { startSyncAgent, syncAgentReady } from '../../../fs/sync-agent.js'
import { openPage } from '../../../fs/tests/support/page-sync-agent.js'
import { createOrivonClient } from '../../../worker/orivon-client.js'
import type { PageMail } from '../../../worker/page-wait.js'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { installDiskSyncFs } from './disk-sync-fs.js'
import { saysPlatform } from './windows-names.js'

export interface HoldData {
  readonly root: string
  readonly wasmPath: string
  readonly path: string
  readonly ms: number
  /** What the realm is told of the system, instead of what it is. */
  readonly platform?: string
  /** It is a page of another tab, with its synchronous helper, and not a program. */
  readonly tab?: boolean
  readonly served?: { readonly port: MessagePort, readonly mail: PageMail }
}

const { root, wasmPath, path, ms, platform, tab, served } = workerData as HoldData
if (platform !== undefined) saysPlatform(platform)
await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
if (tab === true) {
  ;(globalThis as { document?: unknown }).document = {}
  const page = openPage(root)
  startSyncAgent(page.create)
  await syncAgentReady()
} else if (served === undefined) installDiskSyncFs(root)
else (globalThis as unknown as { orivon: unknown }).orivon = createOrivonClient(served.port, undefined, served.mail)
const db = new DatabaseSync(path)
db.exec("create table if not exists t (id integer primary key, body text); insert into t (body) values ('first')")
parentPort?.on('message', (word: unknown) => {
  if (word === 'read') {
    parentPort?.postMessage(`read ${String((db.prepare('select count(*) as n from t').get() as { n: number }).n)}`)
    return
  }
  if (word === 'sleep') {
    // In no transaction, and it hears nothing: the database stays open.
    db.prepare('select count(*) from t').get()
    parentPort?.postMessage('sleeps')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000)
    parentPort?.postMessage('awake')
    return
  }
  db.exec("begin immediate; insert into t (body) values ('held')")
  parentPort?.postMessage('holds')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  db.exec('commit')
  parentPort?.postMessage('let go')
})
parentPort?.postMessage('ready')
