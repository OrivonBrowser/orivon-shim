// The browser ends while a program has a transaction open, and starts again at once: the realms of the last run are
// gone with no word, and the new one's first write is let in without waiting for their marks to grow old. A realm that
// lives keeps what it holds. Each run is a process of its own here, as each has lock managers of its own.

import { type ChildProcess, fork } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { lockTiming } from '../lock-timing.js'
import type { RestartData, RestartSays } from './support/restart-entry.js'

const require = createRequire(import.meta.url)
const DB = 'app.sqlite3'
/** A write that waits for the last run's marks to grow old takes `staleMs` at least; one let in at once is far from it on any computer. */
const WAITED_MS = lockTiming.staleMs / 2
let scratch: string
let entry: string
let root: string
let running: ChildProcess[]

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-restart-'))
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'restart-entry.ts')],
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
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'orivon-sqlite-run-')); running = [] })
afterEach(async () => { for (const each of running) await kill(each); rmSync(root, { recursive: true, force: true }) })

async function kill (run: ChildProcess): Promise<void> {
  if (run.exitCode !== null || run.signalCode !== null) return
  const exited = new Promise((resolve) => { run.once('exit', resolve) })
  run.kill('SIGKILL')
  await exited
}

type Start = Omit<RestartData, 'root' | 'wasmPath' | 'path'>

/** Starts a run of the browser with one realm in it, and gives what the realm said first. */
async function start (given: Start): Promise<{ readonly run: ChildProcess, readonly said: RestartSays }> {
  const data: RestartData = { root, path: DB, wasmPath: require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'), ...given }
  const run = fork(entry, [JSON.stringify(data)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  running.push(run)
  const said = await new Promise<RestartSays>((resolve, reject) => {
    run.once('message', (message) => { resolve(message as RestartSays) })
    run.once('exit', (code) => { reject(new Error(`the realm ended (${String(code)}) before it spoke`)) })
  })
  return { run, said }
}

/** What is on the disk, read by Node's own module once every realm is gone. */
function onDisk (): { readonly tags: string[], readonly integrity: string } {
  const db = new NodeDatabaseSync(join(root, DB))
  const tags = (db.prepare('select tag from t').all() as Array<{ tag: string }>).map(({ tag }) => tag)
  const { integrity_check: integrity } = db.prepare('pragma integrity_check').get() as { integrity_check: string }
  db.close()
  return { tags, integrity }
}

const CHILD: Start = { kind: 'child', does: 'hold' }
const PAGE: Start = { kind: 'page', manager: 'one', does: 'hold' }
const HELPED: Start = { kind: 'page with its helper', manager: 'one', does: 'hold' }

describe('after a run that ended with a transaction open', () => {
  it.each([
    ['a child after a child', CHILD, CHILD],
    ['a page after a page', PAGE, PAGE],
    ['a page with its helper after one', HELPED, HELPED],
    ['a page with its helper after a child', CHILD, HELPED]
  ])('%s writes at once, and the open rows are not there', async (_, last, next) => {
    const { run, said } = await start(last)
    expect(said).toMatchObject({ holds: true })
    await kill(run)
    // What makes this a test: the last run left its lock, and a journal where it writes one before it commits.
    expect(readdirSync(join(root, `${DB}.lock`))).toContain('w')
    if (last !== PAGE) expect(existsSync(join(root, `${DB}-journal`))).toBe(true)

    const { said: wrote } = await start({ ...next, does: 'write' })
    expect(wrote).toMatchObject({ rows: ['before', 'after'] })
    expect(wrote.ms).toBeLessThan(WAITED_MS)
    expect(onDisk()).toEqual({ tags: ['before', 'after'], integrity: 'ok' })
  })

  it('a child after a page, by what the page it was started from saw', async () => {
    await kill((await start(HELPED)).run)
    // The page of the new run opens another database only.
    const { said: { views = [] } } = await start({ ...HELPED, does: 'write', root: scratchRun() } as never)
    const { said: wrote } = await start({ kind: 'child', does: 'write', views })
    expect(wrote).toMatchObject({ rows: ['before', 'after'] })
    expect(wrote.ms).toBeLessThan(WAITED_MS)
  })
})

const scratchRun = (): string => mkdtempSync(join(scratch, 'run-'))

describe('a realm that lives keeps its lock', () => {
  it.each([['children', CHILD], ['pages', HELPED]])('from a later one of the same run: %s', async (_, kind) => {
    const { said } = await start({ ...kind, does: 'write beside a thread that holds' })
    expect(said).toMatchObject({ error: 'database is locked', errcode: 5 })
  })

  it('from one whose lock manager is another', async () => {
    await start(HELPED)
    const { said } = await start({ ...HELPED, manager: 'two', does: 'write' })
    expect(said).toMatchObject({ error: 'database is locked', errcode: 5 })
  })

  it('from a page that sees no child', async () => {
    await start(CHILD)
    const { said } = await start({ ...PAGE, does: 'write' })
    expect(said).toMatchObject({ error: 'database is locked', errcode: 5 })
  })
})
