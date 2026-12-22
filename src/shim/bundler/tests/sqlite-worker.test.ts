// A program that runs in a Worker (a thread, a forked or spawned child) and opens a database in its first statement, in
// each format a port builds: it imports nothing for the engine, and reads what Node then reads in the same file.

import * as esbuild from 'esbuild'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { afterAll, describe, expect, it } from 'vitest'
import { createRealDiskFs } from '../../tests/support/real-disk-fs.js'
import { serveOrivon } from '../../worker/orivon-server.js'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const dir = mkdtempSync(join(tmpdir(), 'orivon-sqlite-worker-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const wasm = createRequire(import.meta.url).resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')

const BODY = `
const db = new DatabaseSync('a.db')
db.exec('create table t (x); insert into t values (1), (2)')
globalThis.report(db.prepare('select sum(x) as s from t').get().s)
db.close()
`
const PROGRAMS = {
  esm: `import { DatabaseSync } from 'node:sqlite'\n${BODY}`,
  cjs: `const { DatabaseSync } = require('node:sqlite')\n${BODY}`,
  iife: `const { DatabaseSync } = require('node:sqlite')\n${BODY}`,
  'better-sqlite3': `const Database = require('better-sqlite3')
const db = new Database('a.db')
db.exec('create table t (x)')
const insert = db.prepare('insert into t values (?)')
db.transaction((rows) => { for (const row of rows) insert.run(row) })([1, 2])
globalThis.report(db.prepare('select sum(x) as s from t').pluck().get())
db.close()
`
}

/** The Worker's globals: no document, the site's synchronous calls, the engine served. It loads the bundle as the runtime does, by import(). */
const HARNESS = `
import { readFileSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { createOrivonClient } from ${JSON.stringify(join(import.meta.dirname, '../../worker/orivon-client.ts'))}

globalThis.orivon = createOrivonClient(workerData.port)
// The runtime's own location is its blob URL; it says where the program is served.
globalThis.location = { href: 'blob:https://app.example/0' }
globalThis[Symbol.for('orivon.shim.script-url')] = workerData.url
globalThis.fetch = async () => new Response(readFileSync(workerData.wasm), { headers: { 'content-type': 'application/wasm' } })
globalThis.report = (value) => { parentPort.postMessage({ sum: value }) }
await import(workerData.url)
await globalThis[Symbol.for('orivon.shim.sync-held')]
`

async function inWorker (bundle: string, root: Awaited<ReturnType<typeof createRealDiskFs>>): Promise<unknown> {
  const harness = join(dir, 'harness.mjs')
  await esbuild.build({ stdin: { contents: HARNESS, resolveDir: dir, loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', outfile: harness, logLevel: 'silent' })
  const { port1, port2 } = new MessageChannel()
  const server = serveOrivon(port1 as unknown as globalThis.MessagePort, root.orivon)
  const worker = new Worker(harness, { workerData: { port: port2, url: `file://${bundle}`, wasm }, transferList: [port2 as never] })
  try {
    return await new Promise((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', (code) => { reject(new Error(`the Worker ended with ${String(code)} and no answer`)) })
    })
  } finally {
    await worker.terminate()
    await server.dispose()
  }
}

describe('a Worker program that opens a database at its first statement', () => {
  it.each(['esm', 'cjs'] as const)('asks for the engine beside the page\'s bundle, from a child\'s folder too (%s)', async (format) => {
    const built = await esbuild.build({ stdin: { contents: PROGRAMS.esm, resolveDir: dir }, bundle: true, write: false, format, platform: 'browser', logLevel: 'silent', plugins: [orivonShimPlugin()] })
    const address = /new URL\("sqlite3\.wasm", (.+?)\)\.href/.exec(built.outputFiles[0]!.text)![1]!.replace(/import\.meta\.url|__orivonEngineUrl/, 'at')
    const asked = (at: string): string => new URL('sqlite3.wasm', new Function('at', `return ${address}`)(at) as string).href
    expect(['https://a.example/page.js', 'https://a.example/orivon-child/db.mjs', 'https://a.example/app/orivon-child/src/db.mjs'].map(asked))
      .toEqual(['https://a.example/sqlite3.wasm', 'https://a.example/sqlite3.wasm', 'https://a.example/app/sqlite3.wasm'])
  })

  it.each([['esm', 'esm'], ['cjs', 'cjs'], ['iife', 'iife'], ['better-sqlite3', 'iife'], ['better-sqlite3', 'esm'], ['better-sqlite3', 'cjs']] as const)('%s, built as %s', async (name, format) => {
    const root = await createRealDiskFs()
    const entry = join(dir, `${name}-${format}.js`)
    const outfile = join(dir, `${name}-${format}.out.mjs`)
    writeFileSync(entry, PROGRAMS[name])
    await esbuild.build({ entryPoints: [entry], absWorkingDir: dir, bundle: true, platform: 'browser', format, outfile, logLevel: 'silent', plugins: [orivonShimPlugin()] })
    // The engine names Worker scripts of its own, which are no children of the app.
    expect(existsSync(join(dir, 'orivon-child'))).toBe(false)
    try {
      expect(await inWorker(outfile, root)).toEqual({ sum: 3 })
      const db = new DatabaseSync(join(root.root, 'a.db'))
      expect(db.prepare('select sum(x) as s from t').get()).toEqual({ s: 3 })
      db.close()
    } finally {
      await root.cleanup()
    }
  }, 90_000)
})
