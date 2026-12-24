// A thread that starts threads: Node's one id counter, what the nested thread's `orivon` reaches, the hub learning of it,
// the parent thread staying alive for it and the nested thread ending with the parent. Each in-process thread runs in the
// test's own realm, so a module that starts a thread first becomes that thread's realm (`inThreadRealm`), as the
// thread's own global scope is in a real Worker.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { NESTED_ID_BASE, THREAD_HUB_SYMBOL, threadHub } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-nested.test'
let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

const symbols = (scope: ForkScope): Record<symbol, unknown> => scope as unknown as Record<symbol, unknown>
const globalsOf = (scope: ForkScope): WorkerThreadsGlobals => symbols(scope)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals

/**
 * Makes this realm the thread whose scope this is, for the call that starts a thread there: what `Worker` reads off its
 * own global scope in a real thread. The thread's `orivon` stays until the test ends, as the nested thread's start reads it later.
 */
function inThreadRealm<T> (scope: ForkScope, start: () => T): T {
  const own = globalThis as unknown as Record<symbol, unknown>
  const before = [own[THREAD_HUB_SYMBOL], own[FORK_LIVENESS_SYMBOL]]
  own[THREAD_HUB_SYMBOL] = symbols(scope)[THREAD_HUB_SYMBOL]
  own[FORK_LIVENESS_SYMBOL] = symbols(scope)[FORK_LIVENESS_SYMBOL]
  vi.stubGlobal('orivon', scope.orivon)
  try {
    return start()
  } finally {
    own[THREAD_HUB_SYMBOL] = before[0]
    own[FORK_LIVENESS_SYMBOL] = before[1]
  }
}

/** `process.exit` from a timer: it ends the thread by throwing past the caller, which a Worker's own error listener swallows and a Node test's does not. */
function exitFromTimer (scope: ForkScope, code: number): void {
  try {
    (scope.process as unknown as { exit: (code: number) => void }).exit(code)
  } catch {}
}

const timers = (scope: ForkScope): { setTimeout: (handler: () => void, delay: number) => unknown } => scope as unknown as { setTimeout: (handler: () => void, delay: number) => unknown }

const exited = async (worker: Worker): Promise<number> => await new Promise((resolve) => worker.once('exit', resolve))

