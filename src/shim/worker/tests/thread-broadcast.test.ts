// `worker_threads.BroadcastChannel` in a thread: `ref` and `unref`, and an open channel keeping its thread running, as
// Node's does. Each case runs the same thread body in Node and in the shim and compares whether the thread ended.

import * as nodeWorkerThreads from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { Worker } from '../../child-process/thread.js'
import { threadModules, workers } from '../../child-process/tests/support/in-process-worker.js'
import { BroadcastChannel } from '../../polyfills/worker-threads.js'
import type { ForkScope } from '../runtime-fork.js'
import { ENVIRONMENT_DATA_SYMBOL, FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../symbols.js'
import { THREAD_HUB_SYMBOL } from '../thread-hub.js'

vi.mock('../launch.js', async () => ({ createChildWorker: (await import('../../child-process/tests/support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-broadcast.test'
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
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL, ENVIRONMENT_DATA_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

interface Channel { ref: () => unknown, unref: () => unknown, close: () => void }
type Body = (Channel: new (name: string) => Channel) => unknown

const BODIES: Array<[string, Body]> = [
  ['an open channel', (Channel) => { new Channel('a') }],
  ['an unref\'d channel', (Channel) => { new Channel('b').unref() }],
  ['unref then ref', (Channel) => { const c = new Channel('c'); c.unref(); c.ref() }],
  ['a closed channel, ref\'d afterwards', (Channel) => { const c = new Channel('d'); c.close(); c.ref() }],
  ['two of them, one closed', (Channel) => { new Channel('e').close(); new Channel('e') }],
  ['ref twice then unref once', (Channel) => { const c = new Channel('f'); c.ref(); c.ref(); c.unref() }]
]

/** Whether the Worker ends by itself within a moment; one that does not is terminated. */
async function ends (worker: { on: (event: 'exit', listener: () => void) => unknown, terminate: () => unknown }): Promise<boolean> {
  let ended = false
  worker.on('exit', () => { ended = true })
  await new Promise((resolve) => setTimeout(resolve, 400))
  const byItself = ended
  await worker.terminate()
  return byItself
}

const inNode = async (body: Body): Promise<boolean> =>
  await ends(new nodeWorkerThreads.Worker(`(${body.toString()})(require('worker_threads').BroadcastChannel)`, { eval: true }))

async function inShim (body: Body): Promise<boolean> {
  threadModules.set(`${ORIGIN}/app.js`, (scope: ForkScope) => {
    // A thread's global is its own object here, so the liveness a real thread's global holds is put on this realm's.
    const realm = globalThis as Record<symbol, unknown>
    realm[FORK_LIVENESS_SYMBOL] = (scope as unknown as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
    try { body(BroadcastChannel as unknown as new (name: string) => Channel) } finally { delete realm[FORK_LIVENESS_SYMBOL] }
  })
  return await ends(new Worker('/app.js'))
}

describe('a BroadcastChannel in a thread', () => {
  it.each(BODIES)('keeps the thread running or lets it end as Node\'s does: %s', async (_, body) => {
    expect(await inShim(body)).toBe(await inNode(body))
  })

  it('answers itself from ref and unref, as Node\'s does', () => {
    const channel = new BroadcastChannel('g') as unknown as Channel
    expect([channel.ref() === channel, channel.unref() === channel]).toEqual([true, true])
    channel.close()
    expect([channel.ref() === channel, channel.unref() === channel]).toEqual([true, true])
  })
})
