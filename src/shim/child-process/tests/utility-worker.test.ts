// A utility process in a real second thread. The script a build places for its Worker (../utility-worker.ts) is
// built here with the options `scripts/build-dist.ts` builds it with, and loaded by the start script the launch makes
// for it (`startScript`, ../utility.ts) in a `node:worker_threads` thread that is first given what a Worker's global
// scope has: once by `importScripts`, once as a module's import. The process is
// an app file bundled as a build bundles one: the modules shared, the role `process`, its exports under the global
// the Worker reads, and `import()` lowered to `require`. The page is the runtime over the real parts, in this
// thread, and a real directory stands in for the broker.

import esbuild from 'esbuild'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker as Thread } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import type { BootConfig } from '../../../shim-electron/boot-contract.js'
import { MessageChannelMain } from '../../../shim-electron/ipc.js'
import { PROCESS_EXPORTS_GLOBAL, registerUtilityLaunch } from '../../../shim-electron/utility-process.js'
import { orivonShimPlugin } from '../../bundler/esbuild-plugin.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { FromWorker } from '../../worker/protocol.js'
import { createUtilityLaunch, startScript } from '../utility.js'
import { endAll, once, stubPageProcess, utilityPage, type UtilityPage } from './utility-page.js'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const APP = '/orivon/app/.orivon/install/app'

/** What a Worker's global scope has that a thread of Node lacks, over the thread's own port. */
const WORKER_SCOPE = `'use strict'
const { parentPort } = require('node:worker_threads')
const { readFileSync } = require('node:fs')
const { fileURLToPath } = require('node:url')
const vm = require('node:vm')
const node = process
const later = setImmediate
const events = new EventTarget()
globalThis.self = globalThis
globalThis.postMessage = (message, transfer) => { parentPort.postMessage(message, transfer) }
globalThis.addEventListener = (type, listener) => { events.addEventListener(type, listener) }
// A Worker that closes finishes its task and runs no other.
globalThis.close = () => { later(() => { node.exit(0) }) }
globalThis.importScripts = (...urls) => {
  for (const url of urls) {
    vm.runInThisContext(readFileSync(fileURLToPath(url), 'utf8'), { filename: fileURLToPath(url), importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER })
  }
}
parentPort.on('message', (data) => { if (typeof globalThis.onmessage === 'function') globalThis.onmessage({ data }) })
const tell = (type, detail) => { events.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), detail)) }
node.on('uncaughtException', (error) => { tell('error', { error }) })
node.on('unhandledRejection', (reason) => { tell('unhandledrejection', { reason }) })
`

/** The process: about twenty lines of an app's own code. */
const SERVER = `import fs from 'node:fs'
import { basename } from 'node:path'
import { fork } from 'node:child_process'

process.parentPort.on('message', async ({ data, ports }) => {
  if (data.exit !== undefined) process.exit(data.exit)
  if (data.builtins !== undefined) {
    process.parentPort.postMessage(data.builtins.filter((name) => { try { require(name); return false } catch { return true } }))
    return
  }
  const helper = await import(process.env.HELPER)
  fs.mkdirSync('/orivon/app/data', { recursive: true })
  fs.writeFileSync('/orivon/app/data/said.txt', helper.shout(data.say))
  const kept = fs.readFileSync('/orivon/app/data/said.txt', 'utf8')
  if (ports.length > 0) ports[0].postMessage('through the port: ' + kept)
  let refused
  try { fork('x.js', { execPath: '/usr/bin/python3' }) } catch (error) { refused = error.api }
  process.parentPort.postMessage({ said: kept, type: process.type, file: basename(__filename), home: process.env.HOME, mode: process.env.MODE, argv: process.argv.slice(2), refused, location: String(self.location) })
})
`

/** A CommonJS file the process loads at run time, by the path main left in its environment. */
const HELPER = 'exports.shout = (text) => String(text).toUpperCase() + \'!\'\n'

let scratch: string
let script: string
let config: BootConfig
let classic: string
let module: string
let disk: RealDiskFs
let page: UtilityPage | undefined
const threads: Thread[] = []

/** A thread of Node, as the launch drives a Worker. */
class ThreadWorker {
  onmessage: ((event: { data: FromWorker }) => void) | null = null
  onerror: ((event: { preventDefault: () => void, message: string }) => void) | null = null
  readonly #thread: Thread

