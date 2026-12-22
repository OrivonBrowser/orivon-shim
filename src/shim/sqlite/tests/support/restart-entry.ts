// One realm of restart.test.ts, in a process of its own or a thread of one: it opens the database, and either leaves a
// transaction open or writes a row. Which lock manager it is of is what the test says, as its start would.

import { readFileSync } from 'node:fs'
import { Worker, parentPort, workerData } from 'node:worker_threads'
import { startSyncAgent, syncAgentReady } from '../../../fs/sync-agent.js'
import { openPage } from '../../../fs/tests/support/page-sync-agent.js'
import { type RealmView, realmsKnown, setRealmsKnown } from '../../../worker/realm-views.js'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { prepareRealm } from '../../realm-presence.js'
import { installDiskSyncFs } from './disk-sync-fs.js'

export interface RestartData {
  readonly root: string
  readonly wasmPath: string
  readonly path: string
  /** `child`: of the child host. Otherwise a page, whose lock manager is `manager`. */
  readonly kind: 'child' | 'page' | 'page with its helper'
  readonly manager?: string
  readonly views?: readonly RealmView[]
  readonly does: 'hold' | 'write' | 'write beside a thread that holds'
}
export interface RestartSays { readonly holds?: true, /** The Web Locks this thread holds. */ readonly locks?: ReadonlyArray<{ readonly name?: string }>, readonly rows?: string[], readonly error?: string, readonly errcode?: number, readonly ms?: number, readonly views?: readonly RealmView[] }

const data = (workerData ?? JSON.parse(process.argv[2] ?? '{}')) as RestartData
const say = (says: RestartSays): void => { if (parentPort === null) process.send?.(says); else parentPort.postMessage(says) }

setRealmsKnown({ hosted: data.kind === 'child', views: data.views ?? [] })
if (data.kind === 'child') installDiskSyncFs(data.root)
else {
  ;(globalThis as { document?: unknown }).document = {}
  const page = openPage(data.root)
  if (data.kind === 'page with its helper') {
    startSyncAgent(page.create)
    await syncAgentReady()
  }
}
if (data.does === 'write beside a thread that holds') {
  const holder = new Worker(new URL(import.meta.url), { workerData: { ...data, does: 'hold' } })
  const { locks: theirs = [] } = await new Promise<RestartSays>((resolve, reject) => { holder.once('message', resolve); holder.once('error', reject) })
  // A browser lists the locks of every realm of the site; Node lists a thread's own, and gives none that another holds.
  const query = navigator.locks.query.bind(navigator.locks)
  navigator.locks.query = async () => { const own = await query(); return { ...own, held: [...own.held ?? [], ...theirs] as never } }
}
await prepareRealm(data.kind === 'child' ? undefined : data.manager)
await loadSqliteEngine({ wasmBinary: readFileSync(data.wasmPath) })
if (data.does === 'hold') {
  const db = new DatabaseSync(data.path)
  db.exec("create table t (tag text, body text); insert into t values ('before', '')")
  // A page cache this small spills: the database holds pages of what never commits.
  db.exec('pragma cache_size = 4; begin immediate')
  const insert = db.prepare("insert into t values ('open', ?)")
  for (let i = 0; i < 60; i++) insert.run('x'.repeat(900))
  say({ holds: true, locks: ((await navigator.locks.query()).held ?? []).map(({ name = '' }) => ({ name })) })
  // Reachable from the timer: a connection nothing refers to is closed when it is collected, and lets its lock go.
  setInterval(() => db.isOpen, 1000)
} else {
  const from = performance.now()
  try {
    const db = new DatabaseSync(data.path)
    db.prepare("insert into t values ('after', '')").run()
    const ms = performance.now() - from
    const rows = (db.prepare('select tag from t').all() as Array<{ tag: string }>).map(({ tag }) => tag)
    db.close()
    say({ rows, ms, views: realmsKnown().views })
  } catch (error) {
    const { message, errcode } = error as { message: string, errcode: number }
    say({ error: message, errcode, ms: performance.now() - from, views: realmsKnown().views })
  }
}
