// `new Worker(code, { eval: true })`: the string runs as a CommonJS script in the thread, as Node runs one. Each thread's
// scope here is a real realm (a `vm` context, support/in-process-worker.ts), so `this`, `var` and `eval` mean what they
// mean in a Worker's global scope. The expectations are what Node 24.11.1 answered for the same code.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadBuiltins, threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: 'https://thread-eval.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  threadBuiltins.on = true
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadBuiltins.on = false
  threadModules.clear()
  workers.length = 0
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

/** The thread's own `parentPort`, as an app's code gets it: from `require('worker_threads')`. */
const PORT = "const { parentPort: port } = require('worker_threads');"

interface Run { readonly events: unknown[], readonly worker: Worker }

/** Starts `code` as a thread and resolves when it exits: the events the parent saw, in order. */
async function run (code: string, options: Record<string, unknown> = {}): Promise<Run> {
  const worker = new Worker(code, { eval: true, ...options })
  const events: unknown[] = []
  worker.on('online', () => events.push('online'))
  worker.on('message', (value: unknown) => events.push(['message', value]))
  worker.on('error', (error: unknown) => events.push(['error', (error as Error | undefined)?.name, (error as Error | undefined)?.message ?? error]))
  await new Promise((resolve) => worker.once('exit', (exitCode: number) => { events.push(['exit', exitCode]); resolve(undefined) }))
  // A message a thread posts just before it ends travels on its own channel and can arrive after 'exit' (worker/README.md): wait for it, and put it where Node's order has it.
  await new Promise((resolve) => setTimeout(resolve, 10))
  const exit = events.findIndex((event) => Array.isArray(event) && event[0] === 'exit')
  const late = events.splice(exit + 1).filter((event) => Array.isArray(event) && event[0] === 'message')
  const error = events.findIndex((event) => Array.isArray(event) && event[0] === 'error')
  events.splice(error === -1 ? exit : error, 0, ...late)
  return { events, worker }
}

describe('a thread started with eval: true', () => {
  it('sees what a script of its own global sees: [worker eval], ., require, module, exports, this and argv', async () => {
    const { events } = await run(`${PORT} port.postMessage({
      filename: __filename, dirname: __dirname, require: typeof require, module: typeof module, exports: typeof exports,
      exportsIsModuleExports: exports === module.exports, thisIsGlobal: this === globalThis, thisIsExports: this === exports,
      id: module.id, moduleFilename: module.filename, argv: process.argv, parent: module.parent, join: require('node:path').join('a', 'b'),
      globals: ['module', 'exports', 'require', '__filename', '__dirname'].map((name) => typeof globalThis[name])
    })`, { argv: ['a', 1] })
    expect(events).toEqual([
      'online',
      ['message', {
        filename: '[worker eval]', dirname: '.', require: 'function', module: 'object', exports: 'object', exportsIsModuleExports: true,
        thisIsGlobal: true, thisIsExports: false, id: '[worker eval]', moduleFilename: '/orivon/app/[worker eval]',
        argv: ['node', '[worker eval]', 'a', '1'], join: 'a/b', globals: ['object', 'object', 'function', 'string', 'string']
      }],
      ['exit', 0]
    ])
  })

  it('declares var and functions as globals, keeps let to the script, and refuses a top-level return, as a script does', async () => {
    const declared = await run(`var q = 1; function f () {} let z = 2; ${PORT} port.postMessage({ q: typeof globalThis.q, f: typeof globalThis.f, z: typeof globalThis.z, zInside: z })`)
    expect(declared.events[1]).toEqual(['message', { q: 'number', f: 'function', z: 'undefined', zInside: 2 }])
    const returned = await run('return 5')
    expect(returned.events).toEqual(['online', ['error', 'SyntaxError', 'Illegal return statement'], ['exit', 1]])
  })

  it('reaches \'error\' with the engine\'s SyntaxError for code that does not parse, then \'exit\' 1', async () => {
    expect((await run('let x = ;')).events).toEqual(['online', ['error', 'SyntaxError', "Unexpected token ';'"], ['exit', 1]])
    expect((await run('foo bar')).events).toEqual(['online', ['error', 'SyntaxError', "Unexpected identifier 'bar'"], ['exit', 1]])
  })

  it('reaches \'error\' with what the script throws, and with an error a message did not precede: online, message, error, exit', async () => {
    expect((await run('throw new TypeError("boom")')).events).toEqual(['online', ['error', 'TypeError', 'boom'], ['exit', 1]])
    expect((await run('throw "str"')).events).toEqual(['online', ['error', undefined, 'str'], ['exit', 1]])
    expect((await run('undefinedVariable')).events).toEqual(['online', ['error', 'ReferenceError', 'undefinedVariable is not defined'], ['exit', 1]])
    expect((await run(`${PORT} port.postMessage('m1'); throw new Error('after')`)).events).toEqual(['online', ['message', 'm1'], ['error', 'Error', 'after'], ['exit', 1]])
  })

  it('exits with what process.exit or process.exitCode says, and at once with 0 for an empty string', async () => {
    expect((await run('process.exit(7)')).events).toEqual(['online', ['exit', 7]])
    expect((await run('process.exitCode = 4')).events).toEqual(['online', ['exit', 4]])
    expect((await run('')).events).toEqual(['online', ['exit', 0]])
  })

  it('is given workerData, threadId and the name', async () => {
    const { events, worker } = await run(`const { parentPort, workerData, threadId, threadName, isMainThread } = require('worker_threads'); parentPort.postMessage({ data: workerData, id: threadId, name: threadName, isMainThread })`, { workerData: { a: 1, b: [2] }, name: 'abc' })
    expect(events[1]).toEqual(['message', { data: { a: 1, b: [2] }, id: 1, name: 'abc', isMainThread: false }])
    expect(worker.threadId).toBe(-1)
  })

  // Node 24.11.1 answered each of these in a worker started with eval: true (`require('module')` is its `Module` function, which this package's is not: the `module` row).
  it('requires worker_threads, child_process, module and wasi, bare or with node:, as a file thread can', async () => {
    const { events } = await run(`${PORT} const names = {}; for (const name of ['worker_threads', 'child_process', 'module', 'wasi']) names[name] = require(name) === require('node:' + name)
      port.postMessage({ names, worker: typeof require('worker_threads').Worker, fork: typeof require('child_process').fork, createRequire: typeof require('module').createRequire, wasi: typeof require('wasi').WASI })`)
    expect(events[1]).toEqual(['message', {
      names: { worker_threads: true, child_process: true, module: true, wasi: true },
      worker: 'function', fork: 'function', createRequire: 'function', wasi: 'function'
    }])
  })

  it('finds them in a thread started from a file as well, where a dependency\'s run-time require asks', async () => {
    const seen: Record<string, unknown> = {}
    threadModules.set('https://thread-eval.test/dependency.js', (scope) => {
      const require = scope.require as (name: string) => { isMainThread?: boolean, fork?: unknown }
      Object.assign(seen, { isMainThread: require('worker_threads').isMainThread, fork: typeof require('child_process').fork })
    })
    const worker = new Worker('/dependency.js')
    await new Promise((resolve) => worker.once('exit', resolve))
    expect(seen).toEqual({ isMainThread: false, fork: 'function' })
  })
})
