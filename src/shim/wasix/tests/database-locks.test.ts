// A program that locks a database as SQLite does (fixtures/database-locks.c) and `node:sqlite` in a thread of the same site: each keeps out what
// it keeps out on Linux, where both take the same record locks. SQLite itself on both sides, for minutes and killed at random, is
// ../../sqlite/tests/realm-stress.test.ts with STRESS_PROGRAM.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync as NodeDatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { originChannel } from '../../origin-channel.js'
import { timesOpen } from '../../sqlite/tests/support/windows-names.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import type { RunningKernel } from '../kernel/kernel.js'
import { fakeLocks, type FakeLocks } from './support/fake-locks.js'
import { fixture } from './support/fixture.js'
import { buildGuest } from './support/guest-bundle.mjs'
import { InputQueue, runProgram, type RunOptions } from './support/run-program.js'

const FOLDER = 'data'
const DB = `${FOLDER}/shared.sqlite3`
const require = createRequire(import.meta.url)
let scratch: string
let entry: string
let guestSource: string
let disk: RealDiskFs
let locks: FakeLocks
let ends: Array<() => Promise<unknown>>

beforeAll(async () => {
  const support = join(import.meta.dirname, '..', '..', 'sqlite', 'tests', 'support')
  const built = await esbuild.build({
    entryPoints: [join(support, 'lock-worker-entry.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: { '@sqlite.org/sqlite-wasm': require.resolve('@sqlite.org/sqlite-wasm/package.json').replace('package.json', 'dist/index.mjs') },
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" }
  })
  scratch = mkdtempSync(join(tmpdir(), 'orivon-database-locks-'))
  entry = join(scratch, 'worker.mjs')
  writeFileSync(entry, built.outputFiles[0]?.text ?? '')
  guestSource = await buildGuest(esbuild)
}, 60_000)
afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

const onDisk = <T>(use: (db: NodeDatabaseSync) => T): T => {
  const db = new NodeDatabaseSync(join(disk.root, DB))
  try { return use(db) } finally { db.close() }
}
beforeEach(async () => {
  disk = await createRealDiskFs()
  mkdirSync(join(disk.root, FOLDER))
  onDisk((db) => { db.exec('create table t (id integer primary key, body text)') })
  locks = fakeLocks()
  ends = []
  over = undefined
})
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  await disk.cleanup()
})

interface Thread { call (op: string, ...args: unknown[]): Promise<unknown>, end (): Promise<void> }

/** `node:sqlite` in a thread. */
async function thread (): Promise<Thread> {
  const { port1, port2 } = new MessageChannel()
  const server = serveOrivon(port1 as unknown as globalThis.MessagePort, disk.orivon)
  const worker = new Worker(entry, { workerData: { port: port2, wasmPath: require.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'), timing: {} }, transferList: [port2 as never] })
  const waiting = new Map<number, { resolve: (value: unknown) => void, reject: (error: unknown) => void }>()
  await new Promise<void>((resolve, reject) => {
    worker.once('error', reject)
    worker.on('message', (message: { ready?: true, id?: number, value?: unknown, error?: { message: string, errcode?: number } }) => {
      if (message.ready === true) { resolve(); return }
      const asked = waiting.get(message.id ?? -1)
      waiting.delete(message.id ?? -1)
      if (message.error === undefined) asked?.resolve(message.value)
      else asked?.reject(Object.assign(new Error(message.error.message), { errcode: message.error.errcode }))
    })
  })
  let id = 0
  const made: Thread = {
    call: async (op, ...args) => await new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject })
      worker.postMessage({ id, op, args })
    }),
    end: async () => { await worker.terminate(); await server.dispose(); port1.close() }
  }
  ends.push(made.end)
  return made
}

interface Running { readonly input: InputQueue, says (text: string): Promise<void>, text (): string, readonly ended: Promise<string>, kernel (): RunningKernel }

let over: RunOptions['over']

