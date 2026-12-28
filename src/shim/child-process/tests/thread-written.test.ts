// `new Worker(file)` where the program wrote the file: the thread runs its text as Node runs that file.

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
  vi.stubGlobal('location', { origin: 'https://thread-written.test' })
  vi.stubGlobal('orivon', disk.orivon as Orivon)
  threadBuiltins.on = true
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  threadBuiltins.on = false
  threadModules.clear()
  workers.length = 0
  delete (globalThis as Record<symbol, unknown>)[WORKER_THREADS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[FORK_LIVENESS_SYMBOL]
  delete (globalThis as Record<symbol, unknown>)[THREAD_HUB_SYMBOL]
  await disk.cleanup()
})

async function write (path: string, source: string): Promise<void> {
  const fs = await import('../../fs/promises.js')
  await fs.default.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  await fs.default.writeFile(path, source)
}

async function run (path: string): Promise<unknown[]> {
  const worker = new Worker(path)
  const events: unknown[] = []
  worker.on('message', (value: unknown) => events.push(value))
  worker.on('error', (error: unknown) => events.push(String(error)))
  await new Promise((resolve) => worker.once('exit', resolve))
  await new Promise((resolve) => setTimeout(resolve, 10))
  return events
}

describe('a thread run from a file the program wrote', () => {
  it('reads require and module against the file\'s own folder', async () => {
    await write('/orivon/app/cache/worker.js', `const { parentPort } = require('worker_threads')
parentPort.postMessage([require('./helper.js'), module.id, module.filename, module.path, require.main === module, __filename, __dirname])`)
    await write('/orivon/app/cache/helper.js', "module.exports = 'beside the script'")
    await write('/orivon/app/helper.js', "module.exports = 'in the top folder'")
    const file = '/orivon/app/cache/worker.js'
    expect(await run(file)).toEqual([['beside the script', '.', file, '/orivon/app/cache', true, file, '/orivon/app/cache']])
  })

  it.each([
    ['/orivon/app/m/worker.mjs', 'globalThis.x = 1'],
    ['/orivon/app/m/worker.js', "export const x = 1\n"]
  ])('imports %s as a module', async (path, source) => {
    await write(path, source)
    let imported: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      imported = blob as Blob
      threadModules.set('blob:written', () => {})
      return 'blob:written'
    })
    expect(await run(path)).toEqual([])
    expect(await imported?.text()).toBe(source)
  })

  it('runs a .cjs file as a script whatever it holds', async () => {
    await write('/orivon/app/c/worker.cjs', "require('worker_threads').parentPort.postMessage(`\nexport const x = 1\n`.length)")
    expect(await run('/orivon/app/c/worker.cjs')).toHaveLength(1)
  })
})
