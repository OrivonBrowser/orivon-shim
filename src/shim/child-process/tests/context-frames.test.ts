// The context a child's and a thread's events run in, beside Node's: the context of the `fork` or `new Worker` that made
// it, whoever listens or posts later. The same scenario runs with node:* and with the shim over the in-process Worker.

import { AsyncLocalStorage as NodeStorage } from 'node:async_hooks'
import * as nodeChildProcess from 'node:child_process'
import * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { AsyncLocalStorage as ShimStorage } from '../../polyfills/async-hooks.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { fork } from '../fork.js'
import { Worker } from '../thread.js'
import { forkModules, threadModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://frames-unit.test'
let disk: RealDiskFs
let folder: string

beforeEach(async () => {
  disk = await createRealDiskFs()
  folder = nodeFs.mkdtempSync(join(tmpdir(), 'orivon-frames-'))
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  forkModules.clear()
  threadModules.clear()
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  nodeFs.rmSync(folder, { recursive: true, force: true })
  await disk.cleanup()
})

interface Storage { run: <R>(store: string, fn: () => R) => R, getStore: () => unknown, disable: () => void }

function recorder (storage: Storage): { seen: string[], run: Storage['run'], log: (name: string) => () => void } {
  const seen: string[] = []
  return { seen, run: (store, fn) => storage.run(store, fn), log: (name) => () => { seen.push(`${name} ${String(storage.getStore() ?? '-')}`) } }
}

const settled = async (emitter: { once: (event: string, listener: () => void) => unknown }, event: string): Promise<void> => { await new Promise<void>((resolve) => { emitter.once(event, resolve) }) }

describe('the events of a child and a thread, beside Node', () => {
  it('a thread calls its listeners in the context it was made in', async () => {
    const scenario = async (storage: Storage, start: () => any): Promise<string[]> => {
      const { seen, run, log } = recorder(storage)
      const worker = run('A', start)
      run('B', () => { for (const event of ['online', 'message', 'exit']) worker.on(event, log(event)) })
      const replied = settled(worker, 'message')
      run('C', () => { worker.postMessage(1) })
      await replied
      const exited = settled(worker, 'exit')
      run('D', () => { void worker.terminate() })
      await exited
      storage.disable()
      return [...new Set(seen)].sort()
    }
    const node = await scenario(new NodeStorage<string>() as Storage, () => new nodeWorkerThreads.Worker("const { parentPort } = require('worker_threads'); parentPort.on('message', (m) => parentPort.postMessage(m))", { eval: true }))
    threadModules.set(`${ORIGIN}/echo.js`, (scope) => {
      const { parentPort } = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
      parentPort.on('message', (value: unknown) => { parentPort.postMessage(value) })
    })
    expect(await scenario(new ShimStorage<string>() as Storage, () => new Worker('/echo.js'))).toEqual(node)
  })

  it('a forked child calls its listeners in the context it was forked in, and a send its callback in the sender\'s', async () => {
    const scenario = async (storage: Storage, start: () => any): Promise<string[]> => {
      const { seen, run, log } = recorder(storage)
      const child = run('A', start)
      run('B', () => { for (const event of ['spawn', 'message', 'disconnect', 'exit', 'close']) child.on(event, log(event)) })
      const replied = settled(child, 'message')
      run('C', () => { child.send(1, log('sent')) })
      await replied
      const closed = settled(child, 'close')
      run('D', () => { child.kill() })
      await closed
      storage.disable()
      return [...new Set(seen)].sort()
    }
    const script = join(folder, 'echo.mjs')
    nodeFs.writeFileSync(script, "process.on('message', (m) => process.send(m))")
    const node = await scenario(new NodeStorage<string>() as Storage, () => nodeChildProcess.fork(script))
    forkModules.set(`${ORIGIN}/echo.js`, (scope) => {
      const child = (scope as unknown as { process: { on: (event: string, listener: (m: unknown) => void) => void, send: (m: unknown) => void } }).process
      child.on('message', (message) => { child.send(message) })
    })
    expect(await scenario(new ShimStorage<string>() as Storage, () => fork('/echo.js'))).toEqual(node)
  })
})
