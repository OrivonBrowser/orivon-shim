// A Worker among the realm's pending resources: Node lists its public port as a 'MessagePort' while the Worker runs, is
// ref'd and has a 'message' listener, and never lists a thread as a child process.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Orivon } from '../../../contracts/capability-api.js'
import { installGlobals, NODE_IDENTITY, VIRTUAL_ROOT, VIRTUAL_TMPDIR, type GlobalsTarget, type ShimProcess } from '../../globals.js'
import { createRealDiskFs, type RealDiskFs } from '../../tests/support/real-disk-fs.js'
import { FORK_LIVENESS_SYMBOL, WORKER_THREADS_SYMBOL } from '../../worker/symbols.js'
import { THREAD_HUB_SYMBOL } from '../../worker/thread-hub.js'
import { registerChild, releaseChild } from '../pids.js'
import { Worker } from '../thread.js'
import { threadModules, workers } from './support/in-process-worker.js'

vi.mock('../../worker/launch.js', async () => ({ createChildWorker: (await import('./support/in-process-worker.js')).createInProcessWorker, loadChildRuntime: () => undefined }))

const SLOT = Symbol.for('orivon.process.resources')
const ORIGIN = 'https://thread-resources.test'
const realm = globalThis as unknown as Record<symbol, unknown>
let disk: RealDiskFs
let proc: ShimProcess

beforeEach(async () => {
  disk = await createRealDiskFs()
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  const target: GlobalsTarget = {}
  installGlobals({ root: VIRTUAL_ROOT, tmpdir: VIRTUAL_TMPDIR, node: NODE_IDENTITY }, target)
  realm[SLOT] = (target as unknown as Record<symbol, unknown>)[SLOT]
  proc = (target as GlobalsTarget & { process: ShimProcess }).process
  threadModules.set(`${ORIGIN}/idle.js`, () => {})
})

afterEach(async () => {
  vi.unstubAllGlobals()
  threadModules.clear()
  workers.length = 0
  delete realm[SLOT]
  delete realm[WORKER_THREADS_SYMBOL]
  delete realm[FORK_LIVENESS_SYMBOL]
  delete realm[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

describe('a Worker among the realm\'s pending resources', () => {
  it('is listed as a MessagePort while it is ref\'d and has a message listener, as Node lists it, and never as a child process', async () => {
    const worker = new Worker('/idle.js')
    expect(proc.getActiveResourcesInfo()).toEqual([])
    const listener = (): void => {}
    worker.on('message', listener)
    expect(proc.getActiveResourcesInfo()).toEqual(['MessagePort'])
    expect(proc._getActiveHandles()).toHaveLength(1)
    worker.unref()
    expect(proc.getActiveResourcesInfo()).toEqual([])
    worker.ref()
    expect(proc.getActiveResourcesInfo()).toEqual(['MessagePort'])
    worker.off('message', listener)
    expect(proc.getActiveResourcesInfo()).toEqual([])
    worker.on('message', listener)
    await worker.terminate()
    expect(proc.getActiveResourcesInfo()).toEqual([])
    expect(proc._getActiveHandles()).toEqual([])
  })

  it('takes no pid: the number after the last child\'s is the next child\'s, whatever threads started between', async () => {
    const before = registerChild({ kill: () => true })
    const worker = new Worker('/idle.js')
    const after = registerChild({ kill: () => true })
    expect(after).toBe(before + 1)
    releaseChild(before)
    releaseChild(after)
    await worker.terminate()
  })
})