describe('a thread that starts a thread', () => {
  it('numbers it from the thread\'s block, tells it it is not the main thread, and files it with the root\'s hub', async () => {
    const root = threadHub()
    let inner: Worker | undefined
    const seen: Record<string, unknown> = {}
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => {
      const globals = globalsOf(scope)
      Object.assign(seen, { innerSees: globals.threadId, innerHasPort: typeof globals.parentPort.postMessage })
      globals.parentPort.on('message', () => {})
    })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      inner = inThreadRealm(scope, () => new Worker('/inner.js'))
      Object.assign(seen, { innerId: inner.threadId })
      globalsOf(scope).parentPort.on('message', () => {})
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(typeof seen.innerSees).toBe('number') })
    expect(outer.threadId).toBe(1)
    expect(seen).toEqual({ innerId: NESTED_ID_BASE, innerSees: NESTED_ID_BASE, innerHasPort: 'function' })
    await vi.waitFor(() => { expect(root.portOf(NESTED_ID_BASE)).toBeDefined() })
    expect(root.portOf(1)).toBeDefined()
    await inner?.terminate()
    await vi.waitFor(() => { expect(root.portOf(NESTED_ID_BASE)).toBeUndefined() })
    await outer.terminate()
    await vi.waitFor(() => { expect(root.portOf(1)).toBeUndefined() })
  })

  it('numbers every thread in order where the site shares one counter, as Node does', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    const ids: unknown[] = []
    threadModules.set(`${ORIGIN}/inner.js`, () => {})
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      const inner = inThreadRealm(scope, () => new Worker('/inner.js'))
      ids.push(inner.threadId)
      inner.on('error', () => {})
    })
    const first = new Worker('/outer.js')
    const firstId = first.threadId
    await vi.waitFor(() => { expect(ids).toHaveLength(1) })
    const second = new Worker('/inner.js')
    expect([firstId, ids[0], second.threadId]).toEqual([1, 2, 3])
    await first.terminate()
    await second.terminate()
  })

  // Node 24.11.1 ran a chain of 200 nested threads and one thread starting 500 in turn, each with an id of its own.
  it('numbers a thread that starts thread after thread, each ending before the next starts, without running out', async () => {
    const ids: number[] = []
    let finished = false
    threadModules.set(`${ORIGIN}/inner.js`, () => {})
    threadModules.set(`${ORIGIN}/outer.js`, async (scope) => {
      for (let turn = 0; turn < 60; turn++) {
        const inner = inThreadRealm(scope, () => new Worker('/inner.js'))
        ids.push(inner.threadId)
        await exited(inner)
      }
      finished = true
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(finished).toBe(true) }, { timeout: 20_000 })
    expect(ids).toHaveLength(60)
    expect(new Set(ids).size).toBe(60)
    await outer.terminate()
  })

  it('numbers a chain of threads each starting the next, as deep as the root answers', async () => {
    const ids: number[] = []
    // What stops a chain: a link that fails to start the next one, or a started one that errors, is recorded with its depth.
    const stops: string[] = []
    threadModules.set(`${ORIGIN}/link.js`, async (scope) => {
      const { left } = globalsOf(scope).workerData as { left: number }
      ids.push(globalsOf(scope).threadId)
      // A real thread takes longer to start than the root takes to hand it the ids of its own.
      await new Promise((resolve) => setTimeout(resolve, 5))
      if (left <= 0) return
      // A link that has used the slice its parent handed it before the page's block of ids reached it is refused with
      // ERR_WORKER_INIT_FAILED, as the threadId row says ("the ids do not run out while the page answers"): on a slow
      // runner the page answers a few links behind. Such a link waits for the page's answer and starts the next then;
      // any other error, or a page that never answers within 2 s, stops the chain.
      for (let tries = 0; ; tries += 1) {
        try {
          const next = inThreadRealm(scope, () => new Worker('/link.js', { workerData: { left: left - 1 } }))
          next.on('error', (error: unknown) => { stops.push(`left ${left}: error ${String((error as Error)?.stack ?? error)}`) })
          next.on('exit', (code: number) => { if (ids.length < 41) stops.push(`left ${left}: the next link exited with ${code} at ${ids.length} ids`) })
          return
        } catch (error) {
          if ((error as { code?: string }).code !== 'ERR_WORKER_INIT_FAILED' || tries === 200) {
            stops.push(`left ${left}: start threw after ${tries} waits ${String((error as Error)?.stack ?? error)}`)
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
      }
    })
    const first = new Worker('/link.js', { workerData: { left: 40 } })
    await vi.waitFor(() => { expect(ids, stops.join('\n')).toHaveLength(41) }, { timeout: 60_000 })
    expect(new Set(ids).size).toBe(41)
    await first.terminate()
  }, 90_000)

  it('serves the nested thread\'s orivon through the thread that started it', async () => {
    await writeFile(join(disk.root, 'hello.txt'), 'read by a grandchild')
    const read: string[] = []
    threadModules.set(`${ORIGIN}/inner.js`, async (scope) => {
      read.push(new TextDecoder().decode(await (scope.orivon as Orivon).fs.readFile('hello.txt')))
    })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      inThreadRealm(scope, () => new Worker('/inner.js')).on('error', () => {})
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(read).toEqual(['read by a grandchild']) })
    await outer.terminate()
  })

  it('carries the nested thread\'s output to the thread that started it', async () => {
    const lines: string[] = []
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => { (scope.process as unknown as { stdout: { write: (text: string) => void } }).stdout.write('inner says hi\n') })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      const inner = inThreadRealm(scope, () => new Worker('/inner.js', { stdout: true }))
      inner.stdout?.on('data', (chunk: Uint8Array) => { lines.push(new TextDecoder().decode(chunk)) })
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(lines).toEqual(['inner says hi\n']) })
    await outer.terminate()
  })

  it('keeps the thread that started it running while it is ref\'d, and lets it end once the nested thread has', async () => {
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => { timers(scope).setTimeout(() => { exitFromTimer(scope, 0) }, 40) })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      inThreadRealm(scope, () => new Worker('/inner.js')).on('error', () => {})
    })
    const started = Date.now()
    const outer = new Worker('/outer.js')
    expect(await exited(outer)).toBe(0)
    expect(Date.now() - started).toBeGreaterThanOrEqual(30)
    expect(workers[1]?.terminated).toBe(true)
  })

  it('ends with the thread that started it, whichever way that ends', async () => {
    let inner: Worker | undefined
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => { globalsOf(scope).parentPort.on('message', () => {}) })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      inner = inThreadRealm(scope, () => new Worker('/inner.js'))
      inner.once('online', () => { setTimeout(() => { exitFromTimer(scope, 5) }, 10) })
    })
    const outer = new Worker('/outer.js')
    expect(await exited(outer)).toBe(5)
    expect(inner).toBeDefined()
    expect(workers[1]?.terminated).toBe(true)
  })

  it('numbers the threads of the root 1, 2, 3 and never reuses an id', async () => {
    threadModules.set(`${ORIGIN}/quick.js`, () => {})
    const ids: number[] = []
    for (let each = 0; each < 3; each++) {
      const worker = new Worker('/quick.js')
      ids.push(worker.threadId)
      await exited(worker)
    }
    expect(ids).toEqual([1, 2, 3])
    expect(new Worker('/quick.js').threadId).toBe(4)
  })
})

describe('a thread that starts a thread where the site is cross-origin isolated', () => {
  it('asks the root for the Worker before `new Worker` returns, and the thread it gets posts, hears, reads files and ends', async () => {
    vi.stubGlobal('crossOriginIsolated', true)
    await writeFile(join(disk.root, 'held.txt'), 'from the app')
    const heard: unknown[] = []
    let asked = 0
    let inner: Worker | undefined
    let code: number | undefined
    threadModules.set(`${ORIGIN}/inner.js`, (scope) => {
      const { parentPort } = globalsOf(scope)
      parentPort.on('message', (message: unknown) => {
        void (scope.orivon as Orivon).fs.readFile('held.txt').then((bytes) => { parentPort.postMessage([message, new TextDecoder().decode(bytes as unknown as Uint8Array)]) })
      })
    })
    threadModules.set(`${ORIGIN}/outer.js`, (scope) => {
      const hub = symbols(scope)[THREAD_HUB_SYMBOL] as { requestWorker: (name: string, link: MessagePort) => void }
      const request = hub.requestWorker.bind(hub)
      hub.requestWorker = (name, link) => { asked++; request(name, link) }
      inner = inThreadRealm(scope, () => new Worker('/inner.js'))
      // Posted in the same task as the start, as a program that then waits does it.
      expect(asked).toBe(1)
      inner.on('message', (value: unknown) => { heard.push(value) })
      inner.on('exit', (exit: number) => { code = exit })
      inner.postMessage('ask')
      globalsOf(scope).parentPort.on('message', () => {})
    })
    const outer = new Worker('/outer.js')
    await vi.waitFor(() => { expect(heard).toEqual([['ask', 'from the app']]) })
    await inner?.terminate()
    expect(code).toBe(1)
    await outer.terminate()
  })
})