  constructor (file: string) {
    // The classic run loads a module from a script of `node:vm`, which Node marks experimental.
    this.#thread = new Thread(file, { execArgv: ['--disable-warning=ExperimentalWarning'] })
    this.#thread.on('message', (data: FromWorker) => { this.onmessage?.({ data }) })
    this.#thread.on('error', (error: Error) => { this.onerror?.({ preventDefault: () => {}, message: String(error.message) }) })
    threads.push(this.#thread)
  }

  postMessage (message: unknown, transfer: readonly unknown[] = []): void { this.#thread.postMessage(message, transfer as never) }
  terminate (): void { void this.#thread.terminate() }
}

/** One file of the app as a build bundles it for a utility process. */
async function processBundle (source: string, format: 'iife' | 'esm', out: string): Promise<void> {
  await esbuild.build({
    entryPoints: [join(scratch, 'app', source)],
    outfile: join(scratch, 'site', out),
    absWorkingDir: join(scratch, 'app'),
    bundle: true,
    format,
    platform: 'browser',
    logLevel: 'silent',
    // A classic bundle leaves its exports where the Worker reads them, and an `import()` whose argument the build
    // cannot read becomes a call of the Worker's `require`, which knows the listed files.
    ...(format === 'iife' ? { globalName: PROCESS_EXPORTS_GLOBAL } : {}),
    supported: { 'dynamic-import': false },
    plugins: [orivonShimPlugin({ modules: 'shared', role: 'process', dirname: 'source-folder' })]
  })
}

/**
 * A file of the scratch site as a build names one: its address from the site's root, which for a `file:` page is the
 * root of the disk (`file:///`, and `file:///C:/` for a file on a drive). The page resolves that name against the same
 * root (`siteUrl`), so it is the file's own address on every host: a host path would not be, as `C:\...` reads as the
 * address of a scheme `c:`.
 */
const fromRoot = (...parts: string[]): string => {
  const file = pathToFileURL(join(scratch, 'site', ...parts)).href
  return file.slice(new URL('/', file).href.length)
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'orivon-utility-'))
  mkdirSync(join(scratch, 'app', 'lib'), { recursive: true })
  mkdirSync(join(scratch, 'site'), { recursive: true })
  writeFileSync(join(scratch, 'app', 'server.js'), SERVER)
  writeFileSync(join(scratch, 'app', 'module-server.js'), SERVER)
  writeFileSync(join(scratch, 'app', 'lib', 'helper.cjs'), HELPER)
  await processBundle('server.js', 'iife', 'process-0.js')
  await processBundle('lib/helper.cjs', 'esm', 'process-1.mjs')
  await processBundle('module-server.js', 'esm', 'process-2.mjs')

  // The Worker's script, as `scripts/build-dist.ts` builds a classic entry.
  script = join(scratch, 'site', 'utility-process.js')
  await esbuild.build({
    entryPoints: [join(ROOT, 'src/shim/child-process/utility-worker.ts')], outfile: script, absWorkingDir: ROOT,
    bundle: true, format: 'iife', platform: 'browser', target: 'es2023', logLevel: 'silent', plugins: [orivonShimPlugin()]
  })
  writeFileSync(join(scratch, 'site', 'scope.cjs'), WORKER_SCOPE)
  // The site's `.js` files are ES modules to Node, so a module's import of the script evaluates it as one, as an
  // engine does.
  writeFileSync(join(scratch, 'site', 'package.json'), '{ "type": "module" }\n')
  // What each Worker starts from: the launch's start script, run in the global scope after the Worker's scope is made.
  classic = join(scratch, 'site', 'classic.cjs')
  writeFileSync(classic, `require('./scope.cjs')\nrequire('node:vm').runInThisContext(${JSON.stringify(startScript(pathToFileURL(script).href, 'classic'))})\n`)
  module = join(scratch, 'site', 'module.mjs')
  writeFileSync(module, `import './scope.cjs'\n${startScript(pathToFileURL(script).href, 'module')}`)

  config = {
    schema: 1,
    runtime: fromRoot('runtime.js'),
    main: { url: fromRoot('main.js'), format: 'iife' },
    preload: null,
    pages: [{ path: 'index.html', hidden: false, require: false }],
    processes: {
      'server.js': { url: fromRoot('process-0.js'), format: 'iife' },
      'lib/helper.cjs': { url: fromRoot('process-1.mjs'), format: 'esm' },
      'module-server.js': { url: fromRoot('process-2.mjs'), format: 'esm' }
    },
    processRuntime: fromRoot('utility-process.js'),
    dev: false,
    files: null,
    identity: { electron: '39.0.0', chrome: '142.0.0.0', identify: true },
    appPath: APP,
    mainDirname: APP
  }
}, 180_000)

