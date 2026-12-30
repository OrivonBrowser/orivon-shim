// The lock between threads, in real worker_threads that block on every file
// call, over a real folder: what forked children and Workers of one app do to
// one database. What a killed thread leaves is checked by Node's own
// node:sqlite.

import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { serveOrivon } from '../../worker/orivon-server.js'

const DB = 'shared.sqlite3'
const require = createRequire(import.meta.url)
let scratch: string
let entry: string
let disk: RealDiskFs
let threads: Array<{ end: () => Promise<void> }>
/** Set by a test: a write of this many bytes or more to the database file is never answered. */
let stall: (() => void) | undefined
/** Set by a test: how many of the next folders in the lock's folder Windows refuses to make, while one of that name is still going. */
let inUse = 0
/** What a call that meets such a file is told. */
let refusal = { code: 'denied', platformCode: 'EPERM' }

beforeAll(async () => {
  const built = await esbuild.build({
    entryPoints: [join(import.meta.dirname, 'support', 'lock-worker-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  scratch = mkdtempSync(join(tmpdir(), 'orivon-sqlite-locks-'))
  entry = join(scratch, 'worker.mjs')
  writeFileSync(entry, built.outputFiles[0]?.text ?? '')
})
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })
beforeEach(async () => { disk = await createRealDiskFs(); threads = []; stall = undefined; inUse = 0; refusal = { code: 'denied', platformCode: 'EPERM' } })
afterEach(async () => { for (const thread of threads) await thread.end(); await disk.cleanup() })

/** The disk, with a database write that can be made to hang: where a test stops a thread in mid-commit. */
function stalling (orivon: Orivon): Orivon {
  const open: Orivon['fs']['open'] = async (path, flags) => {
    const handle = await orivon.fs.open(path, flags)
    if (path !== DB) return handle
    let writes = 0
    return {
      ...handle,
      write: async (request) => {
        if (stall !== undefined && writes++ === 0) {
          // Half of the first write reaches the file: a torn commit.
          await handle.write({ position: request.position, data: request.data.subarray(0, request.data.length >> 1) })
          stall()
          return await new Promise<number>(() => {})
        }
        return await handle.write(request)
      }
    }
  }
  const mkdir: Orivon['fs']['mkdir'] = async (path, options) => {
    if (path.includes('.lock/') && inUse-- > 0) throw Object.assign(new Error('the filesystem operation failed'), { name: 'OrivonError', ...refusal })
    await orivon.fs.mkdir(path, options)
  }
  return { ...orivon, fs: { ...orivon.fs, open, mkdir } }
}

interface Thread {
  run: (op: string, ...args: unknown[]) => Promise<unknown>
  end: () => Promise<void>
}

async function thread (timing: object = {}): Promise<Thread> {
  const { port1, port2 } = new MessageChannel()
  const server = serveOrivon(port1 as unknown as globalThis.MessagePort, stalling(disk.orivon))
  const wasmPath = require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')
  const worker = new Worker(entry, { workerData: { port: port2, wasmPath, timing }, transferList: [port2 as never] })
  const waiting = new Map<number, (reply: { value?: unknown, error?: object }) => void>()
  let next = 0
  await new Promise<void>((resolve, reject) => {
    worker.once('error', reject)
    worker.on('message', (message: { ready?: true, id: number, value?: unknown, error?: object }) => {
      if (message.ready === true) resolve()
      else waiting.get(message.id)?.(message)
    })
  })
  let ended = false
  const made: Thread = {
    run: async (op, ...args) => {
      const id = ++next
      const reply = new Promise<{ value?: unknown, error?: object }>((resolve) => { waiting.set(id, resolve) })
      worker.postMessage({ id, op, args })
      const { value, error } = await reply
      return error ?? value
    },
    end: async () => {
      if (ended) return
      ended = true
      await worker.terminate()
      await server.dispose()
    }
  }
  threads.push(made)
  return made
}

const busy = { message: 'database is locked', errcode: 5 }
const COUNT = 'select count(*) as n from t'

async function seeded (timing?: object): Promise<[Thread, Thread]> {
  const a = await thread(timing)
  const b = await thread(timing)
  await a.run('open', DB)
  await a.run('exec', 'create table t (id integer primary key, body text); insert into t (body) values (1)')
  await b.run('open', DB)
  return [a, b]
}

describe('two threads on one database file', () => {
  it('each reads what the other committed, with no timeout set', async () => {
    const [a, b] = await seeded()
    expect(await b.run('all', COUNT)).toEqual([{ n: 1 }])
    await b.run('exec', 'insert into t (body) values (2)')
    expect(await a.run('all', COUNT)).toEqual([{ n: 2 }])
  })

  it('BEGIN IMMEDIATE against a writer is busy, and goes through once it commits', async () => {
    const [a, b] = await seeded()
    await a.run('exec', 'begin immediate')
    expect(await b.run('exec', 'begin immediate')).toEqual(busy)
    await a.run('exec', 'insert into t (body) values (2); commit')
    expect(await b.run('exec', 'begin immediate')).toBeUndefined()
    expect(await b.run('all', COUNT)).toEqual([{ n: 2 }])
    await b.run('exec', 'commit')
  })

  it('a reader beside BEGIN IMMEDIATE sees the committed rows at once', async () => {
    const [a, b] = await seeded()
    await a.run('exec', 'begin immediate; insert into t (body) values (2)')
    expect(await b.run('all', COUNT)).toEqual([{ n: 1 }])
    await a.run('exec', 'commit')
    expect(await b.run('all', COUNT)).toEqual([{ n: 2 }])
  })

  it('a file of the lock that is in use for a moment is asked for again, and one that stays so makes the lock busy', async () => {
    const [, b] = await seeded()
    inUse = Infinity
    expect(await b.run('exec', 'begin immediate')).toEqual(busy)
    inUse = 3
    expect(await b.run('exec', 'begin immediate; rollback')).toBeUndefined()
    expect(inUse).toBeLessThan(1)
    await b.run('close')
    await b.run('open', DB, { timeout: 5000 })
    // More tries than one call makes: `timeout` goes on where they end.
    inUse = 12
    expect(await b.run('exec', 'insert into t (body) values (2)')).toBeUndefined()
    expect(await b.run('all', COUNT)).toEqual([{ n: 2 }])
  })

  it('a call for the lock that the host did not carry out in time makes the lock busy too, and what fails for good says why', async () => {
    const [, b] = await seeded()
    refusal = { code: 'timeout', platformCode: 'ETIMEDOUT' }
    inUse = Infinity
    expect(await b.run('exec', 'begin immediate')).toEqual(busy)
    refusal = { code: 'limit', platformCode: 'ENOSPC' }
    expect(await b.run('exec', 'begin immediate')).toMatchObject({ errcode: 13 })
    refusal = { code: 'internal', platformCode: 'EIO' }
    expect(await b.run('exec', 'begin immediate')).toMatchObject({ message: 'disk I/O error', errcode: 3850 })
    inUse = 0
    expect(await b.run('exec', 'begin immediate; rollback')).toBeUndefined()
  })

  it('a commit is busy while another thread reads, and timeout waits it out', async () => {
    const [a, b] = await seeded()
    await b.run('exec', 'begin')
    await b.run('all', COUNT)
    await a.run('exec', 'begin immediate; insert into t (body) values (2)')
    expect(await a.run('exec', 'commit')).toEqual(busy)
    // PENDING: no new reader gets in ahead of the writer.
    const c = await thread()
    await c.run('open', DB, { timeout: 5000 })
    const waiting = c.run('all', COUNT)
    await new Promise((resolve) => setTimeout(resolve, 300))
    await b.run('exec', 'commit')
    expect(await a.run('exec', 'commit')).toBeUndefined()
    expect(await waiting).toEqual([{ n: 2 }])
  })

  it('a thread that blocks right after a statement holds nothing', async () => {
    const [a, b] = await seeded()
    await a.run('all', COUNT)
    const blocked = a.run('block', 1500)
    await new Promise((resolve) => setTimeout(resolve, 200))
    const from = performance.now()
    expect(await b.run('exec', 'insert into t (body) values (2)')).toBeUndefined()
    expect(performance.now() - from).toBeLessThan(1000)
    await blocked
  })

  it('a thread running statement after statement lets the other in between', async () => {
    const [a, b] = await seeded()
    await b.run('close')
    await b.run('open', DB, { timeout: 5000 })
    const loop = a.run('insertMany', 400)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const seen = await b.run('all', COUNT) as Array<{ n: number }>
    await loop
    // Some of its rows and not all: 401 are there at the end.
    expect(seen[0]?.n).toBeGreaterThan(0)
    expect(seen[0]?.n).toBeLessThan(401)
  }, 60_000)

  it('a thread stopped holding the lock is cleared on the attempt after its Web Lock came free', async () => {
    const [a, b] = await seeded()
    await a.run('exec', 'begin immediate; insert into t (body) values (2)')
    // The refusal is what starts b watching a's Web Lock.
    expect(await b.run('exec', 'begin immediate')).toEqual(busy)
    await a.end()
    // The attempt asks after the Web Lock again; the answer arrives once b is idle.
    await b.run('exec', 'begin immediate; rollback')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await b.run('exec', 'begin immediate; rollback')).toBeUndefined()
    expect(await b.run('all', COUNT)).toEqual([{ n: 1 }])
  })

  it.each([['full'], ['off']])('a thread stopped in mid-commit (synchronous = %s) leaves a database that recovers to the old state', async (synchronous) => {
    const a = await thread()
    await a.run('open', DB)
    await a.run('exec', 'create table t (id integer primary key, body text); create index t_body on t (body)')
    await a.run('exec', 'begin'); await a.run('insertMany', 200); await a.run('exec', 'commit')
    await a.run('exec', `pragma synchronous = ${synchronous}; begin; update t set body = body || 'z'`)
    const stalled = new Promise<void>((resolve) => { stall = resolve })
    void a.run('exec', 'commit')
    await stalled
    await a.end()
    stall = undefined
    expect(existsSync(join(disk.root, `${DB}-journal`))).toBe(true)

    // A thread that never saw the dead one alive has only its beat to go by.
    const b = await thread({ staleMs: 500 })
    await new Promise((resolve) => setTimeout(resolve, 700))
    await b.run('open', DB)
    expect(await b.run('all', 'pragma integrity_check')).toEqual([{ integrity_check: 'ok' }])
    expect(await b.run('all', "select count(*) as n from t where body like '%z'")).toEqual([{ n: 0 }])
    await b.run('close')
    const node = new NodeDatabaseSync(join(disk.root, DB))
    expect(node.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(node.prepare(COUNT).get()).toEqual({ n: 200 })
    node.close()
    expect(existsSync(join(disk.root, `${DB}.lock`))).toBe(false)
  }, 60_000)
})
