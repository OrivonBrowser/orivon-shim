// One site built by every bundler this package has a plugin for. Each line of `report` is one thing the program saw; the
// builds are held to each other. The first calls stand at the top, as an ordinary program writes them.
import { execFileSync, execSync, fork, spawn, spawnSync } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Worker as Thread } from 'node:worker_threads'
import './style.css'

const report = {}
globalThis.siteReport = { lines: report, done: false }
const says = (value) => value instanceof Error ? `${value.name} ${value.code ?? ''} ${value.message}` : value
const at = (name, run) => { try { report[name] = says(run()) } catch (error) { report[name] = says(error) } }

const PROGRAM = '/threads.wasm'
const text = (result) => result.error === undefined ? `${result.status} ${String(result.stdout).trim()}` : says(result.error)
at('spawnSync', () => text(spawnSync(PROGRAM, ['4'], { encoding: 'utf8' })))
at('execFileSync', () => execFileSync(PROGRAM, ['2'], { encoding: 'utf8' }).trim())
at('execSync', () => execSync('echo from the shell', { encoding: 'utf8' }).trim())
at('spawnSync node -p', () => text(spawnSync(process.execPath, ['-p', '6 * 7'], { encoding: 'utf8' })))
at('spawnSync node script', () => text(spawnSync('node', [path.join(import.meta.dirname, 'print.js'), 'x'], { encoding: 'utf8' })))
at('sqlite', () => { const db = new DatabaseSync(':memory:'); return db.prepare('select 40 + 2 as n').get().n })
at('large file', () => {
  fs.writeFileSync('large.bin', Buffer.alloc(3 * 1024 * 1024, 7))
  return fs.readFileSync('large.bin').reduce((sum, byte) => sum + byte, 0)
})
at('refused starts', () => {
  const code = (run) => { try { const { error } = run(); return `error ${error?.code}` } catch (error) { return `threw ${error.message}` } }
  fs.writeFileSync('a-file', '')
  const cwd = '/orivon/app/a-file'
  return [
    code(() => spawn(PROGRAM, [], { cwd })), code(() => spawnSync(PROGRAM, [], { cwd })), code(() => execFileSync(PROGRAM, [], { cwd })), code(() => fork('./src/child.js', { cwd })),
    code(() => spawn(PROGRAM, [], { stdio: [99] })), code(() => spawn(PROGRAM, [], { stdio: ['pipe', 'pipe', 'pipe', 99] })), code(() => spawnSync(PROGRAM, [], { stdio: [99] }))
  ].join(', ')
})
at('environment', () => { process.env.SET_HERE = 'yes'; return [process.env.SET_HERE, typeof process.env.HOME, process.env.NODE_ENV === undefined].join(' ') })
at('dirname', () => import.meta.dirname)
at('file url', () => fileURLToPath(import.meta.url))
document.addEventListener('DOMContentLoaded', () => { report.DOMContentLoaded = 'heard' })
window.addEventListener('load', () => { report.load = 'heard' })

/** A child's messages and output until it has closed. */
async function talk (child) {
  const out = []
  child.on('message', (message) => { out.push(JSON.stringify(message)); child.disconnect?.() })
  child.stdout?.on('data', (data) => out.push(String(data).trim()))
  child.stderr?.on('data', (data) => out.push(`stderr ${String(data).trim().slice(0, 300)}`))
  const [code, signal] = await once(child, 'close')
  return `${out.join(' ')} (${code ?? signal})`
}
const later = async (name, run) => {
  let limit
  const late = new Promise((resolve) => { limit = setTimeout(() => { resolve('nothing within 40 s') }, 40_000) })
  try { report[name] = says(await Promise.race([run(), late])) } catch (error) { report[name] = says(error) }
  clearTimeout(limit)
}

async function rest () {
  await later('fork', async () => { const child = fork(path.join(import.meta.dirname, 'child.js'), ['one'], { env: { ...process.env, GIVEN: 'by the page' } }); child.send({ ask: 1 }); return await talk(child) })
  await later('no such folder', async () => await talk(spawn(PROGRAM, ['1'], { cwd: '/orivon/app/nowhere' }).on('error', ({ code }) => { report['no such folder is'] = code })))
  await later('fork by URL', async () => { const child = fork(fileURLToPath(new URL('./child.js', import.meta.url)), ['two']); child.send({ ask: 2 }); return await talk(child) })
  await later('spawn node', async () => await talk(spawn(process.execPath, [path.join(import.meta.dirname, 'print.js'), 'spawned'])))
  await later('spawn', async () => await talk(spawn(PROGRAM, ['8'])))
  await later('thread', async () => {
    const thread = new Thread(new URL('./thread.js', import.meta.url), { workerData: 5 })
    const [message] = await once(thread, 'message')
    return JSON.stringify(message)
  })
  await later('page Worker', async () => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => { resolve(JSON.stringify(data)) }
      worker.onerror = (event) => { reject(new Error(event.message || 'the Worker did not load')) }
    })
  })
  await later('context', async () => {
    const store = new AsyncLocalStorage()
    return await store.run('kept', async () => { await null; return store.getStore() })
  })
  await later('better-sqlite3', async () => {
    const { default: Database } = await import('better-sqlite3')
    return new Database(':memory:').prepare('select 7 as n').get().n
  })
  await later('style', async () => getComputedStyle(document.body).color)
  globalThis.siteReport.done = true
}
void rest()
