// `worker.terminate()` beside Node: what the thread had posted before it ended arrives before 'exit', as Node drains a
// Worker's port. Node was measured on a thread that posts 200 messages and is terminated before the parent read one.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Worker as NodeWorker } from 'node:worker_threads'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadModules } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-terminate.test'
const EVERY = Array.from({ length: 200 }, (_, at) => at)

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

async function node (): Promise<[unknown[], number]> {
  const posted = new Int32Array(new SharedArrayBuffer(4))
  const worker = new NodeWorker("const {parentPort,workerData}=require('worker_threads');for(let i=0;i<200;i++)parentPort.postMessage(i);Atomics.store(workerData,0,1);for(;;){}", { eval: true, workerData: posted })
  const got: unknown[] = []
  worker.on('message', (value) => got.push(value))
  const exit = new Promise<number>((resolve) => worker.once('exit', resolve))
  while (Atomics.load(posted, 0) === 0) { /* the thread has posted everything, and nothing was read */ }
  void worker.terminate()
  return [got, await exit]
}

describe('terminate()', () => {
  it('delivers what the thread had posted before \'exit\'', async () => {
    let posted: () => void = () => {}
    threadModules.set(`${ORIGIN}/post.js`, (scope) => {
      const { parentPort } = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
      for (const value of EVERY) parentPort.postMessage(value)
      posted()
    })
    const worker = new Worker('/post.js')
    const got: unknown[] = []
    worker.on('message', (value) => got.push(value))
    const exit = new Promise<[unknown[], number]>((resolve) => worker.once('exit', (code: number) => { resolve([[...got], code]) }))
    posted = () => { void worker.terminate() }
    expect(await node()).toEqual([EVERY, 1])
    expect(await exit).toEqual([EVERY, 1])
  })
})
