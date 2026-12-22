// A thread that runs database commands one message at a time, for
// lock-threads.test.ts: each is `{ id, op, args }`, answered with its value or
// its error.

import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { createOrivonClient } from '../../../worker/orivon-client.js'
import { DatabaseSync } from '../../database.js'
import { loadSqliteEngine } from '../../engine.js'
import { lockTiming } from '../../lock-timing.js'
import { loop } from './stress-loops.js'

const { port, wasmPath, timing } = workerData as { port: MessagePort, wasmPath: string, timing: Partial<typeof lockTiming> }
await loadSqliteEngine({ wasmBinary: readFileSync(wasmPath) })
;(globalThis as unknown as { orivon: unknown }).orivon = createOrivonClient(port)
Object.assign(lockTiming, timing)

let db: DatabaseSync
const ops: Record<string, (...args: never[]) => unknown> = {
  open: (path: string, options?: object) => { db = options === undefined ? new DatabaseSync(path) : new DatabaseSync(path, options) },
  exec: (sql: string) => { db.exec(sql) },
  all: (sql: string) => db.prepare(sql).all(),
  insertMany: (rows: number) => {
    const insert = db.prepare('insert into t (body) values (?)')
    for (let i = 0; i < rows; i++) insert.run('y'.repeat(400))
  },
  close: () => { db.close() },
  stress: async (role: 'read' | 'write', ms: number) => {
    await loop(db, role, ms, (tally) => { parentPort?.postMessage({ tally }) })
    db.close()
  },
  // Stops the thread's event loop where it is.
  block: (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
}

parentPort?.on('message', ({ id, op, args }: { id: number, op: string, args: never[] }) => {
  const answer = (value: unknown): void => { parentPort?.postMessage({ id, value }) }
  const refuse = (error: unknown): void => {
    const { message, errcode } = error as { message: string, errcode?: number }
    parentPort?.postMessage({ id, error: { message, errcode } })
  }
  try {
    const value = ops[op]?.(...args)
    if (value instanceof Promise) value.then(() => { answer(undefined) }, refuse)
    else answer(value)
  } catch (error) {
    refuse(error)
  }
})
parentPort?.postMessage({ ready: true })