function start (...args: string[]): Running {
  let text = ''
  let kernel!: RunningKernel
  const listening = new Set<() => void>()
  const input = new InputQueue()
  const ended = runProgram(fixture('database-locks'), {
    guestSource, dir: disk.root, locks: locks.manager, cwd: `/${FOLDER}`, stdin: input, args: ['database-locks', `/${DB}`, ...args],
    onStart: (started) => { kernel = started },
    ...(over === undefined ? {} : { over }),
    stdout: (data) => { text += new TextDecoder().decode(data); for (const each of listening) each() }
  }).then(() => text)
  ends.push(async () => { kernel?.close(); await ended.catch(() => {}) })
  return {
    ended,
    input,
    text: () => text,
    kernel: () => kernel,
    says: async (wanted) => {
      await new Promise<void>((resolve) => {
        const look = (): void => { if (text.includes(wanted)) { listening.delete(look); resolve() } }
        listening.add(look)
        look()
      })
    }
  }
}
const run = async (...args: string[]): Promise<string> => {
  const program = start(...args)
  program.input.end()
  return await program.ended
}
const line = new TextEncoder().encode('\n')
const version = async (db: Thread): Promise<number> => ((await db.call('all', 'pragma user_version')) as Array<{ user_version: number }>)[0]?.user_version ?? -1

