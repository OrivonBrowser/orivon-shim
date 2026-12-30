// Reference: Node on Linux.
// A page, two threads and two forked children that write and read one database
// at once, any of them killed at random and replaced. Every commit that
// returned is in the file at the end, no snapshot is torn, and nothing fails
// but with "database is locked". In write-ahead mode each program sets the mode
// at every opening, as programs do, and asks for a checkpoint now and then.
// STRESS_MS sets how long it runs.

import { fork } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import type { RunningKernel } from '../../wasix/kernel/kernel.js'
import { fakeLocks } from '../../wasix/tests/support/fake-locks.js'
import { buildGuest } from '../../wasix/tests/support/guest-bundle.mjs'
import { runProgram } from '../../wasix/tests/support/run-program.js'
import { lockTiming } from '../lock-timing.js'
import type { RealmData, RealmSays } from './support/realm-stress-entry.js'

const DB = 'stress.sqlite3'
const DURATION = Number(process.env['STRESS_MS'] ?? 6000)
/** How much longer a kind of realm that has not written yet may take: the others' kills can hold it off for the whole of DURATION. */
const LATE_MS = 45_000
/** A realm killed in another process holds what it held until its mark is this old. */
const STALE_MS = 3000
/** A WASIX program with SQLite of its own that writes the same pairs of rows (test/sqlite/README.md of the C library's tests says how it is built). */
const PROGRAM = process.env['STRESS_PROGRAM']
let guestSource = ''
const require = createRequire(import.meta.url)
let scratch: string
let entry: string

beforeAll(async () => {
  Object.assign(lockTiming, { staleMs: STALE_MS })
  if (PROGRAM !== undefined) guestSource = await buildGuest(esbuild)
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-realms-'))
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'realm-stress-entry.ts')],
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
afterEach(() => { vi.unstubAllGlobals() })
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

interface Running { readonly over: Promise<void>, kill: () => Promise<void> }

