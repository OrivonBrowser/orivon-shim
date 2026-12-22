// A page's program that names a database is built with the plugin and run as a page: it imports nothing for the engine
// or the helper. node:sqlite and better-sqlite3 write a file through the page's synchronous calls, and Node reads it.

import * as esbuild from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import { orivonShimPlugin } from '../esbuild-plugin.js'

const dir = mkdtempSync(join(tmpdir(), 'orivon-sqlite-build-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

const wasm = createRequire(import.meta.url).resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')

const PROGRAM = `
import { DatabaseSync } from 'node:sqlite'
import Database from 'better-sqlite3'
const first = new DatabaseSync('/orivon/app/a.db')
first.exec('create table t (x); insert into t values (1)')
first.close()
const second = new Database('a.db')
second.prepare('insert into t values (?)').run(2)
globalThis.report(second.prepare('select sum(x) as s from t').get().s)
second.close()
`

/** A page in a Node process: a synchronous channel with no \`open\` over a folder, no child host, and the engine's file served. */
const PAGE = (root: string): string => `
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const at = (path) => join(${JSON.stringify(root)}, path)
const call = (run) => { try { return run() } catch (error) {
  throw Object.assign(new Error(error.message), { name: 'OrivonError', code: error.code === 'ENOENT' ? 'notFound' : 'invalid', platformCode: error.code }) } }
const fs = {
  stat: (p) => call(() => { const s = statSync(at(p)); return { size: s.size, isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs } }),
  readFile: (p) => call(() => new Uint8Array(readFileSync(at(p)))),
  writeFile: (p, d) => call(() => { writeFileSync(at(p), d) }),
  mkdir: (p, o) => call(() => { mkdirSync(at(p), o) }),
  readdir: (p) => call(() => readdirSync(at(p))),
  rm: (p, o) => call(() => { rmSync(at(p), o) }),
  rename: (a, b) => call(() => { renameSync(at(a), at(b)) })
}
globalThis.orivon = { [Symbol.for('orivon.synchronous')]: { fs }, fs: {} }
globalThis.document = new EventTarget()
globalThis.window = globalThis
globalThis.addEventListener = () => {}
globalThis.removeEventListener = () => {}
globalThis.fetch = async () => new Response(readFileSync(${JSON.stringify(wasm)}), { headers: { 'content-type': 'application/wasm' } })
Atomics.wait = () => { throw new TypeError('Atomics.wait cannot be called in this context') }
globalThis.report = (value) => { process.stdout.write('sum=' + value + '\\n') }
await import('./app.mjs')
`

describe('a page program that names a database', () => {
  it('opens one at its first line, with nothing imported for the engine or the helper', async () => {
    const root = mkdtempSync(join(dir, 'disk-'))
    writeFileSync(join(dir, 'program.js'), PROGRAM)
    await esbuild.build({ entryPoints: [join(dir, 'program.js')], absWorkingDir: dir, bundle: true, platform: 'browser', format: 'esm', outfile: join(dir, 'app.mjs'), logLevel: 'silent', plugins: [orivonShimPlugin()] })
    writeFileSync(join(dir, 'page.mjs'), PAGE(root))
    const out = execFileSync(process.execPath, [join(dir, 'page.mjs')], { encoding: 'utf8', timeout: 60_000 })
    expect(out).toContain('sum=3')
    const db = new DatabaseSync(join(root, 'a.db'))
    expect(db.prepare('pragma integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(db.prepare('select count(*) as n from t').get()).toEqual({ n: 2 })
    db.close()
  }, 90_000)
})
