// Four threads that read and one that writes on one database for a while, any
// of them killed at random and replaced, on this module and on Node's own
// node:sqlite. No reader may see half a transaction, and the file must be whole
// at the end. STRESS_MS sets how long each side runs.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import { SCHEMA, type Tally } from './support/stress-loops.js'

const DB = 'stress.sqlite3'
const DURATION = Number(process.env['STRESS_MS'] ?? 8000)
const ROLES = ['write', 'read', 'read', 'read', 'read'] as const
const require = createRequire(import.meta.url)
let scratch: string

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-stress-'))
  for (const [name, source] of [['shim', 'lock-worker-entry.ts'], ['node', 'node-stress-entry.ts']] as const) {
    const built = await esbuild.build({
      entryPoints: [join(import.meta.dirname, 'support', source)],
      bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
      alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
    })
    writeFileSync(join(scratch, `${name}.mjs`), built.outputFiles[0]?.text ?? '')
  }
})
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

interface Thread { readonly over: Promise<void>, kill: () => Promise<void> }
type Start = (role: 'read' | 'write', ms: number, tally: (tally: Tally) => void) => Promise<Thread>

/** Runs the five threads until the time is up, killing one at random now and then and starting another in its place. */
async function run (start: Start): Promise<{ read: Tally, write: Tally, killed: number }> {
  const sum = { read: { done: 0, busy: 0, torn: 0, errors: [] as string[] }, write: { done: 0, busy: 0, torn: 0, errors: [] as string[] } }
  const until = Date.now() + DURATION
  const add = (role: 'read' | 'write') => (tally: Tally): void => {
    sum[role].done += tally.done
    sum[role].busy += tally.busy
    sum[role].torn += tally.torn
    sum[role].errors.push(...tally.errors)
  }
  const threads = await Promise.all(ROLES.map(async (role) => await start(role, DURATION, add(role))))
  let killed = 0
  while (Date.now() < until - 2000) {
    await new Promise((resolve) => setTimeout(resolve, 300 + Math.random() * 1200))
    const victim = Math.random() < 0.4 ? 0 : 1 + Math.floor(Math.random() * 4)
    await threads[victim]?.kill()
    killed++
    const role = ROLES[victim] ?? 'read'
    threads[victim] = await start(role, Math.max(until - Date.now(), 0), add(role))
  }
  await Promise.all(threads.map(async (thread) => { await thread.over; await thread.kill() }))
  return { ...sum, killed }
}

/** The file at `path` as Node's own sqlite finds it. */
function whole (path: string): unknown[] {
  const db = new NodeDatabaseSync(path)
  const found = [db.prepare('pragma integrity_check').get(), db.prepare('select (select count(*) from t) - (select total from counter) as lost').get()]
  db.close()
  return found
}

const SOUND = [expect.objectContaining({ integrity_check: 'ok' }), expect.objectContaining({ lost: 0 })]

describe.each(['delete', 'wal'])(`four readers and a writer, killed at random, for ${String(DURATION)} ms, with journal_mode = %s`, (mode) => {
  it('Node\'s own sqlite: no torn read, a whole file', async () => {
    const path = join(scratch, `${mode}-${DB}`)
    const seed = new NodeDatabaseSync(path)
    seed.exec(`pragma journal_mode = ${mode}; ${SCHEMA}`)
    seed.close()
    const result = await run(async (role, ms, tally) => {
      const worker = new Worker(join(scratch, 'node.mjs'), { workerData: { path, role, ms }, execArgv: ['--disable-warning=ExperimentalWarning'] })
      const over = new Promise<void>((resolve) => {
        worker.on('message', (message: { tally?: Tally }) => { if (message.tally === undefined) resolve(); else tally(message.tally) })
      })
      return { over, kill: async () => { await worker.terminate() } }
    })
    process.stderr.write(`node ${mode} ${JSON.stringify(summary(result))}\n`)
    expect([result.read.torn, result.read.errors, result.write.errors]).toEqual([0, [], []])
    expect(whole(path)).toEqual(SOUND)
  }, DURATION + 60_000)

  it('this module: no torn read, a whole file', async () => {
    const disk = await createRealDiskFs()
    const seed = new NodeDatabaseSync(join(disk.root, DB))
    seed.exec(`pragma journal_mode = ${mode}; ${SCHEMA}`)
    seed.close()
    const wasmPath = require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
    const result = await run(async (role, ms, tally) => {
      const { port1, port2 } = new MessageChannel()
      const server = serveOrivon(port1 as unknown as globalThis.MessagePort, disk.orivon)
      const worker = new Worker(join(scratch, 'shim.mjs'), { workerData: { port: port2, wasmPath, timing: { staleMs: 4000 } }, transferList: [port2 as never] })
      let ready: () => void = () => {}
      let over: () => void = () => {}
      const started = new Promise<void>((resolve) => { ready = resolve })
      const ended = new Promise<void>((resolve) => { over = resolve })
      worker.on('message', (message: { ready?: true, tally?: Tally, id?: number, error?: { message: string } }) => {
        if (message.ready === true) ready()
        else if (message.tally !== undefined) tally(message.tally)
        else if (message.id === 2) {
          if (message.error !== undefined) tally({ done: 0, busy: 0, torn: 0, errors: [`${role}: ${message.error.message}`] })
          over()
        }
      })
      await started
      worker.postMessage({ id: 1, op: 'open', args: [DB, { timeout: 5000 }] })
      worker.postMessage({ id: 2, op: 'stress', args: [role, ms] })
      return { over: ended, kill: async () => { await worker.terminate(); await server.dispose() } }
    })
    process.stderr.write(`shim ${mode} ${JSON.stringify(summary(result))}\n`)
    expect([result.read.torn, result.read.errors, result.write.errors]).toEqual([0, [], []])
    expect(result.read.done).toBeGreaterThan(0)
    expect(result.write.done).toBeGreaterThan(0)
    expect(whole(join(disk.root, DB))).toEqual(SOUND)
    await disk.cleanup()
  }, DURATION + 60_000)
})

function summary (result: { read: Tally, write: Tally, killed: number }): object {
  const short = ({ done, busy, torn, errors }: Tally): object => ({ done, busy, torn, errors: errors.length, first: errors.slice(0, 3) })
  return { killed: result.killed, read: short(result.read), write: short(result.write) }
}