afterAll(() => { rmSync(scratch, { recursive: true, force: true }) })

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  stubPageProcess()
  registerUtilityLaunch(createUtilityLaunch((url, options) => {
    expect(url).toBe(pathToFileURL(script).href)
    return new ThreadWorker(options.type === 'module' ? module : classic) as unknown as Worker
  }))
  page = await utilityPage(config, pathToFileURL(join(scratch, 'site', 'index.html')).href, disk.orivon as Orivon)
})

afterEach(async () => {
  await endAll(page)
  page = undefined
  registerUtilityLaunch(null)
  await Promise.all(threads.splice(0).map(async (thread) => await thread.terminate()))
  vi.unstubAllGlobals()
  await disk.cleanup()
})

/** Forks `file`, says one thing to it with a port, and answers what came back each way, then its exit code. */
async function converse (file: string): Promise<{ reply: unknown, throughPort: unknown, code: unknown }> {
  const { utilityProcess } = page as UtilityPage
  const child = utilityProcess.fork(`${APP}/${file}`, ['--flag'], { cwd: '/orivon/app', env: { MODE: 'real', HELPER: `${APP}/lib/helper.cjs` } })
  const channel = new MessageChannelMain()
  const throughPort = new Promise((resolve) => { channel.port1.once('message', ({ data }: { data: unknown }) => { resolve(data) }) })
  channel.port1.start()
  child.postMessage({ say: 'hello' }, [channel.port2])
  const [reply] = await once(child, 'message')
  const heard = await throughPort
  channel.port1.close()
  child.postMessage({ exit: 7 })
  const [code] = await once(child, 'exit')
  return { reply, throughPort: heard, code }
}

describe('a utility process in a thread of its own', () => {
  it('answers a message, a port and a listed file it imports by path, writes a file synchronously, and exits with its code', async () => {
    expect(await converse('server.js')).toEqual({
      // HOME is the Worker's own, under the variables fork gave. A member the shim refuses, imported by name, is a function that throws by name here too.
      reply: { said: 'HELLO!', type: 'utility', file: 'server.js', home: '/orivon/app', mode: 'real', argv: ['--flag'], refused: 'child_process.fork options.execPath', location: pathToFileURL(script).href },
      throughPort: 'through the port: HELLO!',
      code: 7
    })
    expect(readFileSync(join(disk.root, 'data', 'said.txt'), 'utf8')).toBe('HELLO!')
  }, 60_000)

  it('runs a process built as an ES module from the same script, imported as a module', async () => {
    expect(await converse('module-server.js')).toEqual({
      reply: { said: 'HELLO!', type: 'utility', file: 'module-server.js', home: '/orivon/app', mode: 'real', argv: ['--flag'], refused: 'child_process.fork options.execPath', location: pathToFileURL(script).href },
      throughPort: 'through the port: HELLO!',
      code: 7
    })
  }, 60_000)

  it('answers every built-in the page\'s shared runtime carries, and electron', async () => {
    const carried = [...readFileSync(join(ROOT, 'src/shim/bundler/shared-runtime.ts'), 'utf8').matchAll(/runtime\.define\('([^']+)'/g)].map((match) => match[1] as string)
    expect(carried.length).toBeGreaterThan(30)
    const child = (page as UtilityPage).utilityProcess.fork(`${APP}/server.js`)
    // A name carried with its prefix (`node:sea`, `node:` only in Node) has no other form: `node:node:sea` is no module.
    child.postMessage({ builtins: [...carried, ...carried.filter((name) => !name.startsWith('node:')).map((name) => `node:${name}`), 'electron', 'electron/utility', 'no-such-module'] })
    expect(await once(child, 'message')).toEqual([['no-such-module']])
  }, 60_000)

  it('ends the thread on kill', async () => {
    const child = (page as UtilityPage).utilityProcess.fork(`${APP}/server.js`)
    await once(child, 'spawn')
    const exited = new Promise((resolve) => { threads[0]!.once('exit', resolve) })
    expect(child.kill()).toBe(true)
    expect(await once(child, 'exit')).toEqual([0])
    await exited
  }, 60_000)
})
