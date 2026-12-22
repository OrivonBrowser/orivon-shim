// A thread that writes rows to a database, one transaction each, for page.test.ts.

import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { installDiskSyncFs } from './disk-sync-fs.js'

const { root, wasmPath, path, rows } = workerData as { root: string, wasmPath: string, path: string, rows: number }
await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
installDiskSyncFs(root)
const db = new DatabaseSync(path, { timeout: 30_000 })
const insert = db.prepare('insert into t (body) values (?)')
parentPort?.postMessage('ready')
for (let i = 0; i < rows; i++) {
  insert.run(`peer ${i}`)
  // As a program that does other work between statements: the lock is then let go.
  await new Promise((resolve) => setTimeout(resolve, i % 5))
}
db.close()
parentPort?.postMessage('done')
