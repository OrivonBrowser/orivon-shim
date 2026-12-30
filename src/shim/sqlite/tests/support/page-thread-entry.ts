// A thread of the page for page-wait.test.ts, whose files the page answers, or a realm with files of its own as a child
// has: it holds a write transaction for a while, each time it is told to.

import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { createOrivonClient } from '../../../worker/orivon-client.js'
import type { PageMail } from '../../../worker/page-wait.js'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { installDiskSyncFs } from './disk-sync-fs.js'

export interface HoldData {
  readonly root: string
  readonly wasmPath: string
  readonly path: string
  readonly ms: number
  readonly served?: { readonly port: MessagePort, readonly mail: PageMail }
}

const { root, wasmPath, path, ms, served } = workerData as HoldData
await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
if (served === undefined) installDiskSyncFs(root)
else (globalThis as unknown as { orivon: unknown }).orivon = createOrivonClient(served.port, undefined, served.mail)
const db = new DatabaseSync(path)
db.exec("create table if not exists t (id integer primary key, body text); insert into t (body) values ('first')")
parentPort?.on('message', () => {
  db.exec("begin immediate; insert into t (body) values ('held')")
  parentPort?.postMessage('holds')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  db.exec('commit')
  parentPort?.postMessage('let go')
})
parentPort?.postMessage('ready')
