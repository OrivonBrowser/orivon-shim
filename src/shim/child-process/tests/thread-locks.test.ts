// `worker_threads.locks` in a thread: a request for a free lock is called back before the thread may end, and a bad
// argument is refused with Node's code, where the browser's own manager answers late and with its own errors. The
// browser is a stand-in that grants a moment after the call, as Chromium's does from another process. Node 24.11.1
// answered a thread whose only work is `locks.request('x', cb)` with the callback, and the same errors
// (ERR_INVALID_ARG_TYPE for a missing callback, ERR_INVALID_ARG_VALUE for a bad mode).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { lockManager } from '../../polyfills/worker-locks.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-locks.test'

let disk: RealDiskFs

/** The browser's manager as a thread sees it: a grant comes after a macrotask, and a call it dislikes fails with a plain `TypeError`. */
const browser = {
  request: async (name: unknown, optionsOrCallback: unknown, maybeCallback?: unknown): Promise<unknown> => {
    const callback = (typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback) as ((lock: unknown) => unknown) | undefined
    if (typeof name !== 'string' || callback === undefined) throw new TypeError("Failed to execute 'request' on 'LockManager': 2 arguments required")
    return await new Promise((resolve, reject) => { setTimeout(() => { try { resolve(callback({ name })) } catch (error) { reject(error) } }, 25) })
  },
  query: async () => ({ held: [], pending: [] })
}

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  vi.stubGlobal('navigator', { locks: browser })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, Symbol.for('orivon.worker_threads.platform-locks')]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

const globalsOf = (scope: ForkScope): WorkerThreadsGlobals => (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals

/** Runs `use` as the thread's own realm does: the module reads the thread's liveness off the realm it runs in. */
function inThread<T> (scope: ForkScope, use: () => T): T {
  const own = globalThis as unknown as Record<symbol, unknown>
  own[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  try {
    return use()
  } finally {
    delete own[FORK_LIVENESS_SYMBOL]
  }
}

/** What the parent sees until the thread exits, in order. */
async function events (worker: Worker): Promise<unknown[]> {
  const seen: unknown[] = []
  worker.on('message', (value: unknown) => seen.push(['message', value]))
  worker.on('error', (error: Error) => seen.push(['error', error.message]))
  await new Promise((resolve) => worker.once('exit', (code: number) => { seen.push(['exit', code]); resolve(undefined) }))
  return seen
}

describe('worker_threads.locks in a thread', () => {
  it('stays for the callback of a request for a free lock, which is all the thread has to do', async () => {
    threadModules.set(`${ORIGIN}/free.js`, (scope) => {
      inThread(scope, () => { void lockManager().request('free', (lock: { name: string }) => { globalsOf(scope).parentPort.postMessage(`ran ${lock.name}`) }) })
    })
    expect(await events(new Worker('/free.js'))).toEqual([['message', 'ran free'], ['exit', 0]])
  })

  it('stays for an ifAvailable request, whose callback answers with the lock or null', async () => {
    threadModules.set(`${ORIGIN}/available.js`, (scope) => {
      inThread(scope, () => { void lockManager().request('x', { ifAvailable: true }, (lock: unknown) => { globalsOf(scope).parentPort.postMessage(lock === null ? 'null' : 'lock') }) })
    })
    expect(await events(new Worker('/available.js'))).toEqual([['message', 'lock'], ['exit', 0]])
  })

  it('refuses a bad argument with Node\'s code and message, not the browser\'s', async () => {
    const answers: unknown[] = []
    threadModules.set(`${ORIGIN}/errors.js`, async (scope) => {
      const locks = lockManager() as unknown as { request: (...args: unknown[]) => Promise<unknown> }
      for (const args of [['x'], ['x', 5], ['x', { mode: 'nope' }, () => {}]]) {
        try { await inThread(scope, () => locks.request(...args)) } catch (error) { answers.push([(error as Error).name, (error as { code?: string }).code, (error as Error).message]) }
      }
    })
    await events(new Worker('/errors.js'))
    expect(answers).toEqual([
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "callback" argument must be of type function. Received undefined'],
      ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "callback" argument must be of type function. Received type number (5)'],
      ['TypeError', 'ERR_INVALID_ARG_VALUE', "mode value 'nope' is not a valid enum value of type LockMode."]
    ])
  })
})
