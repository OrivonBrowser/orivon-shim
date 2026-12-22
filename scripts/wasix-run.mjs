#!/usr/bin/env node
// Runs a WASIX program on this host in plain Node:
//   node scripts/wasix-run.mjs [--dir <folder>] [--env K=V] [--cwd /p] [--serve <folder>] [--tty] [--argv0 <name>] <program.wasm> [args]
// The folder is the program's `/` (a new empty one without --dir). ORIVON_WASIX_TRACE=1 prints each call with its
// arguments and what it answered on stderr.
// It ends its programs when it is told to end (SIGTERM, SIGINT, SIGHUP) or the process that started it goes, so nothing
// is left behind holding a port. Windows tells neither.

import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import esbuild from 'esbuild'
import { buildGuest } from '../src/shim/wasix/tests/support/guest-bundle.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const harness = join(root, 'src/shim/wasix/tests/support/run-program.ts')

function usage () {
  process.stderr.write('usage: wasix-run.mjs [--dir <folder>] [--env K=V] [--cwd /p] [--serve <folder>] [--tty] [--argv0 <name>] <program.wasm> [args]\n')
  process.exit(64)
}

const options = { env: [] }
const argv = process.argv.slice(2)
let at = 0
for (; at < argv.length && argv[at].startsWith('--'); at++) {
  const flag = argv[at]
  if (flag === '--') { at++; break }
  if (flag === '--tty') { options.terminal = { columns: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 }; continue }
  const value = argv[++at]
  if (value === undefined) usage()
  if (flag === '--dir') options.dir = value
  else if (flag === '--env') options.env.push(value)
  else if (flag === '--cwd') options.cwd = value
  else if (flag === '--serve') options.serve = value
  else if (flag === '--argv0') options.argv0 = value
  else usage()
}
const file = argv[at]
if (file === undefined) usage()
options.args = [options.argv0 ?? file, ...argv.slice(at + 1)]

/** A line for each source file under `folder` and when it last changed: what a built bundle is named after. */
function sources (folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules') return []
    const path = join(folder, entry.name)
    return entry.isDirectory() ? sources(path) : [`${path} ${statSync(path).mtimeMs}`]
  })
}

/**
 * The kernel and the guest's script, built once for each state of the sources. Several runs may build at once: each
 * builds in a folder of its own and renames it into place, so none ever reads a half-written file.
 */
async function bundledHarness () {
  const key = createHash('sha256').update([root, ...sources(join(root, 'src'))].join('\n')).digest('hex').slice(0, 16)
  const folder = join(tmpdir(), `orivon-wasix-run-${key}`)
  if (!existsSync(folder)) {
    const building = mkdtempSync(`${folder}-`)
    await esbuild.build({ entryPoints: [harness], bundle: true, platform: 'node', format: 'esm', target: 'es2022', outfile: join(building, 'harness.mjs'), logLevel: 'error', absWorkingDir: root })
    writeFileSync(join(building, 'guest.js'), await buildGuest(esbuild))
    try {
      renameSync(building, folder)
    } catch {
      // Another run renamed its own, built from the same sources, first.
      rmSync(building, { recursive: true, force: true })
    }
  }
  return { module: await import(pathToFileURL(join(folder, 'harness.mjs')).href), guestSource: readFileSync(join(folder, 'guest.js'), 'utf8') }
}

/** stdin, passed through, read only as fast as the program takes it. */
function standardInput (InputQueue) {
  const queue = new InputQueue()
  process.stdin.on('data', (chunk) => {
    queue.push(new Uint8Array(chunk))
    if (queue.available > 1 << 20) process.stdin.pause()
  })
  process.stdin.on('end', () => queue.end())
  process.stdin.on('error', () => queue.end())
  queue.onChange(() => { if (queue.available <= 1 << 20 && !queue.ended) process.stdin.resume() })
  return queue
}

const write = (stream) => (data) => new Promise((resolve) => { stream.write(data, () => resolve()) })
// A reader that goes away must end the program, not crash the runner.
process.stdout.on('error', () => process.exit(141))

let kernel
let toldToEnd
/** Ends every program, so that the run finishes as one whose program ended, and answers `status`. */
function end (status) {
  if (toldToEnd !== undefined) return
  toldToEnd = status
  kernel?.close()
  // Output nobody takes must not keep this process.
  setTimeout(() => process.exit(status), 2000).unref()
}
for (const [signal, status] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) process.once(signal, () => end(status))

/** Looks for the parent from a thread of its own, which still ends the process when the first one is too busy to. */
function watchParent () {
  const watcher = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const looking = setInterval(() => {
      if (process.ppid === workerData) return
      clearInterval(looking)
      parentPort.postMessage('gone')
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 5000)
    }, 500)
  `, { eval: true, workerData: process.ppid })
  watcher.on('message', () => end(129))
  watcher.unref()
}
watchParent()

const { module, guestSource } = await bundledHarness()
// In a terminal the program's own line editing and Ctrl-C are what run, so this one passes each key as it is typed.
if (options.terminal !== undefined && process.stdin.isTTY) process.stdin.setRawMode(true)
let result
try {
  result = await module.runProgram(new Uint8Array(readFileSync(file)), {
    ...options,
    guestSource,
    onStart: (running) => {
      kernel = running
      if (toldToEnd !== undefined) kernel.close()
    },
    stdin: standardInput(module.InputQueue),
    stdout: write(process.stdout),
    stderr: write(process.stderr),
    ...(process.env.ORIVON_WASIX_TRACE === '1' ? { trace: (line) => process.stderr.write(`${line}\n`) } : {})
  })
} catch (error) {
  // The number is NOEXEC: bytes that no engine here runs, as a shell reports them.
  if (error?.errno !== 45) throw error
  process.stderr.write(`wasix-run: ${file}: cannot execute: ${error.message}\n`)
  process.exitCode = 126
}
// The kernel reports the end without waiting for its output to be taken, and replacing this process below would drop it.
await Promise.all([process.stdout, process.stderr].map((stream) => new Promise((resolve) => { stream.write('', () => resolve()) })))
process.stdin.destroy()
if (result !== undefined) process.exitCode = result.signal === null ? result.code : 128 + result.signal
if (toldToEnd !== undefined) process.exitCode = toldToEnd
// Node joins its compiler threads before it ends, and the engine may still be optimising a large program that has
// already ended: seconds of nothing. Replacing this process drops them.
if (typeof process.execve === 'function' && process.platform !== 'win32') {
  process.removeAllListeners('warning')
  process.execve('/bin/sh', ['sh', '-c', `exit ${(process.exitCode ?? 0) & 255}`], {})
}