// A page without its helper keeps no write-ahead log.
describe.each([
  ['page', 'a journal', 'child'], ['page on Windows', 'a journal', 'child'], ['page with its helper', 'a journal', 'child'], ['page with its helper', 'a write-ahead log', 'child'],
  ...PROGRAM === undefined ? [] : [['page', 'a journal', 'program'], ['page on Windows', 'a journal', 'program'], ['page with its helper', 'a journal', 'program'], ['page with its helper', 'a write-ahead log', 'program']] as const
] as const)('a %s, two threads and two children, with %s, the last a %s', (first, mode, fifth) => {
  const windows = first === 'page on Windows'
  const page = windows ? 'page' : first
  it(`write at once for ${String(DURATION)} ms, killed at random, and lose nothing`, async () => {
    const disk = await createRealDiskFs()
    const seed = new NodeDatabaseSync(join(disk.root, DB))
    seed.exec('create table a (id integer primary key, tag text, body text); create table b (id integer primary key, tag text, body text); create index a_tag on a (tag)')
    seed.close()
    const committed = new Set<string>()
    const by: Record<string, number> = {}
    const tally = { read: 0, busy: 0, killed: 0, torn: [] as string[], errors: [] as string[] }
    let until = Date.now() + DURATION
    let count = 0

    // The programs' kernel runs in this thread.
    if (windows) vi.stubGlobal('navigator', { platform: 'Win32' })
    const locks = fakeLocks()
    const program = (): Running => {
      const name = `w${String(++count)}`
      let kernel: RunningKernel | undefined
      let text = ''
      const over = runProgram(readFileSync(PROGRAM ?? ''), {
        dir: disk.root, guestSource, locks: locks.manager, onStart: (started) => { kernel = started },
        args: ['stress', `/${DB}`, mode === 'a write-ahead log' ? 'wal' : 'delete', String(Math.max(until - Date.now(), 0)), name, 'mix', '4000'],
        stdout: (data) => {
          text += new TextDecoder().decode(data)
          const lines = text.split('\n')
          text = lines.pop() ?? ''
          for (const line of lines) {
            if (line.startsWith('c ')) { committed.add(line.slice(2)); by['program'] = (by['program'] ?? 0) + 1 }
            else if (line.startsWith('torn')) tally.torn.push(`program: ${line}`)
            else if (line.startsWith('end ')) process.stderr.write(`${line}\n`)
            else tally.errors.push(`program: ${line}`)
          }
        }
      }).then((result) => { if (result.stderr !== '' && !result.stderr.includes('a copy here')) process.stderr.write(result.stderr) }, () => {})
      return { over, kill: async () => { kernel?.close(); await over } }
    }
    const start = (kind: RealmData['kind'] | 'program'): Running => {
      if (kind === 'program') return program()
      const data: RealmData = {
        kind, name: `${kind[0] ?? ''}${String(++count)}`, root: disk.root, path: DB, staleMs: STALE_MS,
        // Without the helper a page holds a database of 2 MiB at most, which a minute of the longer rows passes.
        row: page === 'page' ? 40 : 220,
        log: mode === 'a write-ahead log',
        windows,
        wasmPath: require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'), ms: Math.max(until - Date.now(), 0)
      }
      let end = (): void => {}
      const over = new Promise<void>((resolve) => { end = resolve })
      const hear = (says: RealmSays): void => {
        if (says.committed !== undefined) { committed.add(says.committed); by[kind] = (by[kind] ?? 0) + 1 }
        if (says.read === true) tally.read++
        if (says.busy === true) tally.busy++
        if (says.torn !== undefined) tally.torn.push(says.torn)
        if (says.error !== undefined) tally.errors.push(says.error)
        if (says.over === true) end()
      }
      if (kind === 'child') {
        const child = fork(entry, [JSON.stringify(data)], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
        const exited = new Promise<void>((resolve) => { child.once('exit', () => { resolve(); end() }) })
        child.on('message', (message) => { hear(message as RealmSays) })
        return { over, kill: async () => { child.kill('SIGKILL'); await exited } }
      }
      const { port1, port2 } = new MessageChannel()
      const server = kind === 'thread' ? serveOrivon(port1 as unknown as globalThis.MessagePort, disk.orivon) : undefined
      const worker = new Worker(entry, { workerData: { ...data, ...(kind === 'thread' ? { port: port2 } : {}) }, transferList: kind === 'thread' ? [port2 as never] : [] })
      worker.on('message', hear)
      worker.on('error', (error) => { tally.errors.push(`${kind}: ${error.message}`); end() })
      return { over, kill: async () => { await worker.terminate(); await server?.dispose(); port1.close() } }
    }

    const kinds = (process.env['STRESS_KINDS']?.split(',') ?? [page, 'thread', 'thread', 'child', fifth]) as Array<RealmData['kind'] | 'program'>
    const realms = kinds.map(start)
    while (Date.now() < until - 1500) {
      await new Promise((resolve) => setTimeout(resolve, 500 + Math.random() * 1500))
      const victim = Math.floor(Math.random() * kinds.length)
      await realms[victim]?.kill()
      tally.killed++
      realms[victim] = start(kinds[victim] ?? 'thread')
    }
    await Promise.all(realms.map(async (each) => { await each.over; await each.kill() }))
    const last = Date.now() + LATE_MS
    for (let late = kinds.filter((kind) => by[kind] === undefined); late.length > 0 && Date.now() < last; late = kinds.filter((kind) => by[kind] === undefined)) {
      until = Date.now() + 2000
      await Promise.all(late.map(start).map(async (each) => { await each.over; await each.kill() }))
    }

    const db = new NodeDatabaseSync(join(disk.root, DB))
    const tags = (table: string): Set<string> => new Set((db.prepare(`select distinct tag from ${table}`).all() as Array<{ tag: string }>).map(({ tag }) => tag))
    const [a, b] = [tags('a'), tags('b')]
    const lost = [...committed].filter((tag) => !a.has(tag) || !b.has(tag))
    const { integrity_check: integrity } = db.prepare('pragma integrity_check').get() as { integrity_check: string }
    const uneven = db.prepare('select (select count(*) from a) - (select count(*) from b) as n').get()?.['n']
    db.close()
    process.stderr.write(`realms ${JSON.stringify({ page, mode, committed: committed.size, by, inFile: a.size, lost: lost.length, ...tally, torn: tally.torn.length, errors: tally.errors.length, first: tally.errors.slice(0, 3) })}\n`)
    expect({ lost, torn: tally.torn, errors: tally.errors, integrity, uneven }).toEqual({ lost: [], torn: [], errors: [], integrity: 'ok', uneven: 0 })
    for (const kind of new Set(kinds)) expect(by[kind] ?? 0).toBeGreaterThan(0)
    await disk.cleanup()
  }, DURATION + 90_000)
})
