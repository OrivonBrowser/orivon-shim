// lock-stress.test.ts's thread on Node's own node:sqlite.

import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { loop } from './stress-loops.js'

const { path, role, ms } = workerData as { path: string, role: 'read' | 'write', ms: number }
const db = new DatabaseSync(path, { timeout: 5000 })
await loop(db, role, ms, (tally) => { parentPort?.postMessage({ tally }) })
db.close()
parentPort?.postMessage({ over: true })
