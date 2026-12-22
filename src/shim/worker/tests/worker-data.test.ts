// What a thread is handed as `workerData`, run on the shim's `Worker` and runtime and on Node 24.11.1's: shared memory at
// depth stays shared, and what Node refuses to clone is refused. The stand-in Worker hands a message over by reference,
// so what a real structured clone does to the other values is the browser's, not measured here.

import { Worker as NodeWorker, workerData as nodeMainData } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker }))

let disk: RealDiskFs

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: 'https://worker-data.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.resetModules()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

interface Data { list: Array<{ sab: SharedArrayBuffer }>, map: Map<string, WebAssembly.Memory> }

function shared (): Data {
  const sab = new SharedArrayBuffer(8)
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 2, shared: true })
  return { list: [{ sab }], map: new Map([['memory', memory]]) }
}
const read = (data: Data): number[] => [new Int32Array(data.list[0]!.sab)[0]!, new Int32Array(data.map.get('memory')!.buffer as SharedArrayBuffer)[0]!]
const write = (data: Data, value: number): void => {
  new Int32Array(data.list[0]!.sab)[0] = value
  new Int32Array(data.map.get('memory')!.buffer as SharedArrayBuffer)[0] = value
}

async function shimThreadData (data: unknown, use: (received: unknown) => unknown): Promise<unknown> {
  let seen: { value: unknown } | undefined
  threadModules.set('https://worker-data.test/app.js', (scope: ForkScope) => {
    const globals = (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals
    seen = { value: use(globals.workerData) }
  })
  const worker = new Worker('/app.js', { workerData: data })
  await vi.waitFor(() => { expect(seen).toBeDefined() })
  await worker.terminate()
  return seen!.value
}

async function nodeThreadData (data: unknown): Promise<unknown> {
  const worker = new NodeWorker(`
    const { workerData, parentPort } = require('node:worker_threads')
    if (workerData?.map) {
      new Int32Array(workerData.list[0].sab)[0] = 41
      new Int32Array(workerData.map.get('memory').buffer)[0] = 41
    }
    parentPort.postMessage(String(workerData))
  `, { eval: true, workerData: data })
  return await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
}

describe('workerData', () => {
  it('keeps a SharedArrayBuffer and a shared WebAssembly.Memory at depth shared with the thread, as Node does', async () => {
    const node = shared()
    await nodeThreadData(node)
    const shim = shared()
    await shimThreadData(shim, (received) => { write(received as Data, 41) })
    expect(read(shim)).toEqual(read(node))
    expect(read(node)).toEqual([41, 41])
  })

  it('refuses what Node refuses to clone, with the same name', async () => {
    const name = (run: () => unknown): string => { try { run(); return 'started' } catch (error) { return (error as Error).name } }
    for (const value of [() => {}, Symbol('s'), new WeakMap()]) {
      expect(name(() => new Worker('/app.js', { workerData: { value } }))).toBe(name(() => new NodeWorker('0', { eval: true, workerData: { value } })))
    }
  })

  it('is undefined in a thread sent none, and null on the page, as in Node', async () => {
    expect(await shimThreadData(undefined, (received) => String(received))).toBe(await nodeThreadData(undefined))
    const { workerData } = await import('../../polyfills/worker-threads.js')
    expect(workerData).toBe(nodeMainData)
  })
})