describe('a program and node:sqlite on one database', () => {
  it.each([
    ['shared', { reads: true, begins: true, writes: false }],
    ['reserved', { reads: true, begins: false, writes: false }],
    ['pending', { reads: true, begins: false, writes: false }],
    ['exclusive', { reads: false, begins: false, writes: false }]
  ] as const)('a program that holds %s keeps out what it keeps out on Linux', async (level, allowed) => {
    const db = await thread()
    await db.call('open', DB)
    await db.call('all', 'select * from t')
    const program = start('hold', level)
    await program.says(`holds ${level}`)
    const works = async (sql: string): Promise<boolean> => await db.call('exec', sql).then(() => true, (error: { errcode?: number }) => { expect(error.errcode).toBe(5); return false })
    expect({
      reads: await works('select * from t'),
      begins: await works('begin immediate; rollback'),
      writes: await works("insert into t (body) values ('x')")
    }).toEqual(allowed)
    program.input.push(line)
    await program.says('let go')
    // Nothing is held once the program has been told so.
    await db.call('exec', "insert into t (body) values ('after')")
    program.input.end()
    await program.ended
  })

  it('a transaction of node:sqlite keeps a program out, and lets it read', async () => {
    const db = await thread()
    await db.call('open', DB)
    await db.call('exec', "begin immediate; insert into t (body) values ('open')")
    expect(await run('hold', 'reserved', 'reserved', 'get')).toContain('reserved: Resource temporarily unavailable')
    expect(await run('reserved', 'get')).toBe('reserved: yes\n0\n')
    await db.call('exec', 'commit')
    expect(await run('reserved', 'hold', 'exclusive')).toContain('holds exclusive')
  })

  it('a program does not end a write-ahead log that node:sqlite has open, reading or not', async () => {
    const db = await thread()
    await db.call('open', DB)
    await db.call('exec', "pragma journal_mode = wal; insert into t (body) values ('in the log')")
    expect(await run('hold', 'end')).toContain('end: Resource temporarily unavailable')
    await db.call('exec', "insert into t (body) values ('after')")
    await db.call('close')
    expect(await run('hold', 'end')).toContain('holds end')
    expect(onDisk((it) => it.prepare('select body from t').all())).toEqual([{ body: 'in the log' }, { body: 'after' }])
  })

  it('each sees what the other committed', async () => {
    const db = await thread()
    await db.call('open', DB)
    expect(await version(db)).toBe(0)
    expect(await run('add', '3', 'get')).toBe('added\n3\n')
    expect(await version(db)).toBe(3)
    const program = start('get', 'hold', 'shared', 'get')
    await program.says('holds shared')
    program.input.push(line)
    await program.says('let go')
    await db.call('exec', 'pragma user_version = 40')
    expect(await run('get')).toBe('40\n')
    program.input.end()
    expect(await program.ended).toMatch(/^3\n/)
  })

  it('lose no commit where both write at once', async () => {
    const [one, two] = [await thread(), await thread()]
    const bump = async (db: Thread, times: number): Promise<void> => {
      await db.call('open', DB, { timeout: 20_000 })
      for (let i = 0; i < times; i++) {
        await db.call('exec', 'begin immediate')
        await db.call('exec', `pragma user_version = ${String(await version(db) + 1)}`)
        await db.call('exec', 'commit')
      }
    }
    await Promise.all([run('add', '60'), run('add', '60'), bump(one, 40), bump(two, 40)])
    expect(onDisk((db) => db.prepare('pragma user_version').get())).toEqual({ user_version: 200 })
  }, 120_000)

  it('a program that is killed lets go of what it held', async () => {
    const db = await thread()
    await db.call('open', DB)
    const program = start('hold', 'exclusive')
    await program.says('holds exclusive')
    program.kernel().close()
    await program.ended
    await db.call('exec', "insert into t (body) values ('after')")
  })

  it('the folder both meet in is not shown to a program, and goes with its last one', async () => {
    const program = start('get', 'ls', 'hold', 'shared')
    await program.says('holds shared')
    expect(program.text()).toBe('0\nshared.sqlite3\nholds shared\n')
    expect(readdirSync(join(disk.root, FOLDER)).sort()).toEqual(['shared.sqlite3', 'shared.sqlite3.lock'])
    program.input.end()
    await program.ended
    expect(readdirSync(join(disk.root, FOLDER))).toEqual(['shared.sqlite3'])
  })

  it.runIf(process.platform === 'linux')('a program gives the file back on Windows when a page wants its name, and opens it again by that', async () => {
    const page = originChannel<string>('orivon.sqlite.name-wanted')
    ends.push(async () => { page.close(); vi.unstubAllGlobals() })
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const file = join(disk.root, DB)
    const program = start('add', '3', 'hold', 'shared', 'get')
    await program.says('holds shared')
    expect(timesOpen(file)).toBeGreaterThan(0)
    page.postMessage(`${DB}-journal`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(timesOpen(file)).toBeGreaterThan(0)
    page.postMessage(DB)
    await vi.waitFor(() => { expect(timesOpen(file)).toBe(0) }, 5000)
    program.input.push(line)
    expect(await program.ended).toBe('added\nholds shared\nlet go\n3\n')
  })

  it.runIf(process.platform === 'linux')('a program that a writer keeps out does not have the file open on Windows, and reads what was written then', async () => {
    ends.push(async () => { vi.unstubAllGlobals() })
    vi.stubGlobal('navigator', { platform: 'Win32' })
    const db = await thread()
    await db.call('open', DB)
    await db.call('exec', 'begin exclusive; pragma user_version = 41')
    const before = timesOpen(join(disk.root, DB))
    const program = start('hold', 'shared', 'get')
    await program.says('shared: Resource temporarily unavailable')
    expect(timesOpen(join(disk.root, DB))).toBe(before)
    await db.call('exec', 'commit')
    program.input.push(line)
    expect((await program.ended).split('\n').at(-2)).toBe('41')
  })

  it('a program that removed its database removes the folder it was in', async () => {
    expect(await run('get', 'rm')).toBe('0\nrmdir: ok\n')
    expect(existsSync(join(disk.root, FOLDER))).toBe(false)
  })

  it('a database where no folder can be made is the programs\' own', async () => {
    const refuse = async (): Promise<never> => { throw Object.assign(new Error('no'), { name: 'OrivonError', code: 'denied', platformCode: 'EACCES' }) }
    over = (fs) => ({ ...fs, mkdir: refuse })
    expect(await run('add', '3', 'get', 'reserved')).toBe('added\n3\nreserved: no\n')
  })
})
