// A thread's working directory is the process's, as in Node: it starts in the directory of the realm that started it
// (the page, here with a shim `process` that has been moved), and follows a later `process.chdir` of that realm, which
// reaches it down the control port the thread hub holds to it. Node 24.11.1 answered the same for a worker started
// after a chdir and read after another (a thread's own chdir refuses, thread-process.test.ts).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { installGlobals, type GlobalsTarget } from '../../globals.js'
import { NODE_IDENTITY } from '../../node-identity.js'
import { VIRTUAL_ROOT, VIRTUAL_TMPDIR } from '../../virtual-root.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import type { ForkScope } from '../../worker/runtime-fork.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL, type WorkerThreadsGlobals } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { Worker } from '../thread.js'
import { threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const ORIGIN = 'https://thread-cwd.test'

let disk: RealDiskFs
/** The page's `process`: the shim's own, whose `chdir` and `cwd` a thread's start and the hub read. */
let page: NonNullable<GlobalsTarget['process']>

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  page = target.process as NonNullable<GlobalsTarget['process']>
  vi.stubGlobal('process', page)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  for (const symbol of [WORKER_THREADS_SYMBOL, FORK_LIVENESS_SYMBOL, THREAD_HUB_SYMBOL]) delete (globalThis as Record<symbol, unknown>)[symbol]
  await disk.cleanup()
})

const globalsOf = (scope: ForkScope): WorkerThreadsGlobals => (scope as unknown as Record<symbol, WorkerThreadsGlobals>)[WORKER_THREADS_SYMBOL] as WorkerThreadsGlobals

/** Starts a thread that reports its `process.cwd()` as it starts and keeps running; `read` is what the thread's process answers now. */
async function startedThread (): Promise<{ worker: Worker, started: string, read: () => string }> {
  let read: (() => string) | undefined
  threadModules.set(`${ORIGIN}/cwd.js`, (scope) => {
    const proc = scope.process as unknown as { cwd: () => string }
    read = () => proc.cwd()
    globalsOf(scope).parentPort.postMessage(proc.cwd())
    globalsOf(scope).parentPort.on('message', () => {})
  })
  const worker = new Worker('/cwd.js')
  const started = await new Promise<string>((resolve) => worker.once('message', resolve))
  return { worker, started, read: read as () => string }
}

describe('a thread\'s working directory', () => {
  it('starts in the directory of the realm that started it, not in the app\'s root', async () => {
    expect(page.cwd()).toBe(VIRTUAL_ROOT)
    page.chdir(`${VIRTUAL_ROOT}/sub`)
    const { worker, started } = await startedThread()
    expect(started).toBe(`${VIRTUAL_ROOT}/sub`)
    await worker.terminate()
  })

  it('follows a chdir of that realm made after the thread started, and a second one', async () => {
    const { worker, started, read } = await startedThread()
    expect(started).toBe(VIRTUAL_ROOT)
    page.chdir(`${VIRTUAL_ROOT}/sub`)
    await vi.waitFor(() => { expect(read()).toBe(`${VIRTUAL_ROOT}/sub`) })
    page.chdir(VIRTUAL_ROOT)
    await vi.waitFor(() => { expect(read()).toBe(VIRTUAL_ROOT) })
    await worker.terminate()
  })

  it('reaches every thread the realm started, each from its own control port', async () => {
    const reads: Array<() => string> = []
    threadModules.set(`${ORIGIN}/cwd.js`, (scope) => {
      const proc = scope.process as unknown as { cwd: () => string }
      reads.push(() => proc.cwd())
      globalsOf(scope).parentPort.on('message', () => {})
    })
    const first = new Worker('/cwd.js')
    const second = new Worker('/cwd.js')
    await vi.waitFor(() => { expect(reads).toHaveLength(2) })
    page.chdir(`${VIRTUAL_ROOT}/sub`)
    await vi.waitFor(() => { expect(reads.map((read) => read())).toEqual([`${VIRTUAL_ROOT}/sub`, `${VIRTUAL_ROOT}/sub`]) })
    await first.terminate()
    await second.terminate()
  })
})
